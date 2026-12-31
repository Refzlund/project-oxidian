import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { fromBase64, LIMITS, toBase64, type CommitOp } from '@oxidian/protocol';
import { AgentApi, Api, claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { deviceOf } from '../src/core/note-history';
import { VaultCore } from '../src/core/vault';
import { commitAs, fileAt, joinAgent, makeAgent, raw, rawAs } from './agent-harness';
import { line, tab } from './gone-meanwhile';
import { online, until, World, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf } from './kill-at-every-step';

/*
	One deletes a note that somebody else has just written in, and hasn't heard of that. What was written there is in nobody's sight who deletes it,
	so the note stays, as any other file does that changed meanwhile.

	→ KEY: the world here tells the devices what was written in a note as seldom as a real server does (`LIMITS.noteLogMs`). Where a test has it told at
	  once, that is its story.
*/
setDefaultTimeout(60_000);
let world: World;
afterEach(() => world?.stop());

const PLAN = 'Work/plan.md';
const REAL = { noteLogMs: undefined };
const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };

/** Ada's laptop with a few notes, and what deletes: another device of hers, or an access's machine. Both have all of it. */
async function two(deleter: 'person' | 'agent', { serverOptions = REAL, ports = {}, names = [PLAN] }: { serverOptions?: { noteLogMs?: number }; ports?: object; names?: string[] } = {}) {
	world = new World(undefined, false, serverOptions);
	const laptop = await world.setup('Ada');
	for (const path of [...names, 'Work/rest 1.md', 'Work/rest 2.md', 'rest.md']) laptop.fs.put(path, 'first\n');
	await online(laptop);
	await world.settle(2);
	let other: TestDevice;
	if (deleter === 'agent') other = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], ports);
	else {
		other = await world.join(await laptop.engine.api.invite('device'), 'Ada', "Ada's desktop", undefined, ports);
		await online(other);
	}
	await world.settle(3);
	for (const path of names) expect(other.fs.text(path)).toBe('first\n');
	return { laptop, other };
}

/** Ada writes in a note on a device, and the server has it. The clock stands still: nobody is told of what is told every 30 seconds. */
async function writes(d: TestDevice, path: string, text: string): Promise<void> {
	d.fs.put(path, text);
	d.engine.fileChanged(path);
	await d.engine.syncNow();
	await d.engine.idle();
}

/** Written in twice: the first is told of at once, and what is written within 30 seconds after that isn't. */
async function writesTwice(laptop: TestDevice, other: TestDevice, path = PLAN): Promise<void> {
	await writes(laptop, path, 'first\nsecond\n');
	await other.engine.syncNow();
	await until(() => other.fs.text(path) === 'first\nsecond\n');
	await writes(laptop, path, 'first\nsecond\nTHIRD\n');
	await other.engine.syncNow();
	expect(other.fs.text(path)).toBe('first\nsecond\n');
}

/** A file is deleted on a device: told of by Obsidian, or found missing by an access's program. */
async function deletes(d: TestDevice, ...paths: string[]): Promise<void> {
	for (const path of paths) d.fs.files.delete(path);
	if (!d.engine.api.forAgent) for (const path of paths) d.engine.fileDeleted(path);
	await d.engine.syncNow();
}

const fileIdAt = async (d: TestDevice, path: string) => (await d.engine.api.snapshot()).files.find((f) => f.path === path)?.fileId;

/** What is new in a note comes into a device's document alone: what writes it into the file has no turn. */
async function comesUnwritten(d: TestDevice, fileId: string): Promise<void> {
	const { notes } = d.engine as unknown as { notes: { sync(fileId: string): Promise<unknown>; onRemoteChange: unknown } };
	const { onRemoteChange } = notes;
	notes.onRemoteChange = () => {};
	await notes.sync(fileId);
	notes.onRemoteChange = onRemoteChange;
}

/** What of the server's core is looked at, or put back in time, here. */
interface Core {
	sql: { run(query: string, ...of: (string | Uint8Array)[]): void; all(query: string, ...of: string[]): { [column: string]: unknown }[] };
	options: ConstructorParameters<typeof VaultCore>[1];
	toldUpTo: Map<string, unknown>;
	toldTo(device: string, has: number, sent: number): void;
	lastWords: Map<string, unknown>;
	knowsNow(device: string, fileId: string, knows: string): void;
	keepWords(fileId: string, words: object): void;
	history: { lastDevice(fileId: string): { device: string; several: boolean } | null };
	rewriteNote(reader: object, fileId: string, text: string, device: string): void;
	applyNoteUpdate(reader: object, key: string, update: Uint8Array, from: null, source: string): void;
}
const inCore = () => world.server.core(world.vault) as unknown as Core;

/** The vault as it starts again from its database, with nothing it had in memory: it slept. */
const woken = () => new VaultCore(inCore().sql as unknown as ConstructorParameters<typeof VaultCore>[0], { ...inCore().options, conns: () => [] });

/** Its engine asks nothing more, and its key still works. */
const offlineButSignedIn = (d: TestDevice) => {
	d.online = false;
	return d.engine.stop();
};

/** The edit of a device that wrote these words at the top of what the vault has of a note. */
async function ownWords(d: TestDevice, fileId: string, words: string): Promise<string> {
	const doc = new Y.Doc();
	const { body } = await rawAs(world, d, 'GET', `notes/${fileId}?sv=${encodeURIComponent(toBase64(Y.encodeStateVector(doc)))}`);
	Y.applyUpdate(doc, fromBase64(body.update));
	const had = Y.encodeStateVector(doc);
	textOf(doc).insert(0, words);
	return toBase64(Y.encodeStateAsUpdate(doc, had));
}

/** …and sent. */
async function sends(d: TestDevice, fileId: string, words: string): Promise<void> {
	expect((await rawAs(world, d, 'POST', `notes/${fileId}`, { update: await ownWords(d, fileId, words) })).status).toBe(200);
}

/** Every op that a device sends from now on. */
function sentBy(d: TestDevice): CommitOp[] {
	const ops: CommitOp[] = [];
	const { api } = d.engine;
	const commit = api.commit.bind(api);
	api.commit = (list, marker) => (ops.push(...list), commit(list, marker));
	return ops;
}

for (const deleter of ['person', 'agent'] as const)
	describe(`deleted by ${deleter === 'person' ? 'a person' : 'an access'}`, () => {
		test('words that their device wasn’t told of yet: the note stays, for everyone', async () => {
			const { laptop, other } = await two(deleter);
			await writesTwice(laptop, other);
			await deletes(other, PLAN);
			await world.settle();
			expect([laptop.fs.text(PLAN), other.fs.text(PLAN)]).toEqual(['first\nsecond\nTHIRD\n', 'first\nsecond\nTHIRD\n']);
			expect(laptop.fs.trash).toEqual([]);
			// It was seen there with all that is in it now: deleted once more, it goes.
			await deletes(other, PLAN);
			await world.settle();
			expect([laptop.fs.text(PLAN), other.fs.text(PLAN)]).toEqual([undefined, undefined]);
		});

		test('words that somebody has typed in an open tab', async () => {
			const { laptop, other } = await two(deleter);
			await writesTwice(laptop, other);
			const at = await tab(laptop, PLAN);
			at.type('first\nsecond\nTHIRD\nFOURTH\n');
			await laptop.engine.idle();
			await deletes(other, PLAN);
			await world.settle(3);
			at.close();
			await world.settle();
			expect([laptop.fs.text(PLAN), other.fs.text(PLAN)]).toEqual(['first\nsecond\nTHIRD\nFOURTH\n', 'first\nsecond\nTHIRD\nFOURTH\n']);
		});

		test('a delete that is under way while the note is written in', async () => {
			const net = line();
			let hold: Promise<void> | null = null;
			let isHeld = false;
			const fetches = async (url: string, init?: RequestInit) => {
				if (hold && /\/commit$/.test(url) && String(init?.body).includes('"delete"')) {
					isHeld = true;
					await hold;
				}
				return net.ports.fetch(url, init);
			};
			const { laptop, other } = await two(deleter, { serverOptions: {}, ports: { fetch: fetches, socket: net.ports.socket } });
			let go!: () => void;
			hold = new Promise((resolve) => (go = resolve));
			const gone = deletes(other, PLAN);
			await until(() => isHeld);
			await writes(laptop, PLAN, 'first\nTHIRD\n');
			hold = null;
			go();
			await gone;
			await world.settle();
			expect([laptop.fs.text(PLAN), other.fs.text(PLAN)]).toEqual(['first\nTHIRD\n', 'first\nTHIRD\n']);
		});

		test('words that came to the device after the file went, before its delete was sent', async () => {
			const { laptop, other } = await two(deleter);
			await writesTwice(laptop, other);
			const ops = sentBy(other);
			other.fs.files.delete(PLAN);
			await comesUnwritten(other, (await fileIdAt(laptop, PLAN))!);
			await deletes(other, PLAN);
			await world.settle();
			expect(ops.filter((op) => op.op === 'delete')).toHaveLength(1);
			expect([laptop.fs.text(PLAN), other.fs.text(PLAN)]).toEqual(['first\nsecond\nTHIRD\n', 'first\nsecond\nTHIRD\n']);
		});

		test('words that went again after the file did, of what had been in it', async () => {
			const { laptop, other } = await two(deleter);
			await writesTwice(laptop, other);
			await writes(laptop, PLAN, 'first\n');
			const ops = sentBy(other);
			other.fs.files.delete(PLAN);
			await comesUnwritten(other, (await fileIdAt(laptop, PLAN))!);
			await deletes(other, PLAN);
			await world.settle();
			expect(ops.filter((op) => op.op === 'delete')).toHaveLength(1);
			expect([laptop.fs.text(PLAN), other.fs.text(PLAN)]).toEqual([undefined, undefined]);
		});

		test('what only lost text since, or was written on the same device, is deleted as ever', async () => {
			const { laptop, other } = await two(deleter);
			await writesTwice(laptop, other);
			await writes(laptop, PLAN, 'first\n');
			await deletes(other, PLAN);
			await world.settle();
			expect([laptop.fs.text(PLAN), other.fs.text(PLAN)]).toEqual([undefined, undefined]);

			await writes(other, 'Work/rest 1.md', 'first\nits own\n');
			await deletes(other, 'Work/rest 1.md');
			await world.settle();
			expect([laptop.fs.text('Work/rest 1.md'), other.fs.text('Work/rest 1.md')]).toEqual([undefined, undefined]);
		});

		test('one of a whole folder: the others go, and it is back with what was written in it', async () => {
			const names = Array.from({ length: 12 }, (_, i) => `Work/Old/${i}.md`);
			const { laptop, other } = await two(deleter, { names });
			await writesTwice(laptop, other, 'Work/Old/7.md');
			if (deleter === 'agent') {
				for (const path of names) other.fs.files.delete(path);
				const report = await other.engine.flush({ allowDeletes: true });
				expect(report.done).toBe(false);
				expect(report.refused).toEqual([
					{ path: 'Work/Old/7.md', why: "Someone else wrote in it before it was deleted here, so it's here again. If you still mean to delete it, delete it once more." }
				]);
			} else await deletes(other, ...names);
			await world.settle();
			for (const d of [laptop, other]) expect([...d.fs.files.keys()].filter((path) => path.startsWith('Work/Old/'))).toEqual(['Work/Old/7.md']);
			expect(other.fs.text('Work/Old/7.md')).toBe('first\nsecond\nTHIRD\n');
		});
	});

for (const ext of ['md', 'csv'])
	test(`an access's \`flush\` isn't done where a delete was refused, and names the file (.${ext})`, async () => {
		const path = `Work/data.${ext}`;
		const { laptop, other } = await two('agent', { names: [path] });
		await writes(laptop, path, 'first\nsecond\n');
		await until(() => other.fs.text(path) === 'first\nsecond\n');
		// (Written in as the delete is sent.)
		const { api } = other.engine;
		const commit = api.commit.bind(api);
		api.commit = async (ops, marker) => {
			if (ops.some((op) => op.op === 'delete')) await writes(laptop, path, 'first\nsecond\nTHIRD\n');
			return commit(ops, marker);
		};
		other.fs.files.delete(path);
		const report = await other.engine.flush({ allowDeletes: true });
		expect(report).toMatchObject({
			done: false,
			refused: [{ path, why: "Someone else wrote in it before it was deleted here, so it's here again. If you still mean to delete it, delete it once more." }]
		});
		expect(other.fs.text(path)).toBe('first\nsecond\nTHIRD\n');
	});

test('an access deletes twelve notes, and somebody writes in the last while the first is looked at', async () => {
	const names = Array.from({ length: 12 }, (_, i) => `Work/${String(i).padStart(2, '0')}.md`);
	const last = names.at(-1)!;
	const { laptop, other } = await two('agent', { names });
	await writesTwice(laptop, other, last);
	const engine = other.engine as unknown as { syncPath(path: string, ...rest: unknown[]): Promise<void> };
	const syncPath = engine.syncPath.bind(engine);
	let written: Promise<void> | null = null;
	engine.syncPath = async (path, ...rest) => {
		await (written ??= writes(laptop, last, 'first\nsecond\nTHIRD\nFOURTH\n'));
		return syncPath(path, ...rest);
	};
	for (const path of names) await other.fs.remove(path, false);
	const report = await other.engine.flush({ allowDeletes: true });
	expect(report).toMatchObject({ done: false, refused: [{ path: last }] });
	await world.settle();
	for (const d of [laptop, other]) expect(names.filter((path) => d.fs.text(path) !== undefined)).toEqual([last]);
	expect(laptop.fs.text(last)).toBe('first\nsecond\nTHIRD\nFOURTH\n');
});

describe('a delete that says nothing of what its device has', () => {
	/** As a program from before `CommitOp`'s `has` deletes. */
	const olderDeletes = async (d: TestDevice, path: string) => {
		const { fileId, version } = await fileAt(d, path);
		return (await commitAs(world, d, { op: 'delete', fileId, base: version }))[0];
	};

	test('is refused once, while its device hasn’t been told what somebody wrote, and has it told at once', async () => {
		const { laptop, other } = await two('person');
		await writesTwice(laptop, other);
		// (That its device lists the vault, as `olderDeletes` does here, says nothing of what it knows of a note's words.)
		expect(await olderDeletes(other, PLAN)).toMatchObject({ ok: false, code: 'conflict', current: { path: PLAN } });
		// (It isn't asked to look: the server says that there is something.)
		await until(() => other.fs.text(PLAN) === 'first\nsecond\nTHIRD\n');
		world.server.advance(5_000);
		expect(await olderDeletes(other, PLAN)).toMatchObject({ ok: true });
	});

	for (const again of [true, false])
		test(`nor does it go as soon as its device was told, but ${again ? 'once it asks for more' : '5 seconds later'}`, async () => {
			const { laptop, other } = await two('person');
			await writes(laptop, PLAN, 'first\nsecond\n');
			const { fileId, version } = await fileAt(laptop, PLAN);
			const asks = async (since: number) => (await rawAs(world, other, 'GET', `changes?since=${since}`)).body as { next: number };
			await offlineButSignedIn(other);
			const before = (await laptop.engine.api.snapshot()).head;
			await asks(before);
			const deletes = async (id = fileId, base = version) => (await commitAs(world, other, { op: 'delete', fileId: id, base }))[0];
			world.server.advance(31_000);
			await writes(laptop, PLAN, 'first\nsecond\nTHIRD\n');
			await writes(laptop, 'Work/rest 1.md', 'first\nsecond\n');
			const { next } = await asks(before);
			expect(next).toBeGreaterThan(before);
			expect(await deletes()).toMatchObject({ ok: false, code: 'conflict' });
			if (!again) world.server.advance(5_000);
			else await asks(next);
			const rest = await fileAt(laptop, 'Work/rest 1.md');
			expect(await deletes(rest.fileId, rest.version)).toMatchObject({ ok: true });
		});

	test('is refused once, however soon it comes again, where its device has fetched the note since', async () => {
		const { laptop, other } = await two('person');
		await writes(laptop, PLAN, 'first\nsecond\n');
		const { fileId, version } = await fileAt(laptop, PLAN);
		await offlineButSignedIn(other);
		const looks = () => rawAs(world, other, 'GET', 'changes?since=0');
		const deletes = async () => (await commitAs(world, other, { op: 'delete', fileId, base: version }))[0];
		await looks();
		expect(await deletes()).toMatchObject({ ok: false, code: 'conflict' });
		// (Sent again, as after a lost answer. That it looked at the log says nothing: what it was sent may not have come either.)
		await looks();
		expect(await deletes()).toMatchObject({ ok: false, code: 'conflict' });
		await ownWords(other, fileId, 'nothing that is sent');
		expect(await deletes()).toMatchObject({ ok: true });
	});

	test('is refused again where somebody wrote in the note after it was refused', async () => {
		const { laptop, other } = await two('person');
		await writesTwice(laptop, other);
		expect(await olderDeletes(other, PLAN)).toMatchObject({ ok: false, code: 'conflict' });
		await until(() => other.fs.text(PLAN) === 'first\nsecond\nTHIRD\n');
		await writes(laptop, PLAN, 'first\nsecond\nTHIRD\nFOURTH\n');
		expect(await olderDeletes(other, PLAN)).toMatchObject({ ok: false, code: 'conflict' });
		await until(() => other.fs.text(PLAN) === 'first\nsecond\nTHIRD\nFOURTH\n');
		expect(await olderDeletes(other, PLAN)).toMatchObject({ ok: true });
	});

	test('twice in one commit, once with what its device has of the note: the log tells of its delete last', async () => {
		const { laptop, other } = await two('person');
		await writesTwice(laptop, other);
		const { fileId, version } = await fileAt(laptop, PLAN);
		const { sv } = (await rawAs(world, laptop, 'GET', `notes/${fileId}?sv=${encodeURIComponent(toBase64(Y.encodeStateVector(new Y.Doc())))}`)).body;
		const results = await commitAs(world, other, { op: 'delete', fileId, base: version }, { op: 'delete', fileId, base: version, has: { [fileId]: sv } });
		expect(results).toMatchObject([{ ok: false, code: 'conflict' }, { ok: true }]);
		const { sql } = inCore();
		expect(sql.all('SELECT action FROM log WHERE file_id = ? ORDER BY seq DESC LIMIT 1', fileId)).toEqual([{ action: 'delete' }]);
	});

	test('goes where the device wrote in the note itself last, or has it open', async () => {
		const { laptop, other } = await two('person');
		await writes(other, PLAN, 'first\nits own\n');
		expect(await olderDeletes(other, PLAN)).toMatchObject({ ok: true });
		await writes(laptop, 'Work/rest 1.md', 'first\nsecond\n');
		await until(() => other.fs.text('Work/rest 1.md') === 'first\nsecond\n');
		// (While it's still being written down no editor gets it: there it's asked for again.)
		await other.engine.idle();
		const at = await tab(other, 'Work/rest 1.md');
		await writes(laptop, 'Work/rest 1.md', 'first\nsecond\nTHIRD\n');
		await until(() => at.note.text.toString() === 'first\nsecond\nTHIRD\n');
		expect(await olderDeletes(other, 'Work/rest 1.md')).toMatchObject({ ok: true });
	});

	test('a stand-in, whose text its device never had', async () => {
		const { laptop, other } = await two('person');
		await other.engine.setDeviceMode('Library', 'demand');
		await writes(laptop, 'Library/book.md', 'first\nsecond\n');
		await world.settle(3);
		expect(other.fs.text('Library/book.md')).toBe('');
		await writes(laptop, 'Library/book.md', 'first\n2nd\n');
		await other.engine.syncNow();
		await writes(laptop, 'Library/book.md', 'first\nsecond\nTHIRD\n');
		const ops = sentBy(other);
		await deletes(other, 'Library/book.md');
		await world.settle();
		expect(ops.filter((op) => op.op === 'delete')).toEqual([{ op: 'delete', fileId: (await fileAt(laptop, 'Library/book.md')).fileId, base: expect.any(Number), has: undefined }]);
		expect(laptop.fs.text('Library/book.md')).toBe('first\nsecond\nTHIRD\n');
	});

	test('a stand-in goes at once, also where its text was on the way here', async () => {
		const { laptop, other } = await two('person');
		await other.engine.setDeviceMode('Library', 'demand');
		await writes(laptop, 'Library/book.md', 'first\n');
		await world.settle(3);
		expect(other.fs.text('Library/book.md')).toBe('');
		world.server.advance(5_000);
		const { fileId } = await fileAt(laptop, 'Library/book.md');
		await comesUnwritten(other, fileId);
		const ops = sentBy(other);
		await deletes(other, 'Library/book.md');
		await world.settle();
		expect(ops.filter((op) => op.op === 'delete')).toEqual([{ op: 'delete', fileId, base: expect.any(Number), has: undefined }]);
		expect([laptop.fs.text('Library/book.md'), other.fs.text('Library/book.md')]).toEqual([undefined, undefined]);
	});
});

test('a delete that names a part of the note as unknown: only with nothing in it does it go', async () => {
	const { laptop } = await two('person', { names: ['Work/empty.md', 'Work/full.md'] });
	await writes(laptop, 'Work/empty.md', '');
	const deleted = async (path: string) => {
		const { fileId, version } = await fileAt(laptop, path);
		return (await commitAs(world, laptop, { op: 'delete', fileId, base: version, has: {} }))[0];
	};
	expect(await deleted('Work/empty.md')).toMatchObject({ ok: true });
	expect(await deleted('Work/full.md')).toMatchObject({ ok: false, code: 'conflict' });
});

for (const [where, writesIn] of [
	['at the end', (large, words) => large + words],
	['at the top', (large, words) => words + large]
] as [string, (large: string, words: string) => string][])
	test(`words ${where} of a large note, which is kept in several parts, are looked for as well`, async () => {
		const { laptop, other } = await two('person');
		const large = Array.from({ length: 13_000 }, (_, i) => `line ${i} of a long note, with some words in each line\n`).join('');
		await writes(laptop, 'Work/large.md', large);
		await world.settle(3);
		await until(() => other.fs.text('Work/large.md') === large);
		const { fileId } = await fileAt(laptop, 'Work/large.md');
		expect(world.server.core(world.vault).segments.layout(fileId).keys.length).toBeGreaterThan(1);
		await writes(laptop, 'Work/large.md', writesIn(large, 'second\n'));
		await writes(laptop, 'Work/large.md', writesIn(large, 'second\nTHIRD\n'));
		await deletes(other, 'Work/large.md');
		await world.settle(3);
		for (const d of [laptop, other]) expect(d.fs.text('Work/large.md')).toBe(writesIn(large, 'second\nTHIRD\n'));
	});

describe('the `delete` tool of an access', () => {
	/** The tool as an access calls it, by its machine's key. */
	const tool = async (d: TestDevice, name: 'delete' | 'read' | 'write', args: object) => rawAs(world, d, 'POST', `agent-tools/${name}`, args);

	test('what somebody has just written in a note is asked about once', async () => {
		const { laptop, other } = await two('agent');
		await writesTwice(laptop, other);
		const { status, body } = await tool(other, 'delete', { path: PLAN });
		expect([status, body.error]).toEqual([409, 'changed']);
		const { body: now } = await tool(other, 'read', { path: PLAN });
		expect(now.text).toBe('first\nsecond\nTHIRD\n');
		expect(body.current).toEqual({ version: now.version });
		await other.engine.syncNow();
		await other.engine.syncNow();
		expect((await tool(other, 'delete', { path: PLAN })).status).toBe(200);
	});

	for (const ext of ['md', 'csv'])
		test(`with the version it read, a file goes only as it was read (.${ext})`, async () => {
			const path = `Work/data.${ext}`;
			const { laptop, other } = await two('agent', { names: [path] });
			const { version } = (await tool(other, 'read', { path })).body;
			// (Its machine needn't have heard of what was written: it's the access that says what it read.)
			await writes(laptop, path, 'first\nsecond\n');
			await writes(laptop, path, 'first\nsecond\nTHIRD\n');
			const { status, body } = await tool(other, 'delete', { path, expect: version });
			expect([status, body.error]).toEqual([409, 'changed']);
			expect(body.message).toContain('was not deleted');
			expect((await tool(other, 'delete', { path, expect: body.current.version })).status).toBe(200);
			await world.settle();
			expect(laptop.fs.text(path)).toBeUndefined();
		});

	test('with the version it read, a file kept whole isn’t deleted either where somebody wrote it anew while that was looked at', async () => {
		const path = 'Work/data.csv';
		const { laptop, other } = await two('agent', { names: [path] });
		const { version } = (await tool(other, 'read', { path })).body;
		const { api } = laptop.engine;
		const commit = api.commit.bind(api);
		let anew: CommitOp[] = [];
		api.commit = (ops, marker) => commit((anew = ops), marker);
		await writes(laptop, path, 'UNSEEN\n');
		api.commit = commit;
		await writes(laptop, path, 'first\n');
		const { fileId, version: base } = await fileAt(laptop, path);
		// (What it holds is read outside the vault's own steps: here somebody's save comes between.)
		const { blobs } = world.server;
		const get = blobs.get.bind(blobs);
		blobs.get = (key) => {
			blobs.get = get;
			const saved = world.server.core(world.vault).commit({ vault: world.vault, person: laptop.info.personId, device: laptop.info.deviceId }, [{ ...(anew[0] as Extract<CommitOp, { op: 'put' }>), base }]);
			expect(saved).toMatchObject([{ ok: true, fileId }]);
			return get(key);
		};
		const { status, body } = await tool(other, 'delete', { path, expect: version });
		expect([status, body.error, blobs.get === get]).toEqual([409, 'changed', true]);
		expect((await tool(other, 'read', { path })).body.text).toBe('UNSEEN\n');
	});

	test('with a version, a file that isn’t text stays: nobody can have read it by the tools', async () => {
		const path = 'Work/logo.png';
		const { laptop, other } = await two('agent', { names: [PLAN] });
		// (Its name decides, whatever is in it: nothing of it is fetched.)
		laptop.fs.put(path, 'first\n');
		await laptop.engine.syncNow();
		await until(() => other.fs.files.has(path));
		const { status, body } = await tool(other, 'delete', { path, expect: 'a'.repeat(64) });
		expect([status, body.message]).toEqual([400, expect.stringContaining('isn\'t text')]);
		expect((await tool(other, 'delete', { path })).status).toBe(200);
	});

	test('a note that it wrote itself goes at once', async () => {
		const { laptop, other } = await two('agent');
		for (const text of ['one\n', 'two\n', 'three\n']) expect((await tool(other, 'write', { path: 'Work/own.md', text })).status).toBe(200);
		expect((await tool(other, 'delete', { path: 'Work/own.md' })).status).toBe(200);
		await world.settle(2);
		for (const d of [laptop, other]) expect(d.fs.text('Work/own.md')).toBeUndefined();
	});
});

test('a phone’s widget deletes no note that somebody has just written in, until it’s asked again', async () => {
	const { laptop, other } = await two('person');
	await writesTwice(laptop, other);
	const { fileId } = await fileAt(laptop, PLAN);
	const command = async () => (await rawAs(world, other, 'POST', 'widget', { cmd: { t: 'delete-note', fileId } })).body;
	expect(await command()).toEqual({ error: 'conflict' });
	await other.engine.syncNow();
	world.server.advance(5_000);
	expect(await command()).toEqual({ fileId });
});

/** What of an engine is asked for by itself here. */
interface Inside {
	takeBackNew(path: string): Promise<boolean>;
	movePlaceholdersHere(list: { rec: object; to: string }[], made: object): Promise<void>;
	tree: { get(path: string): { fileId: string; version: number } | undefined; delete(path: string): Promise<void> };
	notes: { sync(fileId: string): Promise<unknown> };
}
const inside = (d: TestDevice) => d.engine as unknown as Inside;

/** Somebody writes in a note just as a device's next delete is sent. */
function justBefore(d: TestDevice, writing: () => Promise<void>): void {
	const { api } = d.engine;
	const commit = api.commit.bind(api);
	let isDone = false;
	api.commit = async (ops, marker) => {
		if (!isDone && ops.some((op) => op.op === 'delete')) {
			isDone = true;
			await writing();
		}
		return commit(ops, marker);
	};
}

/** A device is told all there is, as far as the server knows, and hasn't fetched it yet: only what the device says of a note can keep it from there on. */
async function tells(d: TestDevice): Promise<void> {
	world.server.advance(31_000);
	world.server.core(world.vault).tick();
	const { next } = (await rawAs(world, d, 'GET', 'changes?since=0')).body;
	await rawAs(world, d, 'GET', `changes?since=${next}`);
}

/** A note is deleted on a device, and another one gets its name at once. */
async function moveOnto(d: TestDevice): Promise<void> {
	d.fs.files.delete(PLAN);
	d.engine.fileDeleted(PLAN);
	await d.fs.rename('Work/rest 1.md', PLAN);
	d.engine.fileRenamed('Work/rest 1.md', PLAN);
	await world.settle(6);
}

describe('every other way a delete is sent', () => {
	test('a new file that is taken out of the vault again', async () => {
		const { laptop, other } = await two('person');
		justBefore(other, async () => {
			await writes(laptop, PLAN, 'first\nTHIRD\n');
			await tells(other);
		});
		expect(await inside(other).takeBackNew(PLAN)).toBe(false);
		await world.settle();
		expect([laptop.fs.text(PLAN), other.fs.text(PLAN)]).toEqual(['first\nTHIRD\n', 'first\nTHIRD\n']);
	});

	test('a note whose place a stand-in was moved to, sent later on: it comes back', async () => {
		const { laptop, other } = await two('agent');
		await other.engine.setDeviceMode('Work/Library', 'demand');
		await writes(laptop, 'Work/Library/book.md', 'a book\n');
		await world.settle(3);
		expect(other.fs.text('Work/Library/book.md')).toBe('');
		// (Its delete is written down as the stand-in takes its place, and sent with the moves.)
		const ops = sentBy(other);
		justBefore(other, async () => {
			await writes(laptop, PLAN, 'first\nsecond\nTHIRD\n');
			await tells(other);
		});
		const stand = inside(other).tree.get('Work/Library/book.md')!;
		await other.fs.remove(PLAN, false);
		await other.fs.rename('Work/Library/book.md', PLAN);
		await inside(other).movePlaceholdersHere([{ rec: stand, to: PLAN }], {});
		await world.settle(4);
		expect(ops.filter((op) => op.op === 'delete')).toHaveLength(1);
		const texts = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => path.startsWith('Work/')).map((path) => d.fs.text(path));
		expect(texts(laptop)).toContain('first\nsecond\nTHIRD\n');
		expect(texts(laptop)).toContain('a book\n');
		expect(texts(other)).toContain('first\nsecond\nTHIRD\n');
	});

	test('one written down before the log told of the words, and sent after it: the note is fetched all the same', async () => {
		const { laptop, other } = await two('person');
		const { fileId, version } = inside(other).tree.get(PLAN)!;
		await other.engine.idle();
		await inside(other).tree.delete(PLAN);
		other.fs.files.delete(PLAN);
		other.store.data.set('placeholder-move-deletes', [{ fileId, base: version, has: {} }]);
		await other.engine.syncNow();
		await other.engine.syncNow();
		for (const d of [laptop, other]) expect(d.fs.text(PLAN)).toBe('first\n');
	});

	for (const isTold of [false, true])
		test(`a note whose name another one was moved to at once: both are there (what was written in it was ${isTold ? 'told, and not fetched' : 'not told'})`, async () => {
			const { laptop, other } = await two('person');
			if (!isTold) await writesTwice(laptop, other);
			else
				justBefore(other, async () => {
					await writes(laptop, PLAN, 'first\nsecond\nTHIRD\n');
					await tells(other);
				});
			await moveOnto(other);
			for (const d of [laptop, other])
				expect([...d.fs.files.keys()].filter((path) => path.startsWith('Work/plan')).map((path) => d.fs.text(path)).sort()).toEqual(['first\n', 'first\nsecond\nTHIRD\n']);
		});

	test('a note in which a line was taken out and put back, whose name another one was moved to at once: it goes', async () => {
		const { laptop, other } = await two('person');
		const ops = sentBy(other);
		justBefore(other, async () => {
			await writes(laptop, PLAN, '');
			await writes(laptop, PLAN, 'first\n');
		});
		await moveOnto(other);
		// (Fetched, it reads as its file did: it's deleted once more, and nobody is asked.)
		expect(ops.filter((op) => op.op === 'delete')).toHaveLength(2);
		for (const d of [laptop, other]) expect([...d.fs.files.keys()].filter((path) => path.startsWith('Work/')).sort()).toEqual([PLAN, 'Work/rest 2.md']);
	});

	for (const deleter of ['person', 'agent'] as const)
		test(`one that was moved elsewhere just before is asked about once, and is back where it lies (${deleter})`, async () => {
			const { laptop, other } = await two(deleter);
			const ops = sentBy(other);
			justBefore(other, async () => {
				await laptop.fs.rename(PLAN, 'Work/moved.md');
				laptop.engine.fileRenamed(PLAN, 'Work/moved.md');
				await laptop.engine.syncNow();
			});
			await deletes(other, PLAN);
			await world.settle(2);
			expect(ops.filter((op) => op.op === 'delete')).toHaveLength(1);
			for (const d of [laptop, other]) expect([d.fs.text(PLAN), d.fs.text('Work/moved.md')]).toEqual([undefined, 'first\n']);
		});

	for (const deleter of ['person', 'agent'] as const)
		test(`a large note that was only cut into other parts meanwhile goes all the same (${deleter})`, async () => {
			const { laptop, other } = await two(deleter);
			const lines = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} ${i} of a long note, with some words in each line\n`).join('');
			const large = lines(5_000, 'line');
			await writes(laptop, 'Work/large.md', large);
			await world.settle(3);
			await until(() => other.fs.text('Work/large.md') === large);
			const { fileId } = await fileAt(laptop, 'Work/large.md');
			const { segments } = world.server.core(world.vault);
			const { layout } = segments.layout(fileId);
			justBefore(other, async () => {
				await writes(laptop, 'Work/large.md', large + lines(8_000, 'more'));
				await until(() => segments.layout(fileId).layout > layout, 10_000);
				await writes(laptop, 'Work/large.md', large);
			});
			const ops = sentBy(other);
			await deletes(other, 'Work/large.md');
			await world.settle(2);
			expect(ops.filter((op) => op.op === 'delete')).toHaveLength(2);
			expect([laptop.fs.text('Work/large.md'), other.fs.text('Work/large.md')]).toEqual([undefined, undefined]);
		});
});

type Meanwhile = (laptop: TestDevice, other: TestDevice) => Promise<void>;

/** What is written in the note, and when: `before` its device can't hear of anything any more, and `meanwhile`, once the note is gone there. */
const WRITTEN: { when: string; before?: Meanwhile; meanwhile?: Meanwhile; words: string | undefined }[] = [
	{ when: 'nothing', words: undefined },
	{ when: 'its last words, which were there', before: async (laptop, other) => (await writes(laptop, PLAN, 'first\nsecond\n'), other.engine.syncNow()), words: undefined },
	{ when: 'words since then', meanwhile: async (laptop) => (await writes(laptop, PLAN, 'first\nsecond\n'), writes(laptop, PLAN, 'first\nsecond\nTHIRD\n')), words: 'first\nsecond\nTHIRD\n' },
	{ when: 'words before that, which weren’t told', before: writesTwice, words: 'first\nsecond\nTHIRD\n' },
	{
		when: 'words before that, and more since then',
		before: writesTwice,
		meanwhile: (laptop) => writes(laptop, PLAN, 'first\nsecond\nTHIRD\nFOURTH\n'),
		words: 'first\nsecond\nTHIRD\nFOURTH\n'
	}
];

for (const deleter of ['person', 'agent'] as const)
	describe(`a note that went from the folder of ${deleter === 'person' ? 'a person’s device' : 'an access'} while nobody there could tell the server`, () => {
		const noted = (words: string | undefined) => (words === undefined ? 'it goes' : 'it is back with them');

		for (const { when, before, meanwhile, words } of WRITTEN) {
			test(`Oxidian was off there, and somebody wrote ${when}: ${noted(words)}`, async () => {
				const { laptop, other } = await two(deleter);
				await before?.(laptop, other);
				await other.engine.idle();
				const state = stateOf(other);
				await offlineButSignedIn(other);
				state.files.delete(PLAN);
				await meanwhile?.(laptop, other);
				const run = startFrom(state, pairingOf(other), deleter === 'agent' ? { ports: { deleteBrake: BRAKE } } : {});
				await run.done();
				for (let i = 0; i < 3; i++) await (deleter === 'agent' ? run.engine.flush({ allowDeletes: true }) : run.engine.syncNow());
				await run.engine.stop();
				await world.settle(2);
				expect([laptop.fs.text(PLAN), run.fs.text(PLAN)]).toEqual([words, words]);
				expect(laptop.fs.trash.includes(PLAN)).toBe(words === undefined);
			});

			test(`it had no connection, and somebody wrote ${when}: ${noted(words)}`, async () => {
				const net = line();
				const { laptop, other } = await two(deleter, { ports: { ...net.ports, ...(deleter === 'agent' ? { agent: { deleteBrake: BRAKE } } : {}) } });
				await before?.(laptop, other);
				await other.engine.idle();
				net.cut();
				await until(() => !other.engine.connected);
				other.fs.files.delete(PLAN);
				if (deleter === 'person') other.engine.fileDeleted(PLAN);
				await other.engine.syncNow();
				await meanwhile?.(laptop, other);
				net.down = false;
				await until(async () => (await other.engine.syncNow(), other.engine.connected), 20_000);
				for (let i = 0; i < 3; i++) await (deleter === 'agent' ? other.engine.flush({ allowDeletes: true }) : other.engine.syncNow());
				await world.settle(2);
				expect([laptop.fs.text(PLAN), other.fs.text(PLAN)]).toEqual([words, words]);
			});
		}
	});

test('of how many devices the server keeps how far they are has an end: those that it heard of last', async () => {
	world = new World();
	await world.setup('Ada');
	const core = inCore();
	for (let i = 0; i < 2_100; i++) core.toldTo(`device ${i}`, 0, i);
	core.toldTo('device 100', 0, 1);
	core.toldTo('one more', 0, 1);
	expect(core.toldUpTo.size).toBe(2_000);
	expect(['device 99', 'device 100', 'device 101', 'device 102', 'one more'].map((d) => core.toldUpTo.has(d))).toEqual([false, true, false, true, true]);
});

/** A delete as a program from before `CommitOp`'s `has` sends it: right behind its own last words, and without a look at the log between them. */
describe('a delete by an older program, right after its own device wrote in the note', () => {
	const gives = async (d: TestDevice, path = PLAN) => {
		const { fileId, version } = await fileAt(d, path);
		return (await commitAs(world, d, { op: 'delete', fileId, base: version }))[0];
	};
	/** Two looks at the log: the second says that what the first brought has come. */
	const hears = async (d: TestDevice) => {
		await d.engine.syncNow();
		await d.engine.syncNow();
	};

	for (const deleter of ['person', 'agent'] as const) {
		test(`is refused once where that was on top of words it wasn’t told of (${deleter})`, async () => {
			const { laptop, other } = await two(deleter);
			await writesTwice(laptop, other);
			await writes(other, PLAN, 'first\nsecond\nits own\n');
			await writes(other, PLAN, `${other.fs.text(PLAN)}and more\n`);
			expect(await gives(other)).toMatchObject({ ok: false, code: 'conflict', current: { path: PLAN } });
			await hears(other);
			await laptop.engine.syncNow();
			for (const d of [laptop, other]) expect(d.fs.text(PLAN)?.split('\n').sort()).toEqual(['', 'THIRD', 'and more', 'first', 'its own', 'second']);
			// (Once is enough, also with more of its own since.)
			await writes(other, PLAN, `${other.fs.text(PLAN)}still more\n`);
			expect(await gives(other)).toMatchObject({ ok: true });
		});

		test(`goes where it had heard of all that is below its own (${deleter})`, async () => {
			const { laptop, other } = await two(deleter);
			await writes(laptop, PLAN, 'first\nsecond\n');
			await hears(other);
			await writes(other, PLAN, 'first\nsecond\nits own\n');
			await writes(other, PLAN, 'first\nsecond\nits own\nand more\n');
			expect(await gives(other)).toMatchObject({ ok: true });
			await writes(other, 'Work/rest 1.md', 'first\nits own\n');
			expect(await gives(other, 'Work/rest 1.md')).toMatchObject({ ok: true });
		});
	}

	/** An access's machine whose program is off: its words come by the tools, and it asks for the log when it's told to. */
	async function off() {
		const { laptop, other } = await two('agent');
		await writes(laptop, PLAN, 'first\nsecond\n');
		await hears(other);
		const { fileId, version } = await fileAt(other, PLAN);
		await offlineButSignedIn(other);
		/** Once: what it's sent then may not have come yet. */
		const looks = async (since = 0) => ((await rawAs(world, other, 'GET', `changes?since=${since}`)).body as { next: number }).next;
		const asks = async () => looks(await looks());
		await asks();
		return {
			laptop,
			looks,
			asks,
			writesOwn: async (more: string) => expect((await rawAs(world, other, 'POST', 'agent-tools/edit', { path: PLAN, find: 'first', replace: `first\n${more}` })).status).toBe(200),
			deletes: async () => (await commitAs(world, other, { op: 'delete', fileId, base: version }))[0]
		};
	}
	const REFUSED = { ok: false, code: 'conflict' };
	/** What waits to be told is told, as every 30 seconds. */
	const halfAMinute = () => (world.server.advance(31_000), world.server.core(world.vault).tick());

	test('is refused as well where the log told of the words, and its device hasn’t asked since', async () => {
		const { laptop, asks, writesOwn, deletes } = await off();
		halfAMinute();
		await writes(laptop, PLAN, 'first\nsecond\nTHIRD\n');
		await writesOwn('its own');
		expect(await deletes()).toMatchObject(REFUSED);
		await asks();
		expect(await deletes()).toMatchObject({ ok: true });
	});

	test('goes where only its own words weren’t told of there', async () => {
		const { writesOwn, deletes } = await off();
		halfAMinute();
		await writesOwn('told of at once');
		await writesOwn('told of later');
		halfAMinute();
		expect(await deletes()).toMatchObject({ ok: true });
	});

	/** The last telling is half a minute ago, and nobody has looked yet what waits: the next edit has it told. (`advance` looks at once.) */
	const nextTells = () => inCore().sql.run('UPDATE log SET at = at - 31000');

	for (const [when, before, after] of [
		['with its own', nextTells, () => {}],
		['after its own', () => {}, halfAMinute]
	] as const)
		test(`goes once the words were told of and asked for, whatever of its own came since (told of ${when})`, async () => {
			const { laptop, asks, writesOwn, deletes } = await off();
			await writes(laptop, PLAN, 'first\nsecond\nTHIRD\n');
			before();
			await writesOwn('its own');
			after();
			expect(await deletes()).toMatchObject(REFUSED);
			await asks();
			await writesOwn('and more');
			expect(await deletes()).toMatchObject({ ok: true });
		});

	test('is refused once also where the words were told of with its own, and asked for between the two', async () => {
		const { laptop, looks, asks, writesOwn, deletes } = await off();
		await writes(laptop, PLAN, 'first\nsecond\nTHIRD\n');
		nextTells();
		await writesOwn('its own');
		await looks();
		expect(await deletes()).toMatchObject(REFUSED);
		await asks();
		expect(await deletes()).toMatchObject({ ok: true });
	});

	test('is refused where somebody wrote on top of its own again', async () => {
		const { laptop, asks, writesOwn, deletes } = await off();
		halfAMinute();
		await writesOwn('its own');
		await asks();
		await laptop.engine.syncNow();
		await writes(laptop, PLAN, `${laptop.fs.text(PLAN)}THIRD\n`);
		expect(await deletes()).toMatchObject(REFUSED);
	});

	test('goes where both had it open, and the words of the other came there as they were typed', async () => {
		const { laptop, other } = await two('person');
		await writesTwice(laptop, other);
		// (Before that it wrote on top of what it wasn't told of, too.)
		await writes(other, PLAN, 'first\nsecond\nits own\n');
		await writes(laptop, PLAN, 'first\nsecond\nTHIRD\nFOURTH\n');
		const at = await tab(other, PLAN);
		await until(() => ['its own', 'THIRD', 'FOURTH'].every((words) => at.note.text.toString().includes(words)));
		at.type(`${at.note.text.toString()}typed\n`);
		at.save();
		await other.engine.idle();
		const { history } = inCore();
		const { fileId } = await fileAt(other, PLAN);
		await until(() => history.lastDevice(fileId)?.device === other.info.deviceId);
		at.close();
		await other.engine.idle();
		expect(await gives(other)).toMatchObject({ ok: true });
	});

	test('of how many notes the server keeps who knows of their words has an end: those that had any last', async () => {
		world = new World();
		await world.setup('Ada');
		const core = inCore();
		for (let i = 0; i < 2_100; i++) core.keepWords(`note ${i}`, { by: 'a', knows: new Map() });
		core.knowsNow('b', 'note 100', 'all');
		core.keepWords('one more', { by: 'b', knows: new Map() });
		expect(core.lastWords.size).toBe(2_000);
		expect(['note 99', 'note 100', 'note 101', 'note 102', 'one more'].map((id) => core.lastWords.has(id))).toEqual([false, true, false, true, true]);
	});
});

/**
 * An older program reads in the log that somebody wrote in a note, and while it fetches that, the file goes, with words of its own that it hasn't sent.
 * It sends those, asks the log once more and sends the delete: by then it was told of the words, and they were in no file there.
 */
describe('a delete by an older program, right behind words of its own from before it had heard of the others', () => {
	/** Its requests one by one. Both devices have the same, and nothing waits to be told. */
	async function byHand(deleter: 'person' | 'agent') {
		const { laptop, other } = await two(deleter);
		const { fileId, version } = await fileAt(other, PLAN);
		await offlineButSignedIn(other);
		const asks = async (since: number) => (await rawAs(world, other, 'GET', `changes?since=${since}`)).body as { next: number; entries: { file: { fileId: string } }[] };
		const heard = (await asks(0)).next;
		await asks(heard);
		world.server.advance(31_000);
		await writes(laptop, PLAN, 'first\nWORDS\n');
		return {
			laptop,
			fileId,
			heard,
			asks,
			sendsOwn: (words: string) => sends(other, fileId, words),
			deletes: async () => (await commitAs(world, other, { op: 'delete', fileId, base: version }))[0]
		};
	}
	const REFUSED = { ok: false, code: 'conflict' };

	for (const deleter of ['person', 'agent'] as const)
		test(`is refused, and the note told of anew: once (${deleter})`, async () => {
			const { fileId, heard, asks, sendsOwn, deletes } = await byHand(deleter);
			const { next } = await asks(heard);
			await sendsOwn('its own\n');
			expect((await asks(next)).entries).toEqual([]);
			expect(await deletes()).toMatchObject(REFUSED);
			// (Not before it has asked again: what it has of the note by then has come.)
			expect(await deletes()).toMatchObject(REFUSED);
			const again = await asks(next);
			expect(again.entries.map(({ file }) => file.fileId)).toEqual([fileId]);
			await asks(again.next);
			await sendsOwn('more of its own\n');
			expect(await deletes()).toMatchObject({ ok: true });
		});

	test('goes where it had asked for more before it wrote: the words were there', async () => {
		const { heard, asks, sendsOwn, deletes } = await byHand('person');
		await asks((await asks(heard)).next);
		await sendsOwn('its own\n');
		expect(await deletes()).toMatchObject({ ok: true });
	});

	test('is refused where its device hasn’t asked for the log since the server woke, and they were written after that', async () => {
		const { heard, asks, sendsOwn, deletes } = await byHand('person');
		inCore().toldUpTo.clear();
		await sendsOwn('its own\n');
		expect(await deletes()).toMatchObject(REFUSED);
		await asks((await asks(heard)).next);
		expect(await deletes()).toMatchObject({ ok: true });
	});

	test('goes later on with more of its own, where the log told of the words together with its first', async () => {
		const { laptop, other } = await two('person');
		const { fileId, version } = await fileAt(other, PLAN);
		await offlineButSignedIn(other);
		world.server.advance(31_000);
		await writes(laptop, PLAN, 'first\nsecond\n');
		await writes(laptop, PLAN, 'first\nsecond\nTHIRD\n');
		inCore().sql.run('UPDATE log SET at = at - 31000');
		await sends(other, fileId, 'its own\n');
		const { next } = (await rawAs(world, other, 'GET', 'changes?since=0')).body as { next: number };
		await rawAs(world, other, 'GET', `changes?since=${next}`);
		world.server.advance(5_000);
		await sends(other, fileId, 'more of its own\n');
		expect((await commitAs(world, other, { op: 'delete', fileId, base: version }))[0]).toMatchObject({ ok: true });
	});

	test('goes where it had heard of the words, though somebody else’s delete had the note told of again', async () => {
		const { laptop, fileId, heard, asks, sendsOwn, deletes } = await byHand('person');
		await asks((await asks(heard)).next);
		await sendsOwn('its own\n');
		const { version } = await fileAt(laptop, PLAN);
		expect((await commitAs(world, laptop, { op: 'delete', fileId, base: version }))[0]).toMatchObject(REFUSED);
		expect(await deletes()).toMatchObject({ ok: true });
	});

	test('goes once the log told of the note with its own in it, and it had time to look', async () => {
		const { heard, asks, sendsOwn, deletes } = await byHand('person');
		const { next } = await asks(heard);
		await sendsOwn('its own\n');
		world.server.advance(31_000);
		await asks(next);
		world.server.advance(5_000);
		expect(await deletes()).toMatchObject({ ok: true });
	});
});

test('an access that deletes no more this hour is told of the words first: its person isn’t asked about a delete that wouldn’t go', async () => {
	const names = Array.from({ length: LIMITS.agentDeletesHour }, (_, i) => `Work/old/${i}.md`);
	const { laptop, other } = await two('agent', { names: [PLAN, ...names] });
	await offlineButSignedIn(other);
	const deleteOf = async (path: string) => {
		const { fileId, version } = await fileAt(laptop, path);
		return { op: 'delete' as const, fileId, base: version };
	};
	const looks = async (since = 0) => ((await rawAs(world, other, 'GET', `changes?since=${since}`)).body as { next: number }).next;
	await looks(await looks());
	const all = await Promise.all(names.map(deleteOf));
	expect((await commitAs(world, other, ...all)).every((r) => r.ok)).toBe(true);
	await writes(laptop, PLAN, 'first\nUNSEEN\n');
	const held = () => inCore().sql.all("SELECT 1 FROM agent_log WHERE kind = 'deletes-held'").length;
	expect(await commitAs(world, other, await deleteOf(PLAN))).toMatchObject([{ ok: false, code: 'conflict' }]);
	expect(held()).toBe(0);
	await looks(await looks());
	expect(await commitAs(world, other, await deleteOf(PLAN))).toMatchObject([{ ok: false, code: 'delete-brake' }]);
	expect(held()).toBe(1);
});

/** What hears of the vault only by what it asks for: an access's key, a phone's widget. Each is shown what is in a note, or it isn't. */
describe('a delete by what never reads the log', () => {
	type Asks = (path: string) => Promise<{ status: number; body: { error?: string; [key: string]: unknown } }>;

	/** Ada's laptop with a few notes, and an access whose key a program uses with no machine of its own. */
	async function byKey() {
		const { laptop, other } = await two('person');
		await offlineButSignedIn(other);
		const { bearer } = await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]);
		const tool = (name: 'delete' | 'read' | 'write' | 'edit', args: object) => raw(world, `Bearer ${bearer}`, 'POST', `agent-tools/${name}`, args);
		return { laptop, other, tool, deletes: ((path) => tool('delete', { path })) as Asks };
	}

	/** Ada's laptop with a few notes, and her phone's widget app: a device that may do only that. */
	async function byWidget() {
		const { laptop, other } = await two('person');
		await offlineButSignedIn(other);
		const keys = keysFrom(await generateKeys());
		const info = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('widget'), deviceName: 'phone' }, keys);
		const token = await (new Api(fetch, info, keys, Date.now) as unknown as { session(): Promise<string> }).session();
		const deletes = async (path: string, id?: string) => raw(world, `Bearer ${token}`, 'POST', 'widget', { cmd: { t: 'delete-note', id, fileId: (await fileAt(laptop, path)).fileId } });
		return { laptop, deletes };
	}

	for (const [who, starts, error] of [
		['an access’s key', byKey, 'changed'],
		['a phone’s widget', byWidget, 'conflict']
	] as const) {
		test(`${who}: refused once, where somebody has just written a single line in a note`, async () => {
			const { laptop, deletes } = await starts();
			world.server.advance(31_000);
			// (The log tells of it at once, and nobody here reads that.)
			await writes(laptop, PLAN, 'first\nSECOND\n');
			expect(await deletes(PLAN)).toMatchObject({ status: 409, body: { error } });
			expect(laptop.fs.text(PLAN)).toBe('first\nSECOND\n');
			expect((await deletes(PLAN)).status).toBe(200);
			await world.settle(2);
			expect(laptop.fs.text(PLAN)).toBeUndefined();
		});

		test(`${who}: refused again only where somebody wrote since`, async () => {
			const { laptop, deletes } = await starts();
			await writes(laptop, PLAN, 'first\nSECOND\n');
			expect((await deletes(PLAN)).status).toBe(409);
			await writes(laptop, PLAN, 'first\nSECOND\nTHIRD\n');
			expect((await deletes(PLAN)).status).toBe(409);
			expect((await deletes(PLAN)).status).toBe(200);
		});

		test(`${who}: at once, where the last words are half a minute old`, async () => {
			const { laptop, deletes } = await starts();
			await writes(laptop, PLAN, 'first\nsecond\n');
			world.server.advance(29_000);
			expect((await deletes(PLAN)).status).toBe(409);
			await writes(laptop, 'Work/rest 1.md', 'first\nsecond\n');
			world.server.advance(30_000);
			expect((await deletes('Work/rest 1.md')).status).toBe(200);
		});
	}

	test('a phone sends a command again whose answer it never got: refused, it’s refused again, and only the person’s next one goes', async () => {
		const { laptop, deletes } = await byWidget();
		await writes(laptop, PLAN, 'first\nSECOND\n');
		for (let i = 0; i < 3; i++) expect(await deletes(PLAN, 'one')).toMatchObject({ status: 409, body: { error: 'conflict' } });
		expect((await deletes(PLAN, 'two')).status).toBe(200);
	});

	test('what the access read just before goes at once, in a note read whole', async () => {
		const { laptop, tool, deletes } = await byKey();
		for (const path of [PLAN, 'Work/rest 1.md', 'Work/rest 2.md']) await writes(laptop, path, 'first\nsecond\n');
		await writes(laptop, PLAN, 'first\nsecond\nthird\n');
		await tool('read', { path: PLAN });
		expect((await deletes(PLAN)).status).toBe(200);
		await tool('read', { path: 'Work/rest 1.md', lines: 1 });
		expect((await deletes('Work/rest 1.md')).status).toBe(409);
		await tool('read', { path: 'Work/rest 2.md', line: 2 });
		expect((await deletes('Work/rest 2.md')).status).toBe(409);
	});

	test('what the access read before somebody wrote doesn’t', async () => {
		const { laptop, tool, deletes } = await byKey();
		await writes(laptop, PLAN, 'first\nsecond\n');
		await tool('read', { path: PLAN });
		await writes(laptop, PLAN, 'first\nsecond\nTHIRD\n');
		expect((await deletes(PLAN)).status).toBe(409);
	});

	test('what the access wrote itself goes at once, and not where it changed a word in what it hadn’t read', async () => {
		const { laptop, tool, deletes } = await byKey();
		await writes(laptop, PLAN, 'first\nSECOND\n');
		await tool('edit', { path: PLAN, find: 'first', replace: '1st' });
		expect((await deletes(PLAN)).status).toBe(409);
		expect((await deletes(PLAN)).status).toBe(200);
		await writes(laptop, 'Work/rest 1.md', 'first\nsecond\n');
		world.server.advance(31_000);
		await tool('edit', { path: 'Work/rest 1.md', find: 'first', replace: '1st' });
		expect((await deletes('Work/rest 1.md')).status).toBe(200);
	});

	test('nor where what it changed made the note so large that all of it is put in anew', async () => {
		const { laptop, tool, deletes } = await byKey();
		await writes(laptop, PLAN, 'first\nSECOND\n');
		expect((await tool('edit', { path: PLAN, find: 'first', replace: 'many words\n'.repeat(LIMITS.segmentHardCap / 10) })).status).toBe(200);
		expect(world.server.core(world.vault).segments.layout((await fileAt(laptop, PLAN)).fileId).keys.length).toBeGreaterThan(1);
		expect((await deletes(PLAN)).status).toBe(409);
		expect((await deletes(PLAN)).status).toBe(200);
	});

	test('two that never read the log are each refused once', async () => {
		const { laptop, deletes } = await byKey();
		const { bearer } = await makeAgent(laptop, 'Gemini', [{ path: 'Work', level: 'edit' }]);
		await writes(laptop, PLAN, 'first\nSECOND\n');
		expect((await deletes(PLAN)).status).toBe(409);
		expect((await raw(world, `Bearer ${bearer}`, 'POST', 'agent-tools/delete', { path: PLAN })).status).toBe(409);
		expect((await deletes(PLAN)).status).toBe(200);
	});

	test('an access clears away two hundred notes of its own without a question', async () => {
		const { tool, deletes } = await byKey();
		const own = Array.from({ length: 200 }, (_, i) => `Work/own/${i}.md`);
		for (const path of own) for (const text of ['one\n', 'two\n']) expect((await tool('write', { path, text })).status).toBe(200);
		for (const path of own) expect((await deletes(path)).status).toBe(200);
	});

	test('a machine that asks for the log no more: refused once, or never where it read the note', async () => {
		const { laptop, other } = await two('agent');
		await offlineButSignedIn(other);
		const tool = (name: 'delete' | 'read', path: string) => rawAs(world, other, 'POST', `agent-tools/${name}`, { path });
		world.server.advance(60_000);
		for (const path of [PLAN, 'Work/rest 1.md']) await writes(laptop, path, 'first\nUNSEEN\n');
		world.server.advance(60_000);
		expect((await tool('delete', PLAN)).status).toBe(409);
		expect((await tool('delete', PLAN)).status).toBe(200);
		await tool('read', 'Work/rest 1.md');
		expect((await tool('delete', 'Work/rest 1.md')).status).toBe(200);
	});
});

/** The history says nothing of who restored a note or put it in whole: it matters to whom the words before were known. */
describe('a delete by an older program that wrote in the note last, before somebody', () => {
	/** An older device that has all there is, and wrote in the note last. */
	async function wroteLast(text = 'first\n') {
		const { laptop, other } = await two('person');
		await writes(laptop, PLAN, 'first\nMUCH\n');
		world.server.advance(700_000);
		await world.settle(3);
		await writes(other, PLAN, text);
		world.server.advance(31_000);
		await world.settle(3);
		const { fileId, version } = await fileAt(other, PLAN);
		await offlineButSignedIn(other);
		const { next } = (await rawAs(world, other, 'GET', 'changes?since=0')).body as { next: number };
		await rawAs(world, other, 'GET', `changes?since=${next}`);
		return { laptop, fileId, deletes: async (d = other) => (await commitAs(world, d, { op: 'delete', fileId, base: version }))[0] };
	}

	for (const [how, small] of [
		['brought an earlier text of it back', true],
		['brought back one too large for a change in place', false]
	] as const)
		test(`${how}: is refused`, async () => {
			const { laptop, fileId, deletes } = await wroteLast();
			// (A text over the cap of one part of a note makes new parts.)
			if (!small) inCore().sql.run('UPDATE note_version_parts SET data = ? WHERE file_id = ?', new TextEncoder().encode('much of it\n'.repeat(LIMITS.segmentHardCap / 8)), fileId);
			const { versions } = (await rawAs(world, laptop, 'GET', `notes/${fileId}/versions`)).body as { versions: { n: number }[] };
			expect((await rawAs(world, laptop, 'POST', `notes/${fileId}/versions/${versions[0].n}/restore`)).status).toBe(200);
			expect(world.server.core(world.vault).segments.layout(fileId).keys.length > 1).toBe(!small);
			expect(await deletes()).toMatchObject({ ok: false, code: 'conflict' });
			expect(await deletes(laptop)).toMatchObject({ ok: true });
		});
});

const asCaller = (d: TestDevice) => ({ vault: world.vault, person: d.info.personId, device: d.info.deviceId });
const REFUSED = { ok: false, code: 'conflict' };

/** Two devices of `two`, or two machines of one access, signed in with their engines off, and what an older program asks of the server's core. */
async function atCore(deleter: 'person' | 'agent' | 'its machines' = 'person') {
	let { laptop, other } = await two(deleter === 'person' ? 'person' : 'agent');
	const { fileId, version } = await fileAt(laptop, PLAN);
	if (deleter === 'its machines') {
		const made = await makeAgent(laptop, 'Gemini', [{ path: 'Work', level: 'edit' }]);
		[laptop, other] = [await joinAgent(world, made), await joinAgent(world, made)];
	}
	world.server.advance(31_000);
	await world.settle(2);
	for (const d of world.devices) await offlineButSignedIn(d);
	return {
		laptop,
		other,
		fileId,
		/** Reads the log from there on as one page, and says where to go on. */
		asks: (core: VaultCore, d: TestDevice, since = 0) => core.changes(asCaller(d), since).next,
		fetches: (core: VaultCore, d: TestDevice, key = fileId) => core.noteState(asCaller(d), key, toBase64(Y.encodeStateVector(new Y.Doc()))),
		deletes: (core: VaultCore, d: TestDevice, file = { fileId, version }) => core.commit(asCaller(d), [{ op: 'delete', fileId: file.fileId, base: file.version }], [], null, false, true)[0]
	};
}
const atWork = () => world.server.core(world.vault);

/** Within half a minute, so that words wait to be told, and the last change of writer isn't written down. */
async function byTurns(one: TestDevice, two: TestDevice, fileId: string): Promise<void> {
	for (const [d, words] of [[one, 'one '], [two, 'two '], [one, 'UNSEEN ']] as const) await sends(d, fileId, words);
	expect(inCore().history.lastDevice(fileId)).toMatchObject({ device: one.info.deviceId });
}

/** Its alarm wakes the server to tell of what was written, and it sleeps on. */
function wokenAfterItTold(): VaultCore {
	world.server.advance(31_000);
	woken().tick();
	expect(inCore().sql.all('SELECT 1 FROM files WHERE log_due IS NOT NULL')).toEqual([]);
	return woken();
}

describe('a delete by an older program when the server has just woken', () => {
	for (const [who, deleter] of [
		['two devices of a person', 'person'],
		['two machines of an access', 'its machines']
	] as const) {
		test(`is refused once where ${who} wrote by turns: who wrote last isn’t written down, only that several did`, async () => {
			const { laptop, other, fileId, deletes, fetches } = await atCore(deleter);
			await byTurns(laptop, other, fileId);
			world.server.advance(12_000);
			const core = woken();
			expect((core as unknown as Core).history.lastDevice(fileId)).toMatchObject({ device: other.info.deviceId, several: true });
			// (A server from before this finds the device in it all the same.)
			const [{ source }] = inCore().sql.all('SELECT source FROM note_sources WHERE file_id = ?', fileId) as { source: string }[];
			expect([source, deviceOf(source)]).toEqual([`${other.info.deviceId}:sync:several`, other.info.deviceId]);
			expect(deletes(core, other)).toMatchObject(REFUSED);
			fetches(core, other);
			expect(deletes(core, other)).toMatchObject({ ok: true });
		});

		test(`is refused until its program heard of the words, where ${who} wrote by turns and the server told of it, and slept on`, async () => {
			const { laptop, other, fileId, deletes, asks } = await atCore(deleter);
			await byTurns(laptop, other, fileId);
			const heard = asks(atWork(), other);
			const core = wokenAfterItTold();
			const next = asks(core, other, heard);
			expect(deletes(core, other)).toMatchObject(REFUSED);
			asks(core, other, next);
			expect(deletes(core, other)).toMatchObject({ ok: true });
		});
	}

	test('is refused until its program heard of the words, where it wrote on top of them, and the server told of it, and slept on', async () => {
		const { laptop, other, fileId, deletes, asks } = await atCore();
		const heard = asks(atWork(), other);
		await sends(laptop, fileId, 'UNSEEN ');
		await sends(other, fileId, 'own ');
		const core = wokenAfterItTold();
		const next = asks(core, other, heard);
		expect(deletes(core, other)).toMatchObject(REFUSED);
		asks(core, other, next);
		expect(deletes(core, other)).toMatchObject({ ok: true });
	});

	for (const deleter of ['person', 'agent'] as const)
		test(`is refused until its program heard of an earlier text that somebody brought back (${deleter}’s note)`, async () => {
			const { laptop, other, fileId, deletes, asks } = await atCore(deleter);
			await sends(other, fileId, 'one ');
			world.server.advance(700_000);
			await sends(other, fileId, 'two ');
			world.server.advance(31_000);
			const heard = asks(atWork(), other);
			atWork().restoreNote(asCaller(laptop), fileId, 1);
			const core = wokenAfterItTold();
			const next = asks(core, other, heard);
			expect(deletes(core, other)).toMatchObject(REFUSED);
			asks(core, other, next);
			expect(deletes(core, other)).toMatchObject({ ok: true });
		});

	// (As every release up to 0.17.23 deletes: it says nothing of what it has.)
	for (const [when, wakes] of [
		['its words still wait to be told', () => (world.server.advance(12_000), woken())],
		['its words were told', wokenAfterItTold]
	] as const)
		test(`goes at once where nobody else ever wrote in the note, and ${when}`, async () => {
			const { other, fileId, deletes } = await atCore();
			// Typed as it is open, and sent in a catch-up, by turns: it's one device.
			for (const way of ['live', 'sync', 'live', 'sync', 'live']) {
				const reader = { person: other.info.personId, admin: false };
				inCore().applyNoteUpdate(reader, fileId, fromBase64(await ownWords(other, fileId, `${way} `)), null, `${other.info.deviceId}:${way}`);
				world.server.advance(3_000);
			}
			const core = wakes();
			// (Nor is anything kept of it: a vault has many notes.)
			expect((core as unknown as Core).lastWords.size).toBe(0);
			expect(deletes(core, other)).toMatchObject({ ok: true });
		});

	test('is refused where each knew the other’s words as it wrote, and only the last are unseen', async () => {
		const { laptop, other, fileId, deletes, fetches } = await atCore();
		const writesKnowing = async (d: TestDevice, words: string) => {
			expect(deletes(atWork(), d)).toMatchObject(REFUSED);
			fetches(atWork(), d);
			await sends(d, fileId, words);
		};
		await sends(laptop, fileId, 'one ');
		await writesKnowing(other, 'two ');
		await writesKnowing(laptop, 'UNSEEN ');
		expect(inCore().lastWords.size).toBe(0);
		expect(deletes(woken(), other)).toMatchObject(REFUSED);
	});

	test('goes where all was told before the server slept', async () => {
		const { laptop, other, fileId, deletes } = await atCore();
		await sends(laptop, fileId, 'one ');
		expect(deletes(woken(), other)).toMatchObject({ ok: true });
	});

	test('is refused where somebody wrote since it woke, and its device hasn’t asked since', async () => {
		const { laptop, other, fileId, deletes } = await atCore();
		const core = woken();
		core.noteUpdate(asCaller(laptop), fileId, await ownWords(laptop, fileId, 'one '));
		expect(deletes(core, other)).toMatchObject(REFUSED);
	});

	test('goes where the note came back, and its device wrote in it: that several had, before, counts no more', async () => {
		const { laptop, other, fileId, deletes, fetches } = await atCore();
		await byTurns(laptop, other, fileId);
		const core = woken();
		expect(deletes(core, other)).toMatchObject(REFUSED);
		fetches(core, other);
		core.noteUpdate(asCaller(other), fileId, await ownWords(other, fileId, 'knowing all '));
		expect(deletes(core, other)).toMatchObject({ ok: true });
	});

	test('an access’s own goes', async () => {
		const { laptop, other, deletes } = await atCore('agent');
		const path = 'Work/own.md';
		for (const text of ['one\n', 'two\n', 'three\n']) expect((await rawAs(world, other, 'POST', 'agent-tools/write', { path, text })).status).toBe(200);
		const file = await fileAt(laptop, path);
		// (In another way, by its program: it's the same machine.)
		await sends(other, file.fileId, 'four ');
		expect(inCore().sql.all('SELECT log_due FROM files WHERE file_id = ?', file.fileId)).toEqual([{ log_due: expect.any(Number) }]);
		expect(deletes(woken(), other, file)).toMatchObject({ ok: true });
	});

	test('nor does an access take words that a person wrote right after its own', async () => {
		const { laptop, other, deletes } = await atCore('agent');
		const path = 'Work/own.md';
		for (const text of ['one\n', 'two\n']) await rawAs(world, other, 'POST', 'agent-tools/write', { path, text });
		const file = await fileAt(laptop, path);
		await sends(laptop, file.fileId, 'UNSEEN ');
		expect(deletes(woken(), other, file)).toMatchObject(REFUSED);
	});

	test('that several wrote keeps no version more: by whom a note is said to be changed last stays', async () => {
		const { laptop, other, fileId } = await atCore();
		await byTurns(laptop, other, fileId);
		const versions = () => inCore().sql.all('SELECT n FROM note_versions WHERE file_id = ?', fileId).length;
		expect(versions()).toBe(1);
		world.server.advance(180_000);
		woken().noteUpdate(asCaller(other), fileId, await ownWords(other, fileId, 'later '));
		expect(versions()).toBe(1);
	});
});

describe('a delete by an older program, that the server is asked by itself', () => {
	test('is refused as well once the server let go of who knows the words, for so many other notes', async () => {
		const { laptop, other, fileId, deletes, asks } = await atCore();
		asks(atWork(), other, asks(atWork(), other));
		await byTurns(laptop, other, fileId);
		await sends(other, fileId, 'own ');
		inCore().lastWords.clear();
		expect(deletes(atWork(), other)).toMatchObject(REFUSED);
	});

	test('is refused until its program has fetched every part of the note', async () => {
		const { laptop, other, fileId, deletes, fetches, asks } = await atCore();
		const text = Array.from({ length: LIMITS.segmentHardCap / 40 }, (_, i) => `line ${i} of a note with a great many of them\n`).join('');
		inCore().rewriteNote({ person: laptop.info.personId, admin: true }, fileId, text, laptop.info.deviceId);
		const { keys } = atWork().segments.layout(fileId);
		expect(keys.length).toBeGreaterThan(1);
		asks(atWork(), other, asks(atWork(), other));
		world.server.advance(60_000);
		const words = new Y.Doc();
		textOf(words).insert(0, 'UNSEEN ');
		atWork().noteUpdate(asCaller(laptop), keys.at(-1)!, toBase64(Y.encodeStateAsUpdate(words)));
		expect(deletes(atWork(), other)).toMatchObject(REFUSED);
		// (One twice: its answer got lost.)
		for (const key of [keys[0], ...keys.slice(0, -1)]) fetches(atWork(), other, key);
		expect(deletes(atWork(), other)).toMatchObject(REFUSED);
		for (const key of keys) fetches(atWork(), other, key);
		expect(deletes(atWork(), other)).toMatchObject({ ok: true });
	});

	test('an edit sent again, which changes nothing, is no writing: whoever wrote last still did', async () => {
		const { laptop, other, fileId, deletes, asks } = await atCore();
		const again = await ownWords(other, fileId, 'two ');
		atWork().noteUpdate(asCaller(other), fileId, again);
		world.server.advance(60_000);
		for (const d of [laptop, other]) asks(atWork(), d, asks(atWork(), d));
		await sends(laptop, fileId, 'LAST ');
		atWork().noteUpdate(asCaller(other), fileId, again);
		expect(deletes(atWork(), other)).toMatchObject(REFUSED);
		expect(deletes(atWork(), laptop)).toMatchObject({ ok: true });
	});

	test('goes where the log has told of the note since for one person alone', async () => {
		const { laptop, other, fileId, deletes, asks } = await atCore();
		await laptop.engine.api.setPathSetting('folder', 'Work', 'hidden');
		const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
		await offlineButSignedIn(basia);
		await sends(laptop, fileId, 'heard ');
		asks(atWork(), other, asks(atWork(), other));
		await laptop.engine.api.setPathSetting('folder', 'Work', null);
		world.server.advance(LIMITS.loosenQuietMs);
		atWork().tick();
		const [last] = inCore().sql.all('SELECT action, person FROM log WHERE file_id = ? ORDER BY seq DESC LIMIT 1', fileId);
		expect(last).toEqual({ action: 'note', person: basia.info.personId });
		expect(deletes(atWork(), other)).toMatchObject({ ok: true });
	});
});
