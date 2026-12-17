import { afterAll, beforeAll, expect, test } from 'bun:test';
import { joinTexts, setSegmentsText, textOf, Y } from '@oxidian/notes';
import { FRAME, fromBase64, SyncError, toBase64 } from '@oxidian/protocol';
import { offline, online, until, World, type TestDevice } from './harness';

/*
	──────────────────────────────
	  Unsent edits over a new layout
	──────────────────────────────
	A note's segments are replaced when one grows past twice the target (the editing device proposes a split), when
	one shrinks next to a neighbour (a join), or when the server rebuilds them from text (its own split near the cap,
	a restore too large for one segment). The new segments are fresh documents, so a device's edits the server never
	got (typed into a socket the layout change refused, or read in from disk while the network was down) must be
	moved onto them as text. These tests hold such edits back on purpose, let the other device change the layout, and
	then let them go.

	→ KEY: the phone's own network is held by the test (`held`), never the server's: what the phone has and the
	  server lacks is exactly what the test says.
*/

let world: World;
let laptop: TestDevice;
let phone: TestDevice;
/** While true, the phone's catch-up of a note's edits (`POST notes/<key>`) fails as if offline. */
const held = { notes: false };
/** Every failure the phone's sync reported on the console while a test ran. */
let reported: unknown[][] = [];
const originalError = console.error;

/** About 88 characters a line: 3500 lines make a note of about 300 KB, one segment; a paste of 2600 more splits it. */
const line = (i: number) => `${String(i).padStart(6, '0')} ${'lorem ipsum dolor sit amet '.repeat(3)}\n`;
const lines = (from: number, n: number) => Array.from({ length: n }, (_, i) => line(from + i)).join('');
const BODY = lines(0, 3500);
const PASTE = lines(900_000, 2600);

const core = () => world.server.core(world.vault);
const idOf = async (path: string) => (await laptop.engine.api.snapshot()).files.find((f) => f.path === path)!.fileId;
const notesOf = (d: TestDevice) =>
	(d.engine as unknown as { notes: { isLive(id: string): boolean; text(id: string): Promise<string>; conn: { send(data: unknown): boolean }; api: Record<string, unknown> } }).notes;
const conflicts = (d: TestDevice) => d.events.filter((e) => e.type === 'conflict' || e.type === 'unsaved');
/** The vault's files under a folder, by path. */
const filesIn = (d: TestDevice, folder: string) => [...d.fs.files.keys()].filter((p) => p.startsWith(folder)).sort();

/** The phone's network: a note's catch-up upload fails while `held.notes` is set. */
const phoneFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
	const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
	const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
	if (held.notes && method === 'POST' && /\/notes\/[A-Za-z0-9_~-]+$/.test(new URL(url).pathname)) return Promise.reject(new TypeError('held by the test'));
	return fetch(input, init);
}) as typeof fetch;

/**
 * Holds a device's edit frames on the socket: `send` says they went, but they wait here until `release` sends them
 * (the server then refuses any for a segment the layout replaced meanwhile), or `drop` forgets them.
 */
function holdFrames(d: TestDevice) {
	const conn = notesOf(d).conn;
	const send = conn.send.bind(conn);
	const frames: unknown[] = [];
	conn.send = (data: unknown) => {
		if (data instanceof Uint8Array && data[0] !== FRAME.awareness) {
			frames.push(data);
			return true;
		}
		return send(data);
	};
	return {
		count: () => frames.length,
		release: () => {
			conn.send = send;
			for (const f of frames) send(f);
		}
	};
}

/**
 * The phone makes `edit` to a closed note's file and reads it in while its uploads fail, then goes offline: its
 * documents hold the edit (and its agreed text is the edited file), the server doesn't.
 */
async function phoneEditsUnsent(path: string, id: string, edit: (text: string) => string, marker: string): Promise<void> {
	held.notes = true;
	phone.fs.put(path, edit(phone.fs.text(path)!));
	await world.settle(2);
	// The premise: the phone has the edit, the server never got it.
	expect(await notesOf(phone).text(id)).toContain(marker);
	expect(core().segments.text(id)).not.toContain(marker);
	await offline(phone);
}

/** The laptop pastes at the end of the note's file, which grows it past twice the target: it splits the note. */
async function laptopSplits(path: string, id: string): Promise<void> {
	const before = core().segments.layout(id).layout;
	laptop.fs.put(path, laptop.fs.text(path)! + PASTE);
	await world.settle(1);
	await until(() => core().segments.layout(id).layout > before, 15_000);
}

/** Waits up to `ms` for `check`; returns whether it came true (where `until` would throw). */
async function within(check: () => boolean, ms: number): Promise<boolean> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (check()) return true;
		await Bun.sleep(10);
	}
	return false;
}

/** The phone comes back with its network working. */
async function phoneReturns(): Promise<void> {
	held.notes = false;
	await online(phone);
	await world.settle();
}

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { fetch: phoneFetch });
	await online(phone);
	await until(() => laptop.engine.connected && phone.engine.connected);
	console.error = (...args: unknown[]) => {
		reported.push(args);
		originalError(...args);
	};
}, 30_000);

afterAll(async () => {
	console.error = originalError;
	await world.stop();
}, 30_000);

/** A note of its own for each test, on both devices, in one segment. */
async function freshNote(path: string, body = BODY): Promise<string> {
	held.notes = false;
	reported = [];
	phone.events.length = 0;
	if (!phone.online) await online(phone);
	laptop.fs.put(path, body);
	await world.settle();
	expect(phone.fs.text(path)).toBe(body);
	const id = await idOf(path);
	expect(core().segments.layout(id).layout).toBe(0);
	return id;
}

test('an edit read in from disk but not yet sent survives another device splitting the note: on every device, with no conflict copy', async () => {
	const path = 'Rebase/Disk.md';
	const id = await freshNote(path);
	const edited = 'PHONE EDITED THIS LINE\n';
	await phoneEditsUnsent(path, id, (t) => t.replace(line(10), edited), 'PHONE EDITED');
	await laptopSplits(path, id);
	await phoneReturns();

	const server = core().segments.text(id);
	expect(server).toContain(edited);
	expect(server).not.toContain(line(10));
	expect(server).toContain(PASTE);
	expect(core().segments.layout(id).keys.length).toBeGreaterThan(1);
	expect(phone.fs.text(path)).toBe(server);
	expect(laptop.fs.text(path)).toBe(server);
	expect(conflicts(phone)).toEqual([]);
	expect(filesIn(phone, 'Rebase/')).toEqual([path]);
	expect(reported).toEqual([]);
}, 30_000);

test('an open note: typing the server never got, next to typing it did get, moves onto the new segments with no conflict copy', async () => {
	const path = 'Rebase/Open.md';
	const id = await freshNote(path);
	const b = (await phone.engine.openNote(path))!;
	await until(() => notesOf(phone).isLive(id));
	const at = (text: string, i: number) => text.indexOf(line(i));
	// Sent and taken: line 10.
	let text = joinTexts(b.segments());
	setSegmentsText(b.segments(), text.slice(0, at(text, 10)) + 'PHONE SENT\n' + text.slice(at(text, 11)), 'editor');
	await until(() => core().segments.text(id).includes('PHONE SENT'));
	await world.settle(1);
	expect(laptop.fs.text(path)).toContain('PHONE SENT');
	// Never sent: line 11, right below it. Its socket frame waits here, and an upload over HTTP fails.
	const frames = holdFrames(phone);
	held.notes = true;
	try {
		text = joinTexts(b.segments());
		setSegmentsText(b.segments(), text.slice(0, at(text, 11)) + 'PHONE HELD\n' + text.slice(at(text, 12)), 'editor');
		await until(() => frames.count() > 0);
		// The phone's own layout check (a second after its edit) finds nothing to split before the paste arrives.
		await Bun.sleep(1300);
		await laptopSplits(path, id);
		await until(() => b.segments().length > 1, 10_000);
		// The premise: the new segments were made without the held line.
		expect(core().segments.text(id)).not.toContain('PHONE HELD');
	} finally {
		held.notes = false;
		frames.release();
	}
	b.close();
	await world.settle();

	const server = core().segments.text(id);
	expect(server).toContain('PHONE SENT\nPHONE HELD\n');
	expect(server).toContain(PASTE);
	expect(phone.fs.text(path)).toBe(server);
	expect(laptop.fs.text(path)).toBe(server);
	expect(conflicts(phone)).toEqual([]);
	expect(filesIn(phone, 'Rebase/Open')).toEqual([path]);
	expect(reported).toEqual([]);
}, 30_000);

test('an unsent edit of a line another device changed after the split is a real clash: kept as a conflict copy, never dropped', async () => {
	const path = 'Rebase/Clash.md';
	const id = await freshNote(path);
	await phoneEditsUnsent(path, id, (t) => t.replace(line(20), 'PHONE VERSION OF 20\n'), 'PHONE VERSION');
	await laptopSplits(path, id);
	laptop.fs.put(path, laptop.fs.text(path)!.replace(line(20), 'LAPTOP VERSION OF 20\n'));
	await world.settle(1);
	await until(() => core().segments.text(id).includes('LAPTOP VERSION'));
	await phoneReturns();

	const server = core().segments.text(id);
	expect(server).toContain('LAPTOP VERSION OF 20\n');
	expect(server).not.toContain('PHONE VERSION');
	expect(phone.fs.text(path)).toBe(server);
	const clash = conflicts(phone);
	expect(clash.map((e) => e.type)).toEqual(['conflict']);
	const copy = (clash[0].value as { copy: string }).copy;
	expect(phone.fs.text(copy)).toContain('PHONE VERSION OF 20\n');
	expect(phone.fs.text(copy)).toContain(PASTE);
}, 30_000);

test('an unsent edit right next to a line another device changed after the split: both kept, no conflict copy', async () => {
	const path = 'Rebase/Neighbours.md';
	const id = await freshNote(path);
	await phoneEditsUnsent(path, id, (t) => t.replace(line(40), 'PHONE CHANGED 40\n'), 'PHONE CHANGED');
	await laptopSplits(path, id);
	laptop.fs.put(path, laptop.fs.text(path)!.replace(line(41), 'LAPTOP CHANGED 41\n'));
	await world.settle(1);
	await until(() => core().segments.text(id).includes('LAPTOP CHANGED'));
	await phoneReturns();

	const server = core().segments.text(id);
	expect(server).toContain('PHONE CHANGED 40\nLAPTOP CHANGED 41\n');
	expect(phone.fs.text(path)).toBe(server);
	expect(laptop.fs.text(path)).toBe(server);
	expect(conflicts(phone)).toEqual([]);
	expect(filesIn(phone, 'Rebase/Neighbours')).toEqual([path]);
}, 30_000);

test('a record line two devices change at once stays two whole lines: the moved edit is written a line at a time, never letters into another line', async () => {
	const path = 'Rebase/Records.md';
	const record = (i: number) => `{"id":"r${String(i).padStart(6, '0')}","v":"${'lorem ipsum dolor sit amet '.repeat(3)}"}\n`;
	const records = (from: number, n: number) => Array.from({ length: n }, (_, i) => record(from + i)).join('');
	const target = '{"id":"target","x":40}\n';
	const body = records(0, 1000) + target + records(1000, 2400);
	const id = await freshNote(path, body);
	await phoneEditsUnsent(path, id, (t) => t.replace(target, '{"id":"target","x":25}\n'), '"x":25');
	await laptopSplits(path, id);
	// The laptop changes the same record at the same moment, as a spreadsheet's view does (the whole line), against
	// the segment as it is now: made here, it reaches the server only once the phone's moved edit is there.
	// (Held frames can't promise that: a dropped socket sends a live note's edits over HTTP.)
	const key = core().segments.layout(id).keys.find((k) => core().notes.text(k).includes(target))!;
	const segment = new Y.Doc();
	Y.applyUpdate(segment, fromBase64((await laptop.engine.api.noteState(key, toBase64(Y.encodeStateVector(new Y.Doc())))).update));
	const before = Y.encodeStateVector(segment);
	setSegmentsText([textOf(segment)], textOf(segment).toString().replace(target, '{"id":"target","x":41}\n'), 'laptop', true);
	const laptopEdit = Y.encodeStateAsUpdate(segment, before);
	await phoneReturns();
	// (Bounded, not asserted: the line's absence is reported by the assertions below, by content.)
	await within(() => core().segments.text(id).includes('"x":25'), 5000);
	await laptop.engine.api.noteUpdate(key, toBase64(laptopEdit));
	await world.settle();

	const server = core().segments.text(id);
	const allowed = new Set([...(body + PASTE).split('\n'), '{"id":"target","x":25}', '{"id":"target","x":41}']);
	expect(server.split('\n').filter((l) => !allowed.has(l))).toEqual([]);
	expect(server.split('\n').filter((l) => l.includes('target')).sort()).toEqual(['{"id":"target","x":25}', '{"id":"target","x":41}']);
	expect(phone.fs.text(path)).toBe(server);
	expect(laptop.fs.text(path)).toBe(server);
}, 30_000);

test('a server that keeps no copy of the replaced segments (older, or the copy was collected): unsent edits go to a conflict copy, never lost', async () => {
	const path = 'Rebase/NoCopy.md';
	const id = await freshNote(path);
	await phoneEditsUnsent(path, id, (t) => t.replace(line(30), 'PHONE NO COPY\n'), 'PHONE NO COPY');
	await laptopSplits(path, id);
	const api = notesOf(phone).api;
	const original = api.noteRetired;
	api.noteRetired = () => Promise.reject(new SyncError('not-found', 404));
	try {
		await phoneReturns();
	} finally {
		api.noteRetired = original;
	}
	const clash = conflicts(phone);
	expect(clash.map((e) => e.type)).toEqual(['conflict']);
	expect(phone.fs.text((clash[0].value as { copy: string }).copy)).toContain('PHONE NO COPY\n');
	expect(phone.fs.text(path)).toBe(core().segments.text(id));
}, 30_000);

// Last: it moves the server's clock a month on.
test('a replaced segment stays readable, never writable, for 30 days; then the daily clean-up deletes it', async () => {
	const DAY = 86_400_000;
	const EMPTY_SV = toBase64(Y.encodeStateVector(new Y.Doc()));
	const path = 'Rebase/Kept.md';
	const id = await freshNote(path);
	await laptopSplits(path, id);
	const api = laptop.engine.api;
	const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);
	const kept = async () => {
		const doc = new Y.Doc();
		Y.applyUpdate(doc, fromBase64((await api.noteRetired(id, EMPTY_SV)).update));
		return textOf(doc).toString();
	};
	// The one segment the note had (keyed by its id) is the server's text when it was replaced.
	expect(await kept()).toBe(BODY + PASTE);
	// It takes no edit, and a plain read still says the layout moved on (devices before 0.1.35 rely on that).
	expect(await code(api.noteState(id, EMPTY_SV))).toBe('old-epoch');
	expect(await code(api.noteUpdate(id, toBase64(Y.encodeStateAsUpdate(new Y.Doc()))))).toBe('old-epoch');
	// A segment still in the layout was never replaced.
	expect(await code(api.noteRetired(core().segments.layout(id).keys[0], EMPTY_SV))).toBe('not-found');
	world.server.advance(29 * DAY);
	expect(await kept()).toBe(BODY + PASTE);
	world.server.advance(2 * DAY);
	expect(await code(api.noteRetired(id, EMPTY_SV))).toBe('not-found');
	expect(core()['sql'].all('SELECT 1 FROM note_parts WHERE file_id = ?', id)).toEqual([]);
}, 30_000);
