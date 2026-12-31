import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS, type FileMeta } from '@oxidian/protocol';
import type { MemoryFs } from '@oxidian/sync-client';
import { commitAs, fileAt, joinAgent, makeAgent, renameOp } from './agent-harness';
import { offline, online, randomBytes, snapshot, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A device that joins and has its notes and small files brought many at a time, before their turn (`NoteDocs.bringAhead`,
 * `Transfers.bringAhead`), against one that fetches each by itself: whatever happens to a file between the two, both have to end with the
 * same vault. Each page of the log is what is brought, as soon as it was read.
 */
let world: World;
let laptop: TestDevice;
afterEach(() => world.stop());

type Ahead = { bringAhead(files: readonly FileMeta[]): Promise<void>; ahead: { bytes: number } };
interface Notes extends Ahead {
	unsentNotes(): string[];
	checkLayout(fileId: string): Promise<void>;
}
const insides = (d: TestDevice) => {
	const { notes, ctx } = d.engine as unknown as { notes: Notes; ctx: { transfers: Ahead } };
	return { notes, transfers: ctx.transfers };
};

const LONG = `${'a long line of a long note '.repeat(20)}\n`;
const FILES: Record<string, string> = {
	...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Notes/${i}.md`, `# ${i}\nthe words of ${i}\n`])),
	'Notes/empty.md': '',
	'Notes/other lines.md': 'one\r\ntwo\r\n',
	'Notes/in parts.md': LONG.repeat(1100),
	'Notes/much.md': LONG.repeat(6000),
	...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Files/${i}.txt`, `row ${i}\n`])),
	'Files/the same.txt': 'row 1\n',
	'Files/empty.txt': ''
};

async function start(files = FILES): Promise<void> {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	if (files === FILES) laptop.fs.files.set('Files/large.bin', { bytes: randomBytes(1_300_000, 5), mtime: 1 });
	await world.settle();
}

/** What a joining device asked for one at a time and many at once, and what its folder held each time the log was read. */
interface Joined {
	device: TestDevice;
	alone: { notes: string[]; chunks: number };
	many: { notes: number; chunks: number };
	/** How many bytes it held as `meanwhile` ran. */
	held: number;
	seen: Record<string, string>[];
}

/**
 * @param brought - whether each page of the log is brought at once, before any of it is applied
 * @param who - an AI access's machine, or another person's first device
 * @param meanwhile - done once, right after the first page was read, and brought
 */
async function join(brought: boolean, who: 'agent' | 'person', meanwhile?: (d: TestDevice) => unknown, options: JoinOptions = {}): Promise<Joined> {
	const joined: Joined = { device: null!, alone: { notes: [], chunks: 0 }, many: { notes: 0, chunks: 0 }, held: 0, seen: [] };
	const prepare = (d: TestDevice) => {
		const { api } = d.engine;
		const { changes, noteState, getChunk, noteStates, chunkBundle } = api;
		api.noteState = (key, sv) => (joined.alone.notes.push(key), noteState(key, sv));
		api.getChunk = (hash) => (joined.alone.chunks++, getChunk(hash));
		api.noteStates = (ids) => (joined.many.notes++, noteStates(ids));
		api.chunkBundle = (hashes) => (joined.many.chunks++, chunkBundle(hashes));
		api.changes = async (since) => {
			const page = await changes(since);
			joined.seen.push(snapshot(d.fs));
			const files = page.entries.flatMap((e) => (e.action === 'hidden' ? [] : [e.file]));
			const { notes, transfers } = insides(d);
			if (brought) await Promise.all([notes.bringAhead(files), transfers.bringAhead(files)]);
			if (files.length && meanwhile) {
				joined.held = notes.ahead.bytes;
				const once = meanwhile;
				meanwhile = undefined;
				await once(d);
			}
			return page;
		};
	};
	if (who === 'person') joined.device = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', options);
	else {
		// Joined, and begun anew with nothing here, so that nothing was asked for before it's watched.
		const first = await joinAgent(world, await makeAgent(laptop, 'Claude', ['Notes', 'Files'].map((path) => ({ path, level: 'edit' as const }))), [], options);
		await offline(first);
		joined.device = await world.joined(first.name, first.info, (first.engine as unknown as { ports: { keys: never } }).ports.keys, options);
	}
	prepare(joined.device);
	await online(joined.device);
	return joined;
}

const copies = (fs: MemoryFs) => [...fs.files.keys()].filter((path) => /conflict|unsaved/i.test(path));
const vault = (d: TestDevice) => Object.fromEntries(Object.entries(snapshot(d.fs)).filter(([path]) => /^(Notes|Files)\//.test(path)));
/** What went wrong, as the person is told. */
const told = (d: TestDevice) => d.events.filter(({ type }) => ['conflict', 'error', 'refused', 'unsaved', 'conflict-cap'].includes(type));

describe('joining', () => {
	for (const who of ['person', 'agent'] as const)
		test(`${who === 'agent' ? 'an AI access’s machine' : 'a person’s device'} gets the same vault either way, and asks for next to none of it one at a time`, async () => {
			await start();
			const one = await join(false, who);
			await world.settle();
			const many = await join(true, who);
			await world.settle();
			expect(vault(many.device)).toEqual(vault(laptop));
			expect(vault(one.device)).toEqual(vault(laptop));
			expect([told(many.device), copies(many.device.fs), insides(many.device).notes.unsentNotes()]).toEqual([[], [], []]);

			expect(one.alone.notes.length).toBeGreaterThan(40);
			const large = (await fileAt(laptop, 'Notes/much.md')).fileId;
			expect(many.alone.notes.filter((key) => !key.startsWith(large))).toEqual([]);
			expect(many.many.notes).toBeLessThanOrEqual(3);
			const chunksOfLarge = (await fileAt(laptop, 'Files/large.bin')).chunks!.length;
			expect(many.alone.chunks).toBe(chunksOfLarge);
			expect(one.alone.chunks).toBeGreaterThan(40 + chunksOfLarge);
			expect(many.many.chunks).toBe(Math.ceil(40 / LIMITS.chunkBundleMax));
		}, 60_000);
});

type Texts = Record<string, string | undefined>;
/** What happens to a note and a file after they were brought and before their turn; what is written first (`before`), and what is there in the end. */
const EVENTS: Record<string, { does: () => Promise<unknown>; before: Texts; after: Texts }> = {
	edited: {
		does: async () => {
			laptop.fs.put('Notes/a.md', 'the first line\nnew words\n');
			laptop.fs.put('Files/a.txt', 'row new\n');
			await laptop.engine.syncNow();
		},
		before: { 'Notes/a.md': 'the first line\n', 'Files/a.txt': 'row a\n' },
		after: { 'Notes/a.md': 'the first line\nnew words\n', 'Files/a.txt': 'row new\n' }
	},
	'grown, and split into segments': {
		does: async () => {
			laptop.fs.put('Notes/a.md', LONG.repeat(1100));
			await laptop.engine.syncNow();
			const { fileId } = await fileAt(laptop, 'Notes/a.md');
			await insides(laptop).notes.checkLayout(fileId);
			expect(world.server.core(world.vault).segments.layout(fileId).keys.length).toBeGreaterThan(1);
		},
		before: { 'Notes/a.md': 'the first line\n' },
		after: { 'Notes/a.md': LONG.repeat(1100) }
	},
	moved: {
		does: async () => commitAs(world, laptop, await renameOp(laptop, 'Notes/a.md', 'Notes/Deep/b.md'), await renameOp(laptop, 'Files/a.txt', 'Files/Deep/b.txt')),
		before: { 'Notes/a.md': 'the first line\n', 'Files/a.txt': 'row a\n' },
		after: { 'Notes/a.md': undefined, 'Notes/Deep/b.md': 'the first line\n', 'Files/a.txt': undefined, 'Files/Deep/b.txt': 'row a\n' }
	},
	'moved, with another in its place': {
		does: async () => {
			await commitAs(world, laptop, await renameOp(laptop, 'Notes/a.md', 'Notes/b.md'));
			await laptop.engine.syncNow();
			laptop.fs.put('Notes/a.md', 'another note\n');
			await laptop.engine.syncNow();
		},
		before: { 'Notes/a.md': 'the first line\n' },
		after: { 'Notes/a.md': 'another note\n', 'Notes/b.md': 'the first line\n' }
	},
	deleted: {
		does: async () => {
			for (const path of ['Notes/a.md', 'Files/a.txt']) {
				const { fileId, version } = await fileAt(laptop, path);
				expect(await commitAs(world, laptop, { op: 'delete', fileId, base: version })).toMatchObject([{ ok: true }]);
			}
		},
		before: { 'Notes/a.md': 'the first line\n', 'Files/a.txt': 'row a\n' },
		after: { 'Notes/a.md': undefined, 'Files/a.txt': undefined }
	},
	'closed to it': {
		does: async () => {
			for (const path of ['Notes/a.md', 'Files/a.txt']) await laptop.engine.api.setPathSetting('file', (await fileAt(laptop, path)).fileId, 'hidden');
		},
		before: { 'Notes/a.md': 'the first line\n', 'Files/a.txt': 'row a\n' },
		after: { 'Notes/a.md': undefined, 'Files/a.txt': undefined }
	}
};

describe('between being brought and its turn', () => {
	for (const [event, { does, before, after }] of Object.entries(EVENTS))
		for (const who of ['person', 'agent'] as const)
			for (const brought of [false, true])
				test(`${event}: ${who === 'agent' ? 'an AI access’s machine' : 'a person’s device'} that ${brought ? 'had it brought' : 'fetches it by itself'} has in the end what the vault has`, async () => {
					await start({ 'Notes/a.md': 'the first line\n', 'Files/a.txt': 'row a\n', 'Notes/z.md': 'untouched\n' });
					const joined = await join(brought, who, does);
					await world.settle();
					if (brought) {
						// It was here to be used, and was: this is what was written first.
						expect(joined.held).toBeGreaterThan(0);
						const first = joined.seen.find((files) => 'Notes/z.md' in files)!;
						expect<Texts>(Object.fromEntries(Object.keys(before).map((path) => [path, first[path]]))).toEqual(before);
					}
					const { device } = joined;
					expect(vault(device)).toEqual(JSON.parse(JSON.stringify({ 'Notes/z.md': 'untouched\n', 'Files/a.txt': 'row a\n', ...after })));
					expect([copies(device.fs), insides(device).notes.unsentNotes(), insides(device).notes.ahead.bytes]).toEqual([[], [], 0]);
					// (One that asks for a file by itself is told that it isn't there, where that went or was closed.)
					if (brought) expect(told(device)).toEqual([]);
				}, 60_000);

	for (const brought of [false, true])
		test(`something else at its name here, ${brought ? 'after it was brought' : 'with each fetched by itself'}: both are there in the end, for everybody`, async () => {
			await start({ 'Notes/a.md': 'the first line\n', 'Files/a.txt': 'row a\n' });
			const { device } = await join(brought, 'person', (d) => {
				d.fs.put('Notes/a.md', 'made here\n');
				d.fs.put('Files/a.txt', 'row here\n');
			});
			await world.settle(6);
			expect(vault(device)).toEqual(vault(laptop));
			expect(Object.values(vault(device)).sort()).toEqual(['made here\n', 'row a\n', 'row here\n', 'the first line\n']);
		}, 60_000);

	test('edited before the log was read: what was brought before that isn’t taken for the note, as nothing tells of that edit again', async () => {
		await start({ 'Notes/a.md': 'the first line\n' });
		const device = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
		const { api } = device.engine;
		await insides(device).notes.bringAhead((await api.snapshot()).files);
		expect(insides(device).notes.ahead.bytes).toBeGreaterThan(0);
		laptop.fs.put('Notes/a.md', 'the first line\nnew words\n');
		await laptop.engine.syncNow();
		await online(device);
		await world.settle();
		expect(vault(device)).toEqual({ 'Notes/a.md': 'the first line\nnew words\n' });
	}, 60_000);

	test('stopped: nothing of the notes is left, and the next start goes on from there', async () => {
		await start();
		let stopped: Promise<void> | undefined;
		const joined = await join(true, 'person', (d) => void (stopped = offline(d)));
		await until(() => !!stopped);
		await stopped;
		const { device } = joined;
		expect(joined.held).toBeGreaterThan(0);
		expect(insides(device).notes.ahead.bytes).toBe(0);
		expect(Object.keys(vault(device)).length).toBeLessThan(Object.keys(vault(laptop)).length);
		await online(device);
		await world.settle();
		expect(vault(device)).toEqual(vault(laptop));
	}, 60_000);
});

describe('when it doesn’t come', () => {
	/** A network that does something to the answers of the two routes that give many at once. */
	const net = (to: (route: string, answer: Response) => Promise<Response>, asked: string[]): JoinOptions => ({
		fetch: (async (url: string, init?: RequestInit) => {
			const answer = await fetch(url, init);
			const route = /\/(notes\/states|chunks\/bundle)$/.exec(url)?.[1];
			if (!route) return answer;
			asked.push(route);
			return to(route, answer);
		}) as typeof fetch
	});
	/** An answer with other bytes. */
	const other = async (answer: Response, change: (bytes: Uint8Array) => Uint8Array) => new Response(change(new Uint8Array(await answer.arrayBuffer())) as BodyInit, { headers: { 'content-type': answer.headers.get('content-type')! } });
	const WAYS: Record<string, { to: (route: string, answer: Response) => Promise<Response>; once?: true }> = {
		'an older server': { to: async (route) => (route === 'notes/states' ? Response.json({ error: 'bad-request' }, { status: 400 }) : Response.json({ error: 'not-found' }, { status: 404 })), once: true },
		'an answer cut off in the middle': { to: (_, answer) => other(answer, (bytes) => bytes.slice(0, bytes.length >> 1)) },
		'no connection just then': { to: () => Promise.reject(new TypeError('no connection')) },
		'too many requests': { to: async () => new Response('', { status: 429 }) },
		'other bytes than their hash says': { to: async (route, answer) => (route === 'notes/states' ? answer : other(answer, (bytes) => bytes.map((byte, at) => (at === 32 + 1 + 8 ? byte ^ 1 : byte)))) }
	};
	for (const [way, { to, once }] of Object.entries(WAYS))
		test(`${way}: everything comes all the same, and nothing is told of it`, async () => {
			await start();
			const asked: string[] = [];
			const { device, alone } = await join(true, 'person', undefined, net(to, asked));
			await world.settle();
			expect(vault(device)).toEqual(vault(laptop));
			expect([told(device), copies(device.fs)]).toEqual([[], []]);
			expect(new Set(asked)).toEqual(new Set(['notes/states', 'chunks/bundle']));
			expect(alone.chunks).toBeGreaterThan(0);
			if (!once) return;
			asked.length = 0;
			laptop.fs.put('Notes/later.md', 'more\n');
			laptop.fs.put('Files/later.txt', 'more\n');
			await world.settle();
			expect(vault(device)).toEqual(vault(laptop));
			expect(asked).toEqual([]);
		}, 60_000);
});
