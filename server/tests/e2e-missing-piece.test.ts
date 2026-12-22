import { afterEach, expect, test } from 'bun:test';
import { applyChange, joinTexts, textOf, Y } from '@oxidian/notes';
import { decodeFrame, FRAME, LIMITS, toBase64 } from '@oxidian/protocol';
import { LiveText, type LiveTextView, type SocketLike } from '@oxidian/sync-client';
import { online, randomBytes, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A change builds on the ones its writer made before it. One that reaches the server without them can't be used yet: Yjs
 * keeps it aside in memory, and takes it in without a word once the rest comes. The server then had a text that was
 * neither stored nor passed on, and the other devices never agreed with it again.
 */
let world: World;
afterEach(() => world.stop());

type Frame = string | Uint8Array;
interface Inside {
	notes: { conn: { send(data: Frame): boolean }; docs: Map<string, Y.Doc>; isLive(id: string): boolean };
}
const inside = (d: TestDevice) => (d.engine as unknown as Inside).notes;
const core = () => world.server.core(world.vault);
const idOf = async (d: TestDevice, path: string) => (await d.engine.api.snapshot()).files.find((f) => f.path === path)!.fileId;
const isEdit = (data: Frame) => typeof data !== 'string' && decodeFrame(data)?.type !== FRAME.awareness;

/** Arthur's note at `path`, open live on his laptop and on Basia's. */
async function bothOpen(path: string, text: string) {
	world = new World();
	const arthur = await world.setup('Arthur');
	await online(arthur);
	arthur.fs.put(path, text);
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await world.settle();
	const id = await idOf(arthur, path);
	const [a, b] = [(await arthur.engine.openNote(path))!, (await basia.engine.openNote(path))!];
	await until(() => inside(arthur).isLive(id) && inside(basia).isLive(id));
	return { arthur, basia, id, a, b };
}

/** What the server has stored of the note, read as after it woke: nothing kept in memory. */
function stored(id: string): string {
	core().segments.forget(id);
	return core().segments.text(id);
}

/** The text on a device that joins only now. */
async function newDevice(arthur: TestDevice, path: string): Promise<string | undefined> {
	const late = await world.join(await arthur.engine.api.invite('person'), 'Cleo', "Cleo's laptop", 'Cleo');
	await online(late);
	await world.settle();
	return late.fs.text(path);
}

/** Every edit frame `d` sends from now on goes through `pass`, which gives what is really sent, in order. */
function edits(d: TestDevice, pass: (frame: Uint8Array, nth: number) => Uint8Array[]): () => void {
	const { conn } = inside(d);
	const send = conn.send.bind(conn);
	let n = 0;
	conn.send = (data) => (isEdit(data) ? pass(data as Uint8Array, n++).every(send) : send(data));
	return () => void (conn.send = send);
}

for (const [what, text] of [['a note', 'one\n'], ['a note in several segments', `${'lorem ipsum dolor sit amet\n'.repeat(30_000)}`]] as const) {
	test(`${what}: a change that is lost, and the next one builds on it: both go up, are stored, passed on, and come to a new device`, async () => {
		const { arthur, id, a, b } = await bothOpen('n.md', text);
		const undo = edits(arthur, (frame, n) => (n === 0 ? [] : [frame]));
		applyChange(a.segments(), 0, 0, 'first ', 'editor');
		await Bun.sleep(30);
		applyChange(a.segments(), 6, 6, 'second ', 'editor');
		const want = `first second ${text}`;
		await until(() => joinTexts(b.segments()) === want);
		undo();
		expect(stored(id)).toBe(want);
		// And it goes on as if nothing had been.
		applyChange(b.segments(), 0, 0, 'third ', 'editor');
		await until(() => joinTexts(a.segments()) === `third ${want}`);
		expect(stored(id)).toBe(`third ${want}`);
		expect(await newDevice(arthur, 'n.md')).toBe(`third ${want}`);
	}, 60_000);

	test(`${what}: two changes that arrive the wrong way round: the same`, async () => {
		const { arthur, id, a, b } = await bothOpen('n.md', text);
		let first: Uint8Array | null = null;
		const undo = edits(arthur, (frame, n) => (n === 0 ? ((first = frame), []) : n === 1 ? [frame, first!] : [frame]));
		applyChange(a.segments(), 0, 0, 'first ', 'editor');
		await Bun.sleep(30);
		applyChange(a.segments(), 6, 6, 'second ', 'editor');
		const want = `first second ${text}`;
		await until(() => joinTexts(b.segments()) === want);
		undo();
		expect(stored(id)).toBe(want);
		expect(await newDevice(arthur, 'n.md')).toBe(want);
	}, 60_000);
}

test('a spreadsheet or drawing: a change that is lost, and the next one builds on it: the other view shows both', async () => {
	const { arthur, id, a, b } = await bothOpen('sheet.md', 'A1=1\nA2=2\n');
	const views = [a, b].map((note) => {
		const view: LiveTextView & { shows: string } = { shows: 'A1=1\nA2=2\n', text: () => view.shows, incoming: (now) => ((view.shows = now), false), sent: () => {} };
		return { view, live: new LiveText(note, view) };
	});
	const [mine, theirs] = [views[0]!, views[1]!];
	const undo = edits(arthur, (frame, n) => (n === 0 ? [] : [frame]));
	for (const now of ['A1=10\nA2=2\n', 'A1=10\nA2=20\nA3=3\n', 'A1=100\nA2=20\nA3=3\n']) {
		mine.view.shows = now;
		mine.live.changed();
		await Bun.sleep(30);
	}
	await until(() => theirs.view.shows === 'A1=100\nA2=20\nA3=3\n');
	undo();
	expect(stored(id)).toBe('A1=100\nA2=20\nA3=3\n');
});

test('the first is never accepted (a paste too large), and words typed after it build on it: nobody else gets a piece they cannot use', async () => {
	const { arthur, basia, id, a, b } = await bothOpen('n.md', 'one\n');
	const sent: number[] = [];
	const undo = edits(arthur, (frame) => (sent.push(frame.length), [frame]));
	applyChange(a.segments(), 4, 4, 'y'.repeat(LIMITS.segmentHardCap), 'editor');
	await Bun.sleep(0);
	applyChange(a.segments(), 10, 13, 'a word replaced', 'editor');
	await until(() => arthur.events.some((e) => e.type === 'unsaved'), 10_000);
	await until(() => joinTexts(a.segments()) === 'one\n', 10_000);
	expect(arthur.fs.text('.oxidian/unsaved/n.md')).toContain('a word replaced');
	await Bun.sleep(500);
	undo();
	expect(sent.length).toBeLessThan(10);

	const state = core().notes.state(id, Y.encodeStateVector(new Y.Doc()));
	expect(waits(state.update)).toBe(false);
	expect(inside(basia).docs.get(id)!.store.pendingStructs).toBeNull();
	expect(stored(id)).toBe('one\n');
	applyChange(a.segments(), 0, 0, 'zero ', 'editor');
	await until(() => joinTexts(b.segments()) === 'zero one\n');
	expect(await newDevice(arthur, 'n.md')).toBe('zero one\n');
}, 60_000);

/** Whether a new document given `update` holds pieces it can't use. */
function waits(update: Uint8Array): boolean {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, update);
	return doc.store.pendingStructs !== null || doc.store.pendingDs !== null;
}

/** Three typings on top of what the server has of a note, each an update of its own. */
function typings(id: string): { mine: Y.Doc; made: Uint8Array[] } {
	const mine = new Y.Doc();
	Y.applyUpdate(mine, core().notes.state(id, Y.encodeStateVector(mine)).update);
	const made: Uint8Array[] = [];
	mine.on('update', (update: Uint8Array) => made.push(update));
	for (const word of ['a ', 'b ', 'c ']) textOf(mine).insert(textOf(mine).length, word);
	return { mine, made };
}

test('a catch-up from a device that holds such a piece itself: what can be used is taken and passed on, the rest is not kept, and it is not asked for again', async () => {
	const { arthur, basia, id, b } = await bothOpen('n.md', 'one\n');
	const { made } = typings(id);
	await arthur.engine.api.noteUpdate(id, toBase64(Y.mergeUpdates([made[0]!, made[2]!])));
	await until(() => joinTexts(b.segments()) === 'one\na ');
	expect(stored(id)).toBe('one\na ');
	// Neither what was passed on nor what is stored holds it.
	expect(inside(basia).docs.get(id)!.store.pendingStructs).toBeNull();
	const rows = core()['sql'].all<{ data: Uint8Array }>('SELECT data FROM note_parts WHERE file_id = ? ORDER BY upd', id);
	expect(waits(Y.mergeUpdates(rows.map((row) => new Uint8Array(row.data))))).toBe(false);
	// The piece that was missing, from whoever has it, comes with everything after it: the server's state vector says so.
	const { mine, made: again } = typings(id);
	expect(again.length).toBe(3);
	await arthur.engine.api.noteUpdate(id, toBase64(Y.encodeStateAsUpdate(mine, core().notes.stateVector(id))));
	await until(() => joinTexts(b.segments()) === 'one\na a b c ');
	expect(stored(id)).toBe('one\na a b c ');
});

test('a deletion of words the server never got counts as such a piece too', async () => {
	const { arthur, id, a, b } = await bothOpen('n.md', 'one\n');
	const undo = edits(arthur, (frame, n) => (n === 0 ? [] : [frame]));
	applyChange(a.segments(), 4, 4, 'words to go\n', 'editor');
	await Bun.sleep(30);
	applyChange(a.segments(), 4, 10, '', 'editor');
	await until(() => joinTexts(b.segments()) === 'one\nto go\n');
	undo();
	expect(stored(id)).toBe('one\nto go\n');
});

test('a piece stored by an older server is given to nobody, and the text is whole once the rest comes', async () => {
	const { arthur, id, b } = await bothOpen('n.md', 'one\n');
	const { mine, made } = typings(id);
	const next = core()['sql'].all<{ n: number }>('SELECT MAX(upd) + 1 AS n FROM note_parts WHERE file_id = ?', id)[0]!.n;
	core()['sql'].run('INSERT INTO note_parts (file_id, upd, part, data) VALUES (?, ?, 0, ?)', id, next, made[2]!);
	expect(stored(id)).toBe('one\n');
	const { update, sv } = core().notes.state(id, Y.encodeStateVector(new Y.Doc()));
	expect(waits(update)).toBe(false);
	await arthur.engine.api.noteUpdate(id, toBase64(Y.encodeStateAsUpdate(mine, sv)));
	await until(() => joinTexts(b.segments()) === 'one\na b c ');
	expect(stored(id)).toBe('one\na b c ');
});

test('one edit over two segments, one part of it building on what was lost: none of it is taken before the catch-up', async () => {
	const { arthur, id, a } = await bothOpen('n.md', 'lorem ipsum dolor sit amet\n'.repeat(30_000));
	const { keys } = core().segments.layout(id);
	expect(keys.length).toBeGreaterThan(1);
	const before = core().segments.text(id);
	const edge = a.segments()[0]!.length;
	// No catch-up: what the frames alone did is looked at.
	(arthur.engine as unknown as { notes: { scheduleFlush(): void } }).notes.scheduleFlush = () => {};
	const undo = edits(arthur, (frame, n) => (n === 0 ? [] : [frame]));
	applyChange(a.segments(), 0, 0, 'lost ', 'editor');
	await Bun.sleep(30);
	applyChange(a.segments(), 5, edge + 20, 'OVER BOTH', 'editor');
	await Bun.sleep(200);
	undo();
	expect(core().segments.text(id)).toBe(before);
	expect(stored(id)).toBe(before);
});

test('a change taken into memory that then could not be stored is not taken for stored: the catch-up brings it again', async () => {
	const { arthur, id, a, b } = await bothOpen('n.md', 'one\n');
	const vault = core() as unknown as { logNote(...args: unknown[]): boolean };
	const log = vault.logNote.bind(vault);
	let failures = 0;
	vault.logNote = (...args) => {
		if (!failures++) throw new Error('the disk is full');
		return log(...args);
	};
	applyChange(a.segments(), 0, 0, 'zero ', 'editor');
	await until(() => joinTexts(b.segments()) === 'zero one\n');
	expect(failures).toBeGreaterThan(1);
	expect(stored(id)).toBe('zero one\n');
	expect(await newDevice(arthur, 'n.md')).toBe('zero one\n');
});

/** A person's connection that can be made slow, with its messages in order, as one connection keeps them. */
class SlowLink {
	/** How long everything takes, each way; how long a piece of a file takes to go up. */
	ms = 0;
	uploadMs = 0;
	private readonly later = (task: () => void) => void (this.ms ? setTimeout(task, this.ms) : task());

	readonly options: JoinOptions = {
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
			await Bun.sleep(this.ms);
			if (init?.method === 'PUT' || String(input).includes('/chunks')) await Bun.sleep(this.uploadMs);
			const answer = await fetch(input, init);
			await Bun.sleep(this.ms);
			return answer;
		}) as typeof fetch,
		socket: (url) => {
			const real = new WebSocket(url);
			real.binaryType = 'arraybuffer';
			const like: SocketLike = {
				binaryType: 'arraybuffer',
				get readyState() {
					return real.readyState;
				},
				send: (data) => this.later(() => real.readyState === 1 && real.send(data as string)),
				close: (code, reason) => real.close(code, reason),
				onopen: null,
				onmessage: null,
				onclose: null,
				onerror: null
			};
			real.onopen = (event) => like.onopen?.(event);
			real.onmessage = ({ data }) => this.later(() => like.onmessage?.({ data }));
			real.onclose = ({ code, reason }) => like.onclose?.({ code, reason });
			return like;
		}
	};
}

for (const [how, ms, uploadMs] of [['the answer takes long', 400, 0], ['the device is busy sending a file', 20, 1500]] as const)
	test(`a paste too large, a word before the answer, and typing goes on, while ${how}: what was kept stays, and it is told once`, async () => {
		world = new World();
		const link = new SlowLink();
		const arthur = await world.setup('Arthur', link.options);
		await online(arthur);
		arthur.fs.put('n.md', 'one\n');
		const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
		await online(basia);
		await world.settle();
		const [a, b] = [(await arthur.engine.openNote('n.md'))!, (await basia.engine.openNote('n.md'))!];
		await until(() => a.answered === true && b.answered === true);

		link.ms = ms;
		link.uploadMs = uploadMs;
		if (uploadMs) {
			arthur.fs.put('photo.png', randomBytes(40_000, 3));
			void arthur.engine.syncNow();
			await Bun.sleep(150);
		}
		const end = () => joinTexts(a.segments()).length;
		applyChange(a.segments(), 4, 4, `PASTE ${'y'.repeat(LIMITS.segmentHardCap)}`, 'editor');
		await Bun.sleep(20);
		applyChange(a.segments(), end(), end(), 'BEFORE THE ANSWER\n', 'editor');
		await until(() => end() < 100, 20_000);
		let typed = '';
		for (let i = 0; i < 30; i++) {
			typed += `w${i} `;
			applyChange(a.segments(), end(), end(), `w${i} `, 'editor');
			await Bun.sleep(100);
		}
		await Bun.sleep(ms * 6 + uploadMs);
		link.ms = link.uploadMs = 0;
		await world.settle();
		await until(() => joinTexts(b.segments()) === joinTexts(a.segments()));

		expect(joinTexts(a.segments())).toBe(`one\n${typed}`);
		const kept = [...arthur.fs.files.keys()].filter((path) => path.startsWith('.oxidian/unsaved/')).map((path) => arthur.fs.text(path)!);
		expect(kept.map((text) => [text.includes('PASTE'), text.includes('BEFORE THE ANSWER')])).toEqual([[true, true]]);
		expect(arthur.events.filter((e) => e.type === 'unsaved' || e.type === 'refused').map((e) => e.type)).toEqual(['unsaved', 'refused']);
	}, 60_000);

test('pastes too large in two notes at once, on a slow connection, a word typed after each: both are kept whole', async () => {
	world = new World();
	const link = new SlowLink();
	const arthur = await world.setup('Arthur', link.options);
	await online(arthur);
	const names = ['n.md', 'm.md'];
	for (const name of names) arthur.fs.put(name, 'one\n');
	await world.settle();
	const notes = await Promise.all(names.map(async (name) => (await arthur.engine.openNote(name))!));
	await until(() => notes.every((note) => note.answered === true));
	link.ms = 400;
	for (const note of notes) applyChange(note.segments(), 4, 4, `PASTE ${'y'.repeat(LIMITS.segmentHardCap)}`, 'editor');
	await Bun.sleep(20);
	for (const note of notes) applyChange(note.segments(), 0, 0, 'AFTER IT ', 'editor');
	await until(() => notes.every((note) => joinTexts(note.segments()) === 'one\n'), 20_000);
	await Bun.sleep(link.ms * 6);
	link.ms = 0;
	await world.settle();
	const kept = names.map((name) => arthur.fs.text(`.oxidian/unsaved/${name}`)!);
	expect(kept.map((text) => [text.includes('PASTE'), text.includes('AFTER IT')])).toEqual([[true, true], [true, true]]);
	expect(arthur.events.filter((e) => e.type === 'refused').length).toBe(2);
}, 60_000);

test('after a paste that was too large and the note put back, a change without the one before it is asked for again as ever', async () => {
	const { arthur, id, a, b } = await bothOpen('n.md', 'one\n');
	applyChange(a.segments(), 4, 4, 'y'.repeat(LIMITS.segmentHardCap), 'editor');
	await until(() => joinTexts(a.segments()) === 'one\n' && inside(arthur).isLive(id), 10_000);
	const undo = edits(arthur, (frame, n) => (n === 0 ? [] : [frame]));
	applyChange(a.segments(), 0, 0, 'first ', 'editor');
	await Bun.sleep(30);
	applyChange(a.segments(), 6, 6, 'second ', 'editor');
	await until(() => joinTexts(b.segments()) === 'first second one\n');
	undo();
});
