import { afterAll, beforeAll, expect, test } from 'bun:test';
import { applyChange, joinTexts, setSegmentsText, textOf, Y } from '@oxidian/notes';
import { FRAME, fromBase64, toBase64 } from '@oxidian/protocol';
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
/**
 * `notes`: while true, the phone's catch-up of a note's edits (`POST notes/<key>`) fails as if offline.
 * `olderServer`: while true, the phone's server answers a request for a replaced segment's copy as a server without
 * that route does: a 404 with no body.
 */
const held = { notes: false, olderServer: false };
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
	const pathname = new URL(url).pathname;
	if (held.notes && method === 'POST' && /\/notes\/[A-Za-z0-9_~-]+$/.test(pathname)) return Promise.reject(new TypeError('held by the test'));
	if (held.olderServer && /\/notes\/[A-Za-z0-9_~-]+\/retired$/.test(pathname)) return Promise.resolve(new Response('Not Found', { status: 404 }));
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

test('an unsent edit that only deletes a line survives the split too: no new text, so the deletion alone marks it ours', async () => {
	const path = 'Rebase/DeleteOnly.md';
	const id = await freshNote(path);
	held.notes = true;
	phone.fs.put(path, phone.fs.text(path)!.replace(line(50), ''));
	await world.settle(2);
	// The premise: the phone's document lost the line (a deletion only, no new item), the server still has it.
	expect(await notesOf(phone).text(id)).not.toContain(line(50));
	expect(core().segments.text(id)).toContain(line(50));
	await offline(phone);
	await laptopSplits(path, id);
	await phoneReturns();

	const server = core().segments.text(id);
	expect(server).not.toContain(line(50));
	expect(server).toContain(line(49) + line(51));
	expect(server).toContain(PASTE);
	expect(phone.fs.text(path)).toBe(server);
	expect(laptop.fs.text(path)).toBe(server);
	expect(conflicts(phone)).toEqual([]);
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

/**
 * The phone's unsent edit and the laptop's edit, made at the same moment to one line, after the laptop split the
 * note. The laptop's is made against the new segment as it is and reaches the server only once the phone's moved
 * edit is there (held frames can't promise that order: a dropped socket sends a live note's edits over HTTP).
 * @param mine - the line and the phone's version of it
 * @param theirs - the same line and the laptop's version of it
 * @param wholeLine - whether the laptop writes its change whole, as a spreadsheet's or drawing's view does, or by letters
 * @returns the note's text on the server once every device settled, which each device's disk must hold too
 */
async function sameLineAtOnce(path: string, body: string, mine: [string, string], theirs: [string, string], wholeLine: boolean): Promise<string> {
	const id = await freshNote(path, body);
	await phoneEditsUnsent(path, id, (t) => t.replace(mine[0], mine[1]), mine[1].trim());
	await laptopSplits(path, id);
	const key = core().segments.layout(id).keys.find((k) => core().notes.text(k).includes(theirs[0]))!;
	const segment = new Y.Doc();
	Y.applyUpdate(segment, fromBase64((await laptop.engine.api.noteState(key, toBase64(Y.encodeStateVector(new Y.Doc())))).update));
	const before = Y.encodeStateVector(segment);
	setSegmentsText([textOf(segment)], textOf(segment).toString().replace(theirs[0], theirs[1]), 'laptop', wholeLine);
	const laptopEdit = Y.encodeStateAsUpdate(segment, before);
	await phoneReturns();
	// (Bounded, not asserted: a missing line is reported by each test's assertions, by content.)
	await within(() => core().segments.text(id).includes(mine[1].trim()), 5000);
	await laptop.engine.api.noteUpdate(key, toBase64(laptopEdit));
	await world.settle();
	const server = core().segments.text(id);
	expect(phone.fs.text(path)).toBe(server);
	expect(laptop.fs.text(path)).toBe(server);
	expect(conflicts(phone)).toEqual([]);
	return server;
}

/** A record block's note: frontmatter flag, the block of `records` around `target`, and its generated section. */
function recordNote(language: 'oxidian-sheet' | 'oxidian-drawing', record: (i: number) => string, target: string, generated: string): string {
	const records = (from: number, n: number) => Array.from({ length: n }, (_, i) => record(from + i)).join('');
	return `---\n${language}: true\n---\n\`\`\`${language}\n{"version":1}\n${records(0, 1000)}${target}${records(1000, 2400)}\`\`\`\n${generated}\n`;
}

test('a spreadsheet cell two devices change at once stays two whole lines: the moved edit is written a whole line, never letters into another', async () => {
	const path = 'Rebase/Sheet.md';
	const target = '{"sheet":"s1","cell":"Z9","value":"40"}\n';
	const body = recordNote('oxidian-sheet', (i) => `{"sheet":"s1","cell":"A${i}","value":"${'lorem ipsum dolor sit amet '.repeat(3)}"}\n`, target, '<!-- oxidian-sheet-values -->\n| 40 |\n<!-- /oxidian-sheet-values -->');
	const ours = '{"sheet":"s1","cell":"Z9","value":"25"}\n';
	const theirs = '{"sheet":"s1","cell":"Z9","value":"41"}\n';
	const server = await sameLineAtOnce(path, body, [target, ours], [target, theirs], true);

	const allowed = new Set([...(body + PASTE).split('\n'), ours.trim(), theirs.trim()]);
	expect(server.split('\n').filter((l) => !allowed.has(l))).toEqual([]);
	expect(server.split('\n').filter((l) => l.includes('"Z9"')).sort()).toEqual([ours.trim(), theirs.trim()]);
}, 30_000);

test('a drawing shape two devices change at once stays two whole lines, as a sheet cell does', async () => {
	const path = 'Rebase/Drawing.md';
	const target = '{"id":"target","type":"rect","x":40,"y":10}\n';
	const body = recordNote('oxidian-drawing', (i) => `{"id":"e${String(i).padStart(6, '0')}","type":"text","text":"${'lorem ipsum dolor sit amet '.repeat(3)}"}\n`, target, '<!-- oxidian-drawing-text -->\nlabels\n<!-- /oxidian-drawing-text -->');
	const ours = '{"id":"target","type":"rect","x":25,"y":10}\n';
	const theirs = '{"id":"target","type":"rect","x":41,"y":10}\n';
	const server = await sameLineAtOnce(path, body, [target, ours], [target, theirs], true);

	const allowed = new Set([...(body + PASTE).split('\n'), ours.trim(), theirs.trim()]);
	expect(server.split('\n').filter((l) => !allowed.has(l))).toEqual([]);
	expect(server.split('\n').filter((l) => l.includes('"target"')).sort()).toEqual([ours.trim(), theirs.trim()]);
}, 30_000);

test('a comment message two devices change at once stays two whole lines of JSON, as a sheet cell does', async () => {
	const path = 'Rebase/Comments.md';
	const message = '{"id":"m1","type":"message","thread":"t1","by":"a","name":"A","at":"1","text":"first words"}\n';
	const body = `${BODY}\n<!-- oxidian-comments\n{"id":"t1","type":"thread","by":"a","name":"A","at":"1"}\n${message}-->\n`;
	const ours = message.replace('first words', 'phone words');
	const theirs = message.replace('first words', 'laptop words');
	const server = await sameLineAtOnce(path, body, [message, ours], [message, theirs], true);

	const allowed = new Set([...(body + PASTE).split('\n'), ours.trim(), theirs.trim()]);
	expect(server.split('\n').filter((l) => !allowed.has(l))).toEqual([]);
	expect(server.split('\n').filter((l) => l.includes('"m1"')).sort()).toEqual([theirs.trim(), ours.trim()]);
}, 30_000);

test('a line of prose two devices change at once, in different words: both edits in the one line, letter by letter', async () => {
	const path = 'Rebase/Prose.md';
	const target = 'The meeting is on Monday in the small room with everyone.\n';
	const body = BODY.replace(line(10), target);
	const ours = 'The meeting is on Tuesday in the small room with everyone.\n';
	const theirs = 'The meeting is on Monday in the large hall with everyone.\n';
	const server = await sameLineAtOnce(path, body, [target, ours], [target, theirs], false);

	const merged = 'The meeting is on Tuesday in the large hall with everyone.';
	const allowed = new Set([...(body + PASTE).split('\n'), merged]);
	expect(server.split('\n').filter((l) => !allowed.has(l))).toEqual([]);
	expect(server).toContain(`${merged}\n`);
}, 30_000);

test('a server that keeps no copies of replaced segments (it answers 404: no such route): unsent edits go to a conflict copy, never lost', async () => {
	const path = 'Rebase/NoCopy.md';
	const id = await freshNote(path);
	await phoneEditsUnsent(path, id, (t) => t.replace(line(30), 'PHONE NO COPY\n'), 'PHONE NO COPY');
	await laptopSplits(path, id);
	held.olderServer = true;
	try {
		await phoneReturns();
	} finally {
		held.olderServer = false;
	}
	const clash = conflicts(phone);
	expect(clash.map((e) => e.type)).toEqual(['conflict']);
	expect(phone.fs.text((clash[0].value as { copy: string }).copy)).toContain('PHONE NO COPY\n');
	expect(phone.fs.text(path)).toBe(core().segments.text(id));
}, 30_000);

/**
 * The laptop splits a note it has open and types while its proposal's answer is on the way. The server announces
 * the new layout on the socket too, before the answer: the announcement's take and the answer's swap race, and the
 * typing must land exactly once either way. `retiredMs` delays each read of a replaced segment's copy: long, the
 * answer's swap comes first; none, the announcement's take finishes first.
 */
async function ownSplitWhileTyping(path: string, retiredMs: number, afterSwap?: (a: LiveNoteOf) => void): Promise<string> {
	const id = await freshNote(path);
	laptop.events.length = 0;
	const a = (await laptop.engine.openNote(path))!;
	await until(() => notesOf(laptop).isLive(id));
	const notes = notesOf(laptop) as unknown as { adopting: Map<string, unknown>; api: Record<string, (...args: unknown[]) => Promise<unknown>> };
	const { proposeLayout, noteRetired } = notes.api;
	let answered = false;
	notes.api.proposeLayout = async (...args) => {
		const answer = await proposeLayout(...args);
		applyChange(a.segments(), 0, 0, 'TYPED ONE\n', 'editor');
		await Bun.sleep(3000);
		answered = true;
		return answer;
	};
	notes.api.noteRetired = async (...args) => {
		await Bun.sleep(retiredMs);
		return noteRetired(...args);
	};
	try {
		const end = joinTexts(a.segments()).length;
		applyChange(a.segments(), end, end, PASTE, 'editor');
		await until(() => core().segments.layout(id).layout > 0, 15_000);
		if (afterSwap) {
			// The new segments are this device's, with the typing moved onto them: edit on, as a person would.
			await until(() => a.segments().length > 1 && joinTexts(a.segments()).includes('TYPED ONE\n'), 20_000);
			afterSwap(a);
		}
		// Both the answer and every take it raced are done.
		await until(() => answered && !notes.adopting.size, 20_000);
		await Bun.sleep(500);
		await until(() => !notes.adopting.size, 20_000);
	} finally {
		notes.api.proposeLayout = proposeLayout;
		notes.api.noteRetired = noteRetired;
	}
	a.close();
	await world.settle();
	const server = core().segments.text(id);
	expect(laptop.fs.text(path)).toBe(server);
	expect(phone.fs.text(path)).toBe(server);
	expect(conflicts(laptop)).toEqual([]);
	expect(reported).toEqual([]);
	return server;
}

/** An open note, as `openNote` gives it. */
type LiveNoteOf = NonNullable<Awaited<ReturnType<TestDevice['engine']['openNote']>>>;

test("the device's own split while it types, then edits that line again: one whole line, never the typing moved a second time", async () => {
	// (A single insertion moved twice merges with itself as the same change. Changed again after the swap, a second,
	// stale move of the first version shows: as another line, or as half of one.)
	const server = await ownSplitWhileTyping('Rebase/OwnSplitEdited.md', 3500, (a) => {
		const at = joinTexts(a.segments()).indexOf('TYPED ONE\n') + 'TYPED ONE'.length;
		applyChange(a.segments(), at, at, ' AND TWO', 'editor');
	});
	expect(server.split('TYPED ONE AND TWO').length - 1).toBe(1);
	expect(server.split('\n').filter((l) => l.includes('TYPED'))).toEqual(['TYPED ONE AND TWO']);
	expect(server.startsWith('TYPED ONE AND TWO\n')).toBe(true);
}, 60_000);

test("the device's own split while it types: the typing lands once when the answer's swap comes first", async () => {
	const server = await ownSplitWhileTyping('Rebase/OwnSplitSlow.md', 3500);
	expect(server.split('TYPED ONE').length - 1).toBe(1);
	expect(server.startsWith('TYPED ONE\n')).toBe(true);
}, 60_000);

test("the device's own split while it types: the typing lands once when the socket's announcement is taken first", async () => {
	const server = await ownSplitWhileTyping('Rebase/OwnSplitFast.md', 0);
	expect(server.split('TYPED ONE').length - 1).toBe(1);
	expect(server.startsWith('TYPED ONE\n')).toBe(true);
}, 60_000);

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
	// It takes no edit, and a plain read still says the layout moved on (older devices rely on that).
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
