import { afterAll, beforeAll, expect, test } from 'bun:test';
import { applyChange, joinTexts } from '@oxidian/notes';
import { FRAME, fromBase64, LIMITS } from '@oxidian/protocol';
import { online, until, World, type TestDevice } from './harness';

/**
 * Large notes are split into segments of about 256 KB: the server only loads what's edited, facts are read
 * across boundaries exactly as if the note were whole, and the note stays live and editable by others.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
const line = (i: number) => `${String(i).padStart(6, '0')} ${'lorem ipsum dolor sit amet '.repeat(3)}\n`;
const lines = (from: number, n: number) => Array.from({ length: n }, (_, i) => line(from + i)).join('');
const core = () => world.server.core(world.vault);
const idOf = async (path: string) => (await laptop.engine.api.snapshot()).files.find((f) => f.path === path)!.fileId;
const factsOf = (id: string) => JSON.parse(core()['sql'].all<{ facts: string }>('SELECT facts FROM files WHERE file_id = ?', id)[0].facts);
const EMPTY_SV = 'AA==';
const isLive = (d: TestDevice, id: string) => (d.engine as unknown as { notes: { isLive(id: string): boolean } }).notes.isLive(id);

// About 1.4 MB: frontmatter, a code block that crosses a segment boundary with a tag inside it, and a real tag after.
const BIG =
	'---\ntitle: Big\n---\n' + lines(0, 3000) + '```\ncode starts here\n' + lines(3000, 2500) + '#notatag\n' + lines(5500, 200) + '```\n#secret\n' + lines(5700, 9000);

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(phone);
	laptop.fs.put('Big.md', BIG);
	await world.settle();
});
afterAll(() => world.stop());

test('a large note goes up in segments, reaches the other device exactly, and its facts are read across boundaries', async () => {
	const id = await idOf('Big.md');
	const layout = core().segments.layout(id);
	expect(layout.keys.length).toBeGreaterThanOrEqual(3);
	expect(phone.fs.text('Big.md')).toBe(BIG);
	const facts = factsOf(id);
	expect(facts.properties).toEqual({ title: 'Big' });
	expect(facts.tags).toContain('secret');
	// Inside the code block that started in an earlier segment: not a tag.
	expect(facts.tags).not.toContain('notatag');
	// No segment is near the cap; none holds the whole note.
	for (const k of layout.keys) expect(core().notes.text(k).length).toBeLessThanOrEqual(LIMITS.segmentSplitAt);
});

test('two devices typing in different segments of the open note, live, both kept', async () => {
	const id = await idOf('Big.md');
	const a = (await laptop.engine.openNote('Big.md'))!;
	const b = (await phone.engine.openNote('Big.md'))!;
	await until(() => isLive(laptop, id) && isLive(phone, id));
	expect(a.segments().length).toBeGreaterThanOrEqual(3);
	const total = joinTexts(a.segments()).length;
	applyChange(a.segments(), 20, 20, 'LAPTOP WAS HERE\n', 'editor');
	applyChange(b.segments(), total - 10, total - 10, '\nPHONE WAS HERE', 'editor');
	await until(() => joinTexts(a.segments()).includes('PHONE WAS HERE') && joinTexts(b.segments()).includes('LAPTOP WAS HERE'));
	expect(joinTexts(a.segments())).toBe(joinTexts(b.segments()));
	a.close();
	b.close();
	await world.settle();
	expect(laptop.fs.text('Big.md')).toBe(phone.fs.text('Big.md'));
	expect(laptop.fs.text('Big.md')).toContain('LAPTOP WAS HERE');
	expect(laptop.fs.text('Big.md')).toContain('PHONE WAS HERE');
});

test('a deletion across a segment boundary takes from both, on every device', async () => {
	const id = await idOf('Big.md');
	const a = (await laptop.engine.openNote('Big.md'))!;
	await until(() => isLive(laptop, id));
	const segs = a.segments();
	const boundary = segs[0].length + segs[1].length;
	const before = joinTexts(segs);
	applyChange(segs, boundary - 30, boundary + 30, '<JOINED>', 'editor');
	const expected = before.slice(0, boundary - 30) + '<JOINED>' + before.slice(boundary + 30);
	a.close();
	await world.settle();
	expect(laptop.fs.text('Big.md')).toBe(expected);
	expect(phone.fs.text('Big.md')).toBe(expected);
});

test('an edit that changes where a code block ends re-reads the following segments', async () => {
	const id = await idOf('Big.md');
	expect(factsOf(id).tags).toContain('secret');
	// A fence typed near the start turns everything after it into code, the #secret many segments later too.
	const text = laptop.fs.text('Big.md')!;
	laptop.fs.put('Big.md', text.replace('title: Big\n---\n', 'title: Big\n---\n```\n'));
	await world.settle();
	expect(factsOf(id).tags).not.toContain('secret');
	laptop.fs.put('Big.md', laptop.fs.text('Big.md')!.replace('title: Big\n---\n```\n', 'title: Big\n---\n'));
	await world.settle();
	expect(factsOf(id).tags).toContain('secret');
	expect(phone.fs.text('Big.md')).toBe(laptop.fs.text('Big.md'));
});

test('a segment that grows past twice the target is split by the device, and the other device follows', async () => {
	const id = await idOf('Big.md');
	const before = core().segments.layout(id);
	const a = (await laptop.engine.openNote('Big.md'))!;
	const b = (await phone.engine.openNote('Big.md'))!;
	await until(() => isLive(laptop, id) && isLive(phone, id));
	// A big paste into the second segment.
	const paste = lines(900_000, 4000);
	const at = a.segments()[0].length + 10;
	applyChange(a.segments(), at, at, paste, 'editor');
	await until(() => core().segments.layout(id).layout > before.layout, 10_000);
	const after = core().segments.layout(id);
	expect(after.keys.length).toBeGreaterThan(before.keys.length);
	for (const k of after.keys) expect(core().notes.text(k).length).toBeLessThanOrEqual(LIMITS.segmentHardCap);
	// The phone takes the new layout and keeps typing into it.
	await until(() => b.segments().length === after.keys.length, 10_000);
	applyChange(b.segments(), 5, 5, 'AFTER SPLIT ', 'editor');
	await until(() => joinTexts(a.segments()).includes('AFTER SPLIT'), 10_000);
	expect(joinTexts(a.segments())).toBe(joinTexts(b.segments()));
	a.close();
	b.close();
	await world.settle();
	expect(phone.fs.text('Big.md')).toBe(laptop.fs.text('Big.md'));
	expect(laptop.fs.text('Big.md')).toContain(paste);
});

test('the server refuses an update past the hard cap, and one for a segment the layout replaced', async () => {
	const id = await idOf('Big.md');
	const { keys } = core().segments.layout(id);
	const api = laptop.engine.api;
	// Build an update that would push one segment past 1 MB.
	const { Y, textOf } = await import('@oxidian/notes');
	const state = await api.noteState(keys[1], EMPTY_SV);
	const doc = new Y.Doc();
	Y.applyUpdate(doc, fromBase64(state.update));
	const sv = Y.encodeStateVector(doc);
	textOf(doc).insert(0, 'x'.repeat(LIMITS.segmentHardCap));
	const update = Y.encodeStateAsUpdate(doc, sv);
	const { toBase64 } = await import('@oxidian/protocol');
	expect(((await api.noteUpdate(keys[1], toBase64(update)).catch((e) => e)) as { code: string }).code).toBe('too-large');
	expect(core().notes.text(keys[1]).length).toBeLessThan(LIMITS.segmentHardCap);
	// A key no longer in the layout.
	expect((await api.noteState(`${id}~999`, EMPTY_SV).catch((e) => e)).code).toBe('old-epoch');
});

test('a layout proposal is refused when a segment it rewrites changed since, so nobody’s typing is cut out', async () => {
	const id = await idOf('Big.md');
	const layout = core().segments.layout(id);
	const { Y, textOf } = await import('@oxidian/notes');
	const { toBase64 } = await import('@oxidian/protocol');
	const key = layout.keys[2];
	const old = await laptop.engine.api.noteState(key, EMPTY_SV);
	const doc = new Y.Doc();
	Y.applyUpdate(doc, fromBase64(old.update));
	const staleSv = toBase64(Y.encodeStateVector(doc));
	// Someone types into that segment meanwhile.
	const inside = core().notes.text(key).split('\n')[5] + '\n';
	phone.fs.put('Big.md', phone.fs.text('Big.md')!.replace(inside, inside.replace('lorem', 'TYPED')));
	await world.settle();
	const text = core().notes.text(key);
	const mk = (s: string) => {
		const d = new Y.Doc();
		textOf(d).insert(0, s);
		return toBase64(Y.encodeStateAsUpdate(d));
	};
	const res = await laptop.engine.api
		.proposeLayout(id, { base: layout.layout, replace: [key], svs: [staleSv], segments: [mk(text.slice(0, 1000)), mk(text.slice(1000))] })
		.catch((e) => e);
	expect(['conflict', 'bad-request']).toContain(res.code);
	expect(core().segments.layout(id).layout).toBe(layout.layout);
});

test('another program changing one emoji to another in a note: every device gets that emoji, not U+FFFD', async () => {
	laptop.fs.put('Mood.md', 'mood \u{1F600}\n');
	await world.settle();
	laptop.fs.put('Mood.md', 'mood \u{1F603}\n');
	await world.settle();
	const id = await idOf('Mood.md');
	for (const text of [laptop.fs.text('Mood.md'), phone.fs.text('Mood.md'), core().segments.text(id)]) expect(text).toBe('mood \u{1F603}\n');
});

test('an edit over a segment boundary goes to the server as one message, and the other device gets all of it', async () => {
	const id = await idOf('Big.md');
	const a = (await laptop.engine.openNote('Big.md'))!;
	const b = (await phone.engine.openNote('Big.md'))!;
	await until(() => isLive(laptop, id) && isLive(phone, id));
	const conn = (laptop.engine as unknown as { notes: { conn: { send(d: unknown): boolean } } }).notes.conn;
	const sent: number[] = [];
	const send = conn.send.bind(conn);
	conn.send = (d: unknown) => {
		// Edits only: cursors (the device answers the other's arrival with its own) aren't what's counted.
		if (d instanceof Uint8Array && d[0] !== FRAME.awareness) sent.push(d[0]);
		return send(d);
	};
	const segs = a.segments();
	const boundary = segs[0].length;
	const before = joinTexts(segs);
	applyChange(segs, boundary - 4, boundary + 4, '[ONE EDIT]', 'editor');
	const want = before.slice(0, boundary - 4) + '[ONE EDIT]' + before.slice(boundary + 4);
	await until(() => joinTexts(b.segments()) === want);
	conn.send = send;
	expect(sent).toEqual([FRAME.updates]);
	expect(core().segments.text(id)).toBe(want);
	a.close();
	b.close();
	await world.settle();
});

test('if one part of such an edit is refused (past the cap), the server keeps none of it, and the device sets it aside', async () => {
	const id = await idOf('Big.md');
	const a = (await laptop.engine.openNote('Big.md'))!;
	await until(() => isLive(laptop, id));
	const { keys } = core().segments.layout(id);
	const before = keys.map((k) => core().notes.text(k));
	const segs = a.segments();
	// In one turn: a small edit in the first segment and one that pushes the last past 1 MB.
	applyChange(segs, 0, 0, 'SMALL ', 'editor');
	const end = joinTexts(segs).length;
	applyChange(segs, end, end, 'y'.repeat(LIMITS.segmentHardCap), 'editor');
	await until(() => laptop.events.some((e) => e.type === 'refused' && (e.value as { code: string }).code === 'too-large'), 5000);
	expect(keys.map((k) => core().notes.text(k))).toEqual(before);
	expect(core().notes.text(keys[0])).not.toContain('SMALL');
	// The device doesn't keep a copy nobody else gets: the edit is set aside and the note is the server's again.
	await until(() => !joinTexts(a.segments()).includes('SMALL'), 5000);
	expect(joinTexts(a.segments())).toBe(core().segments.text(id));
	const unsaved = laptop.events.find((e) => e.type === 'unsaved');
	expect(unsaved).toBeTruthy();
	expect(laptop.fs.text('.oxidian/unsaved/Big.md')).toContain('SMALL');
	// It stays live: typing after that reaches the server.
	applyChange(a.segments(), 0, 0, 'AFTER ', 'editor');
	await until(() => core().notes.text(core().segments.layout(id).keys[0]).startsWith('AFTER '), 5000);
	a.close();
	await world.settle();
	expect(laptop.fs.text('Big.md')).toBe(core().segments.text(id));
	expect(phone.fs.text('Big.md')).toBe(core().segments.text(id));
});

test('the server says its version in "welcome"; with a server that does not (before 0.1.17), each segment goes in a frame of its own', async () => {
	const id = await idOf('Big.md');
	const notes = (laptop.engine as unknown as { notes: { batches: boolean; conn: { send(d: unknown): boolean } } }).notes;
	expect(notes.batches).toBe(true);
	notes.batches = false;
	const a = (await laptop.engine.openNote('Big.md'))!;
	const b = (await phone.engine.openNote('Big.md'))!;
	await until(() => isLive(laptop, id) && isLive(phone, id));
	const sent: number[] = [];
	const send = notes.conn.send.bind(notes.conn);
	notes.conn.send = (d: unknown) => {
		// Edits only: cursors (the device answers the other's arrival with its own) aren't what's counted.
		if (d instanceof Uint8Array && d[0] !== FRAME.awareness) sent.push(d[0]);
		return send(d);
	};
	const segs = a.segments();
	const boundary = segs[0].length;
	const before = joinTexts(segs);
	applyChange(segs, boundary - 3, boundary + 3, '<OLD>', 'editor');
	const want = before.slice(0, boundary - 3) + '<OLD>' + before.slice(boundary + 3);
	await until(() => joinTexts(b.segments()) === want);
	notes.conn.send = send;
	notes.batches = true;
	expect(sent).toEqual([FRAME.update, FRAME.update]);
	a.close();
	b.close();
	await world.settle();
});

test('names and cursors keep working on both devices after the note grows into segments and after a reset', async () => {
	laptop.fs.put('Grow.md', '# Grow\n' + lines(0, 50));
	await world.settle();
	const id = await idOf('Grow.md');
	const a = (await laptop.engine.openNote('Grow.md'))!;
	const b = (await phone.engine.openNote('Grow.md'))!;
	await until(() => isLive(laptop, id) && isLive(phone, id));
	const sees = (on: typeof a, other: typeof a, value: number) =>
		[...on.awareness.getStates()].some(([client, s]) => client === other.awareness.clientID && (s as { probe?: number }).probe === value);
	a.awareness.setLocalStateField('probe', 1);
	b.awareness.setLocalStateField('probe', 1);
	await until(() => sees(a, b, 1) && sees(b, a, 1));
	// Grows past the split size while open: the device splits it, the first segment is replaced.
	const end = joinTexts(a.segments()).length;
	applyChange(a.segments(), end, end, lines(100_000, 6000), 'editor');
	await until(() => a.segments().length > 1 && b.segments().length > 1, 10_000);
	a.awareness.setLocalStateField('probe', 2);
	b.awareness.setLocalStateField('probe', 2);
	await until(() => sees(a, b, 2) && sees(b, a, 2), 5000);
	expect(a.awareness.getLocalState()?.user).toBeTruthy();
	// A reset (as after a refused edit) swaps every document.
	await (laptop.engine as unknown as { notes: { reset(id: string): Promise<void> } }).notes.reset(id);
	a.awareness.setLocalStateField('probe', 3);
	await until(() => sees(b, a, 3), 5000);
	expect(a.text).toBe(a.segments()[0]);
	a.close();
	b.close();
	await world.settle();
});

test('typing while a refused edit is being dealt with ends up in the unsaved copy, not lost', async () => {
	const id = await idOf('Big.md');
	const a = (await laptop.engine.openNote('Big.md'))!;
	await until(() => isLive(laptop, id));
	const notes = (laptop.engine as unknown as { notes: { api: { noteState: (...x: unknown[]) => Promise<unknown> } } }).notes;
	const original = notes.api.noteState;
	// The server's copy takes a while to arrive; meanwhile the person keeps typing.
	notes.api.noteState = async (...x: unknown[]) => {
		applyChange(a.segments(), 0, 0, 'TYPED-DURING ', 'editor');
		await Bun.sleep(50);
		return original(...x);
	};
	const end = joinTexts(a.segments()).length;
	applyChange(a.segments(), end, end, 'z'.repeat(LIMITS.segmentHardCap), 'editor');
	// Beside the copy an earlier refusal left (`Big.md`), never over it.
	const kept = () => [...laptop.fs.files.keys()].filter((p) => p.startsWith('.oxidian/unsaved/Big')).map((p) => laptop.fs.text(p)!);
	await until(() => kept().some((text) => text.includes('TYPED-DURING')), 5000);
	expect(kept().some((text) => text.includes('SMALL'))).toBe(true);
	notes.api.noteState = original;
	// (The copy is on the disk first, and the server's text comes into the note after it.)
	await until(() => joinTexts(a.segments()) === core().segments.text(id), 5000);
	a.close();
	await world.settle();
});

test('a large note whose frontmatter is not YAML keeps the facts of all its segments beside the error', async () => {
	laptop.fs.put('Broken big.md', BIG.replace('title: Big\n', 'title: Big\ntitle: again\n'));
	await world.settle();
	const id = await idOf('Broken big.md');
	expect(core().segments.layout(id).keys.length).toBeGreaterThanOrEqual(3);
	const facts = factsOf(id);
	// For access the note is unread (it keeps its access); for views, as Obsidian shows it: no properties.
	expect(facts.error).toBe('frontmatter');
	expect(facts.properties).toEqual({});
	expect(facts.tags).toContain('secret');
	expect(facts.tags).not.toContain('notatag');
});
