import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { joinTexts } from '@oxidian/notes';
import { LIMITS, SyncError } from '@oxidian/protocol';
import { joinAgent, makeAgent } from './agent-harness';
import { offline, online, until, World, type TestDevice } from './harness';
import { pairingOf, startFrom, stateOf } from './kill-at-every-step';

/**
 * The server refuses what Basia wrote (she may only read the note by now, or it became too large), and her requests fail from that
 * moment on, as when a phone leaves the Wi-Fi. Once she is connected again, and Arthur has written on, her words must still be
 * somewhere on her device, and she must know where.
 */
// Well past what each takes, for a busy computer.
setDefaultTimeout(60_000);
const UNSAVED = '.oxidian/unsaved/';

let world: World;
let arthur: TestDevice;
let basia: TestDevice;
/** Whom the folder is closed to. */
let carl: TestDevice;
/** Basia's requests fail, though her socket may stay; `atRefusal`: they start to as soon as one is refused. */
let down = false;
let atRefusal = false;
/** Her requests to read what others did fail, and nothing else does; `asked`: how many requests she made. */
let logFails = false;
let asked = 0;
/** What she is told of the note. */
let told: string[];

const cutOff = (async (input: RequestInfo | URL, init?: RequestInit) => {
	if (down) throw new TypeError('Failed to fetch');
	asked++;
	if (logFails && /\/changes/.test(String(input))) return Response.json({ error: 'server-error' }, { status: 503 });
	const answer = await fetch(input, init);
	if (atRefusal && answer.status === 403) down = true;
	return answer;
}) as typeof fetch;

beforeEach(async () => {
	down = atRefusal = logFails = false;
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', { fetch: cutOff });
	carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	await online(basia);
	await online(carl);
	await until(() => [arthur, basia, carl].every((d) => d.engine.connected));
	told = [];
	for (const type of ['unsaved', 'stays', 'conflict'] as const) basia.engine.on(type, ({ path }: { path: string }) => told.push(`${type} ${path}`));
	await rules('edit');
	arthur.fs.put('Site/n.md', 'one\n');
	await world.settle();
	expect([basia.fs.text('Site/n.md'), carl.fs.text('Site/n.md')]).toEqual(['one\n', undefined]);
});
afterEach(() => world.stop());

/** What Basia may do in the folder. */
const rules = (level: 'edit' | 'read' | 'hidden') =>
	arthur.engine.api.setRules([
		{ id: 'carl', filter: 'file.inFolder("Site")', who: [carl.info.personId], level: 'hidden' },
		{ id: 'basia', filter: 'file.inFolder("Site")', who: [basia.info.personId], level }
	]);
/** The files of a device that have a text in them. */
const where = (text: string, d = basia) => [...d.fs.files.keys()].filter((path) => d.fs.text(path)?.includes(text));
/** The same, of the vault's own: a copy of what was refused never lies among them. */
const inVault = (text: string, d = basia) => where(text, d).filter((path) => !path.startsWith(UNSAVED));

function saves(d: TestDevice, path: string, text: string): void {
	d.fs.put(path, text);
	d.engine.fileChanged(path);
}

/** A program saves her words in the note, which she may only read by now, and the line drops as they're refused. */
async function refused(): Promise<void> {
	await rules('read');
	atRefusal = true;
	saves(basia, 'Site/n.md', 'one\nbasia\n');
	await until(() => down);
	await basia.engine.idle();
}

/** She's connected again, and everybody catches up. */
async function isBack(): Promise<void> {
	down = atRefusal = false;
	if (!basia.online) await online(basia);
	basia.engine.nudge();
	await until(() => basia.engine.connected, 20_000);
	await world.settle(5);
}

/** The same, Arthur having written in the note meanwhile. */
async function isBackAfterHim(): Promise<void> {
	saves(arthur, 'Site/n.md', 'one\narthur\n');
	await arthur.engine.idle();
	await isBack();
}

/** Her words are kept aside, once, she knows it, and the note is as Arthur has it, for everybody. */
function expectAside(words = 'basia'): void {
	expect(where(words)).toEqual([`${UNSAVED}Site/n.md`]);
	expect(told).toEqual(['unsaved Site/n.md']);
	for (const d of [arthur, basia]) expect(d.fs.text('Site/n.md')).toBe('one\narthur\n');
	expect([where(words, arthur), where(words, carl)]).toEqual([[], []]);
}

describe('a closed note, saved by another program', () => {
	for (const restarts of [false, true])
		test(`her words are kept aside${restarts ? ', also when Obsidian ends before she is connected again' : ''}`, async () => {
			await refused();
			expect(inVault('basia')).toEqual(['Site/n.md']);
			if (restarts) await offline(basia);
			await isBackAfterHim();
			expectAside();
		});

	test('its segments change just as it is refused', async () => {
		await rules('read');
		const { api } = basia.engine;
		const real = api.noteState.bind(api);
		atRefusal = true;
		api.noteState = async (...asked: Parameters<typeof real>) => {
			if (!down) return real(...asked);
			throw new SyncError('old-epoch', 409);
		};
		saves(basia, 'Site/n.md', 'one\nbasia\n');
		await until(() => down);
		await basia.engine.idle();
		api.noteState = real;
		await isBackAfterHim();
		expectAside();
	});
});

describe('an open note', () => {
	for (const [what, typed] of [['may only read it by now', 'basia\n'], ['pasted too much', `basia ${'y'.repeat(LIMITS.segmentHardCap)}\n`]] as const)
		test(`somebody who ${what}: the tab keeps showing the words, and they are kept aside`, async () => {
			const note = (await basia.engine.openNote('Site/n.md'))!;
			await until(() => note.answered === true);
			if (typed.length < 10) await rules('read');
			down = true;
			note.text.insert(4, typed);
			await until(() => basia.events.length > 0);
			await basia.engine.idle();
			expect(joinTexts(note.segments())).toContain('basia');
			note.release();
			await basia.engine.idle();
			await isBackAfterHim();
			expectAside();
		});

	test('what she types on after the refusal, still without a connection, is kept with it', async () => {
		const note = (await basia.engine.openNote('Site/n.md'))!;
		await until(() => note.answered === true);
		await rules('read');
		down = true;
		note.text.insert(4, 'basia\n');
		await until(() => basia.events.length > 0);
		await basia.engine.idle();
		// As her editor does: into the note as the tab has it now.
		const last = note.segments().at(-1)!;
		last.insert(last.length, 'and more\n');
		await basia.engine.idle();
		note.release();
		await basia.engine.idle();
		await isBackAfterHim();
		expect(where('and more')).toEqual([`${UNSAVED}Site/n.md`]);
		expectAside();
	});
});

test('what she types is refused in two goes, and the line drops between them: her words are kept aside once, and nothing else', async () => {
	const note = (await basia.engine.openNote('Site/n.md'))!;
	await until(() => note.answered === true);
	await rules('read');
	const inside = basia.engine as unknown as { notes: { refused(fileId: string, code?: string): void }; conn: { start(): void; stop(): void }; enqueue(work: () => Promise<void>): void };
	const { refused: tell } = inside.notes;
	// The second refusal waits behind the first, and by then there's no connection.
	inside.notes.refused = (fileId, code) => {
		tell(fileId, code);
		inside.enqueue(async () => {
			down = true;
			inside.conn.stop();
		});
		tell(fileId, code);
	};
	note.text.insert(4, 'basia\n');
	await until(() => down);
	await basia.engine.idle();
	inside.notes.refused = tell;
	expect(where('basia')).toEqual([`${UNSAVED}Site/n.md`]);
	note.release();
	await basia.engine.idle();

	await rules('hidden');
	inside.conn.start();
	await isBack();
	expect([...basia.fs.files.keys()].filter((path) => path.includes('Site/'))).toEqual([`${UNSAVED}Site/n.md`]);
	expect(told).toEqual(['unsaved Site/n.md']);
});

test("the server's copy can't be had while she is connected: a pass asks for it a few times, not for ever, and the words come aside once it can", async () => {
	const { api } = basia.engine;
	const real = api.noteState.bind(api);
	let asked = 0;
	await rules('read');
	// (The whole of it, as it's asked for when the note starts over: what a catch-up asks for says what is here already.)
	api.noteState = async (key, has) => {
		if (has !== 'AA==') return real(key, has);
		asked++;
		throw new SyncError('server-error', 503);
	};
	saves(basia, 'Site/n.md', 'one\nbasia\n');
	await until(() => basia.events.some((e) => e.type === 'error'));
	await basia.engine.idle();
	[asked, basia.events.length] = [0, 0];
	await basia.engine.syncNow();
	expect(asked).toBeLessThan(5);
	expect(basia.events.filter((e) => e.type === 'error').length).toBeLessThan(2);
	expect(inVault('basia')).toEqual(['Site/n.md']);
	api.noteState = real;
	await isBackAfterHim();
	expectAside();
});

test('saved twice while her requests fail, and the file has the older text again as the note is closed to her: what she wrote last is kept aside too', async () => {
	down = true;
	saves(basia, 'Site/n.md', 'one\nbasia\nand more\n');
	await basia.engine.idle();
	await rules('hidden');
	// (By a program that tells nobody.)
	basia.fs.put('Site/n.md', 'one\nbasia\n');
	await isBack();
	expect(where('and more')).toHaveLength(1);
	expect(inVault('basia')).toEqual([]);
});

test('closed to her, and the server fails as it is asked what became of the note: a pass asks a few times, not for ever, and the words come aside once it answers', async () => {
	const note = (await basia.engine.openNote('Site/n.md'))!;
	await until(() => note.answered === true);
	const { conn } = basia.engine as unknown as { conn: { start(): void; stop(): void } };
	conn.stop();
	await until(() => !basia.engine.connected);
	logFails = true;
	await rules('hidden');
	note.text.insert(4, 'basia\n');
	await until(() => basia.events.some((e) => e.type === 'error'));
	await basia.engine.idle();
	asked = 0;
	await basia.engine.syncNow();
	expect(asked).toBeLessThan(10);
	logFails = false;
	await basia.engine.syncNow();
	expect(where('basia')).toEqual([`${UNSAVED}Site/n.md`]);
	conn.start();
});

describe('before she is connected again', () => {
	for (const restarts of [false, true]) {
		const how = restarts ? '; and she starts Obsidian again' : '';

		for (const [what, closes] of [['closed to her', () => rules('hidden')], ['marked Private', () => saves(arthur, 'Site/n.md', '---\nprivate: true\n---\none\n')]] as const)
			test(`the note is ${what}${how}: it goes from her device, and her words are kept aside`, async () => {
				await refused();
				if (restarts) await offline(basia);
				await closes();
				await arthur.engine.idle();
				await isBack();
				expect(where('basia')).toEqual([`${UNSAVED}Site/n.md`]);
				expect(told).toEqual(['unsaved Site/n.md']);
				expect(basia.fs.files.has('Site/n.md')).toBe(false);
				expect([where('basia', arthur), where('basia', carl)]).toEqual([[], []]);
			});

		test(`Arthur deletes the note${how}: with her words it stays, for whom it was open to, as one written in offline does`, async () => {
			await refused();
			if (restarts) await offline(basia);
			arthur.fs.files.delete('Site/n.md');
			arthur.engine.fileDeleted('Site/n.md');
			await arthur.engine.idle();
			await isBack();
			for (const d of [arthur, basia]) expect(d.fs.text('Site/n.md')).toBe('one\nbasia\n');
			expect(told).toEqual(['stays Site/n.md']);
			expect(where('basia', carl)).toEqual([]);
		});
	}

	test('she deletes the note herself: it goes from her device, and what else is new there reaches the others', async () => {
		await refused();
		basia.fs.files.delete('Site/n.md');
		basia.engine.fileDeleted('Site/n.md');
		saves(basia, 'Mine/made-up.txt', 'made up');
		await basia.engine.idle();
		await isBack();
		await until(() => arthur.fs.text('Mine/made-up.txt') === 'made up', 20_000);
		expect(where('basia')).toEqual([]);
		expect(arthur.fs.text('Site/n.md')).toBe('one\n');
	});
});

test('her own note, marked Private, that she pasted too much into: the words are kept aside on that device alone', async () => {
	const phone = await world.join(await basia.engine.api.invite('device'), 'Basia', "Basia's phone");
	await online(phone);
	const own = '---\nprivate: true\n---\nmine\n';
	saves(basia, 'Diary.md', own);
	await world.settle();
	expect([arthur, basia, carl, phone].map((d) => d.fs.text('Diary.md'))).toEqual([undefined, own, undefined, own]);

	const note = (await basia.engine.openNote('Diary.md'))!;
	await until(() => note.answered === true);
	down = true;
	note.text.insert(own.length, `basia ${'y'.repeat(LIMITS.segmentHardCap)}\n`);
	await until(() => basia.events.length > 0);
	await basia.engine.idle();
	note.release();
	await basia.engine.idle();
	await isBack();
	expect(where('basia')).toEqual([`${UNSAVED}Diary.md`]);
	expect(told).toEqual(['unsaved Diary.md']);
	expect([basia, phone].map((d) => d.fs.text('Diary.md'))).toEqual([own, own]);
	expect([arthur, carl, phone].map((d) => where('basia', d))).toEqual([[], [], []]);
	expect([arthur, carl].map((d) => d.fs.files.has('Diary.md'))).toEqual([false, false]);
});

test('saved while her requests fail, though she still counts as connected, and Obsidian ends: closed to her by the next start, the words are kept aside', async () => {
	down = true;
	saves(basia, 'Site/n.md', 'one\nbasia\n');
	const { notes, conn } = basia.engine as unknown as { notes: { dirty: Set<string>; flushing: unknown; stalled: boolean; saved(): Promise<void> }; conn: { stop(): void } };
	await until(() => notes.stalled && !notes.flushing);
	expect(basia.engine.connected).toBe(true);
	await notes.saved();
	const state = stateOf(basia);
	conn.stop();
	await rules('hidden');
	const next = startFrom(state, pairingOf(basia));
	await next.done();
	await next.engine.stop();
	expect([...next.fs.files.keys()].filter((path) => next.fs.text(path)?.includes('basia'))).toEqual([`${UNSAVED}Site/n.md`]);
});

test("an agent's machine keeps the words aside at once, without waiting for the connection", async () => {
	const made = await makeAgent(arthur, 'Helper', [{ path: 'Site', level: 'read' }]);
	const agent = await joinAgent(world, made, ['Site'], { fetch: cutOff });
	await world.settle();
	await until(() => agent.fs.text('Site/n.md') === 'one\n');
	atRefusal = true;
	saves(agent, 'Site/n.md', 'one\nwritten there\n');
	await until(() => down);
	await agent.engine.idle();
	expect(where('written there', agent)).toContain(`${UNSAVED}Site/n.md`);
	saves(arthur, 'Site/n.md', 'one\narthur\n');
	await arthur.engine.idle();
	down = atRefusal = false;
	await world.settle(5);
	expect(where('written there', agent)).toEqual([`${UNSAVED}Site/n.md`]);
	for (const d of [arthur, agent]) expect(d.fs.text('Site/n.md')).toBe('one\narthur\n');
});
