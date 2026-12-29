import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { LIMITS, toBase64, type CommitResult } from '@oxidian/protocol';
import { applyChange, freshDocument, joinTexts, layoutText } from '@oxidian/notes';
import { idsIn } from '@oxidian/notes/pdf-notes';
import { textHash } from '../src/core/text-hash';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * A PDF has one annotations note, whoever marks it first and however many do at once (server/src/core/pdf-note-joins.ts).
 * Every device here is an engine as it is, so what they do with a second note is what a person sees.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let carl: TestDevice;

const pdf = 'Papers/Paper.pdf';
const note = `${pdf}.annotations.md`;

beforeEach(async () => {
	world = new World(undefined, true);
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	await online(basia);
	await online(carl);
	arthur.fs.put(pdf, 'a pdf');
	await world.settle();
});
afterEach(() => world.stop());

/** A stroke's line in an annotations note. */
const stroke = (id: string, more: Record<string, unknown> = {}) => JSON.stringify({ id, type: 'stroke', page: 1, map: 0, x: 1, y: 2, w: 3, h: 4, points: [[0, 0]], ...more });

/** An annotations note with these lines, as the plugin first writes one. */
const noteWith = (...lines: string[]) =>
	['---', 'oxidian-pdf: "[[Paper.pdf]]"', '---', '```oxidian-pdf', '{"version":1,"pageMap":0,"remaps":[]}', ...lines, '```', '', '<!-- oxidian-pdf-text -->', '', '<!-- /oxidian-pdf-text -->', ''].join('\n');

/** Every annotations note a device has, by path, with the ids of its marks. */
const notesOf = (d: TestDevice) =>
	Object.fromEntries([...d.fs.files.keys()].filter((path) => path.includes('.annotations')).map((path) => [path, [...idsIn(d.fs.text(path)!)].sort()]));

/** What a device is answered to a new note it sends, without an engine in between. */
async function sent(d: TestDevice, path: string, text: string, more: { unanswered?: boolean; mayBe?: string[] } = {}): Promise<CommitResult> {
	const [result] = await d.engine.api.commit([{ op: 'note', path, update: toBase64(freshDocument(text)), mtime: 1, ...more }]);
	return result;
}
/** Of a note that was sent before with no answer. */
const again = { unanswered: true };

/** The first note, made and with everybody. */
async function withNote(...ids: string[]): Promise<void> {
	arthur.fs.put(note, noteWith(...ids.map((id) => stroke(id))));
	await world.settle();
	expect(notesOf(basia)).toEqual({ [note]: ids });
}

test('the first note reaches the others with no wait', async () => {
	arthur.fs.put(note, noteWith(stroke('a1')));
	await arthur.engine.syncNow();
	await basia.engine.syncNow();
	expect(notesOf(basia)).toEqual({ [note]: ['a1'] });
});

test('one for a PDF others don’t have yet waits as long as the PDF', async () => {
	arthur.fs.put('New.pdf', 'another');
	arthur.fs.put('New.pdf.annotations.md', noteWith(stroke('a1')));
	await arthur.engine.syncNow();
	await basia.engine.syncNow();
	expect(notesOf(basia)).toEqual({});
	await world.settle();
	expect(notesOf(basia)).toEqual({ 'New.pdf.annotations.md': ['a1'] });
});

test('three people’s first notes at once become one, with every mark once', async () => {
	arthur.fs.put(note, noteWith(stroke('a1'), stroke('a2')));
	basia.fs.put(note, noteWith(stroke('b1')));
	carl.fs.put(note, noteWith(stroke('c1')));
	await world.settle(6);
	for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ [note]: ['a1', 'a2', 'b1', 'c1'] });
	expect(new Set([arthur, basia, carl].map((d) => d.fs.text(note))).size).toBe(1);
});

test('one who was offline meanwhile comes back with a note of their own', async () => {
	await offline(basia);
	basia.fs.put(note, noteWith(stroke('b1')));
	await withNoteWhileAway('a1');
	await online(basia);
	await world.settle(6);
	for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ [note]: ['a1', 'b1'] });
});

describe('the answer to a second note', () => {
	test('names the first, and says that it holds it all now', async () => {
		await withNote('a1');
		const result = await sent(basia, note, noteWith(stroke('b1')));
		expect(result).toMatchObject({ ok: false, code: 'path-taken', joined: true, current: { path: note } });
		await world.settle();
		expect(notesOf(arthur)).toEqual({ [note]: ['a1', 'b1'] });
	});

	test('sent again, as after an answer that got lost, it changes nothing', async () => {
		await withNote('a1');
		await sent(basia, note, noteWith(stroke('b1')));
		await world.settle();
		const text = arthur.fs.text(note);
		expect(await sent(basia, note, noteWith(stroke('b1')))).toMatchObject({ joined: true });
		await world.settle();
		expect(arthur.fs.text(note)).toBe(text);
	});

	test('its marks and its own words both arrive, wherever they stand in the first one', async () => {
		await withNote('a1');
		expect(await sent(basia, note, `${noteWith(stroke('b1'))}\nMy words.\n`)).toMatchObject({ joined: true });
		await world.settle();
		for (const d of [arthur, basia, carl]) {
			expect(notesOf(d)).toEqual({ [note]: ['a1', 'b1'] });
			expect(d.fs.text(note)).toContain('\nMy words.\n');
		}
	});

	test('keeps its text in the first one’s history', async () => {
		await withNote('a1');
		await sent(basia, note, noteWith(stroke('b1')));
		const { api } = arthur.engine;
		const { fileId } = (await api.snapshot()).files.find((file) => file.path === note)!;
		const { versions } = await api.noteVersions(fileId);
		expect(versions).toHaveLength(1);
		expect((await api.noteVersion(fileId, versions[0].n)).text).toBe(noteWith(stroke('b1')));
	});

	test('a mark deleted meanwhile isn’t brought back', async () => {
		await withNote('a1');
		await sent(basia, note, noteWith(stroke('b1'), stroke('b2')));
		await world.settle();
		arthur.fs.put(note, arthur.fs.text(note)!.replace(`${stroke('b1')}\n`, ''));
		await world.settle();
		expect(await sent(basia, note, noteWith(stroke('b1'), stroke('b2'), stroke('b3')))).toMatchObject({ joined: true });
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ [note]: ['a1', 'b2', 'b3'] });
	});

	test('a changed and a moved mark count as there still', async () => {
		await withNote('a1', 'a2');
		arthur.fs.put(note, noteWith(stroke('a2'), stroke('a1', { x: 9 })));
		await world.settle();
		const text = arthur.fs.text(note);
		// (Which version of a1 is newer can't be told.)
		expect('joined' in (await sent(basia, note, noteWith(stroke('a1'), stroke('a2'))))).toBe(false);
		await world.settle();
		expect(arthur.fs.text(note)).toBe(text);
		// (Nothing is written down of one that is there still: it would be a row for every mark ever moved.)
		expect(world.server.core(world.vault)['sql'].all("SELECT id FROM pdf_deleted WHERE id != ''")).toEqual([]);
	});

	test('after one that got lost says which text it had, and nothing more is done', async () => {
		await withNote('a1');
		const first = noteWith(stroke('b1'), stroke('b2'));
		await sent(basia, note, first);
		await world.settle();
		const text = arthur.fs.text(note);
		const now = noteWith(stroke('b1', { x: 9 }), stroke('b3'));
		for (let n = 0; n < 2; n++) expect(await sent(basia, note, now, again)).toMatchObject({ code: 'path-taken', joined: true, had: textHash(first) });
		await world.settle();
		expect(arthur.fs.text(note)).toBe(text);
	});

	test('the others are told of what was joined, and of nothing when it had only got lost', async () => {
		await withNote('a1');
		const core = world.server.core(world.vault) as unknown as { announceHead(): void };
		const announce = core.announceHead.bind(core);
		let told = 0;
		core.announceHead = () => (told++, announce());
		await sent(basia, note, noteWith(stroke('b1')));
		expect(told).toBeGreaterThan(0);
		told = 0;
		await sent(basia, note, noteWith(stroke('b1'), stroke('b2')), again);
		expect(told).toBe(0);
	});

	test('of one it made, too; and not of a text that another device sent, nor to who got an answer', async () => {
		const first = noteWith(stroke('a1'), stroke('a2'));
		await sent(arthur, note, first);
		await world.settle();
		const now = noteWith(stroke('a1'), stroke('a3'));
		expect(await sent(arthur, note, now, again)).toMatchObject({ joined: true, had: textHash(first) });
		for (const result of [await sent(basia, note, now, again), await sent(arthur, note, now)]) {
			expect(result).toMatchObject({ joined: true });
			expect('had' in result).toBe(false);
		}
		await world.settle();
		expect(notesOf(arthur)).toEqual({ [note]: ['a1', 'a2', 'a3'] });
	});

	test('one placed on another version of the PDF is refused, and nothing is touched', async () => {
		await withNote('a1');
		const text = arthur.fs.text(note);
		const result = await sent(basia, note, noteWith(stroke('b1')).replace('"pageMap":0', '"pageMap":1'));
		expect(result).toMatchObject({ ok: false, code: 'path-taken' });
		expect('joined' in result).toBe(false);
		await world.settle();
		expect(arthur.fs.text(note)).toBe(text);
	});

	test('a part of a note cut by its size is joined with the same part', async () => {
		const part = `${pdf}.annotations 51-100.md`;
		const head = (text: string) => text.replace('"version":1', '"version":1,"part":"51-100"');
		arthur.fs.put(part, head(noteWith(stroke('a1'))));
		await world.settle();
		expect(await sent(basia, part, head(noteWith(stroke('b1'))))).toMatchObject({ joined: true });
		await world.settle();
		expect(notesOf(carl)).toEqual({ [part]: ['a1', 'b1'] });
	});
});

test('two notes of any other kind at one path stay two', async () => {
	arthur.fs.put('Plan.annotations.md', noteWith(stroke('a1')));
	await world.settle();
	expect('joined' in (await sent(basia, 'Plan.annotations.md', noteWith(stroke('b1'))))).toBe(false);
});

describe('a PDF that moved or went', () => {
	/** As `noteWith`, made for a PDF of this size: `pdf` has 5 bytes. */
	const madeFor = (size: number, ...lines: string[]) => noteWith(...lines).replace('"remaps":[]', `"remaps":[],"size":${size}`);

	test('a first note for its old place goes to the new one', async () => {
		await arthur.fs.rename(pdf, 'Read/Paper.pdf');
		arthur.engine.fileRenamed(pdf, 'Read/Paper.pdf');
		await arthur.engine.syncNow();
		expect(await sent(carl, note, madeFor(5, stroke('c1')))).toMatchObject({ ok: true });
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ 'Read/Paper.pdf.annotations.md': ['c1'] });
	});

	test('one of many marks, sent in several parts, too', async () => {
		await arthur.fs.rename(pdf, 'Read/Paper.pdf');
		arthur.engine.fileRenamed(pdf, 'Read/Paper.pdf');
		await arthur.engine.syncNow();
		const marks = Array.from({ length: 1400 }, (_, n) => stroke(`c${n}`, { points: Array.from({ length: 100 }, () => [123, 456]) }));
		const parts = layoutText(madeFor(5, ...marks), { target: LIMITS.segmentTarget, splitAt: LIMITS.segmentSplitAt, hardCap: LIMITS.segmentHardCap })!;
		// (The marks' block goes on in the second.)
		expect(parts[0]).not.toContain('\n```\n');
		const [result] = await carl.engine.api.commit([{ op: 'note', path: note, update: '', segments: parts.map((part) => toBase64(freshDocument(part))), mtime: 1 }]);
		expect(result.ok).toBe(true);
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(Object.entries(notesOf(d)).map(([path, ids]) => [path, ids.length])).toEqual([['Read/Paper.pdf.annotations.md', 1400]]);
	});

	test('a second one joins the first there, and leaves the old place', async () => {
		await withNote('a1');
		await offline(carl);
		for (const path of [pdf, note]) {
			const to = path.replace('Papers/', 'Read/');
			await arthur.fs.rename(path, to);
			arthur.engine.fileRenamed(path, to);
		}
		await world.settle();
		expect(await sent(basia, note, madeFor(5, stroke('b1')))).toMatchObject({ ok: true });
		await online(carl);
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ 'Read/Paper.pdf.annotations.md': ['a1', 'b1'] });
	});

	const picture = JSON.stringify({ id: 'b1', type: 'image', page: 1, map: 0, x: 1, y: 2, w: 3, h: 4, src: 'Pictures/seen.png' });
	test.each([
		['embedded', 'before'],
		['embedded', 'after'],
		['a mark', 'before'],
		['a mark', 'after']
	])('a picture that a second one shows (%s), which came %s it, goes to everybody as the note that has it now', async (how, when) => {
		await withNote('a1');
		for (const path of [pdf, note]) {
			const to = path.replace('Papers/', 'Read/');
			await arthur.fs.rename(path, to);
			arthur.engine.fileRenamed(path, to);
		}
		await arthur.engine.syncNow();
		const send = [() => sent(basia, note, how === 'a mark' ? madeFor(5, picture) : `${madeFor(5, stroke('b1'))}![[seen.png]]\n`), () => (basia.fs.put('Pictures/seen.png', 'a picture'), basia.engine.syncNow())];
		for (const next of when === 'before' ? send.reverse() : send) await next();
		await world.settle();
		for (const d of [arthur, carl]) expect(d.fs.files.has('Pictures/seen.png')).toBe(true);
		expect(await basia.engine.api.heldFiles()).toEqual([]);
	});

	test('while a second one’s answer got lost: what was drawn since goes in there too', async () => {
		await withNote('a1');
		expect(await sent(basia, note, madeFor(5, stroke('b1')))).toMatchObject({ joined: true });
		for (const path of [pdf, note]) {
			const to = path.replace('Papers/', 'Read/');
			await arthur.fs.rename(path, to);
			arthur.engine.fileRenamed(path, to);
		}
		await arthur.engine.syncNow();
		await sent(basia, note, madeFor(5, stroke('b1'), stroke('b2')), again);
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ 'Read/Paper.pdf.annotations.md': ['a1', 'b1', 'b2'] });
	});

	test('so long ago that the log has ten thousand lines since: its first note stays where it was made', async () => {
		await arthur.fs.rename(pdf, 'Read/Paper.pdf');
		arthur.engine.fileRenamed(pdf, 'Read/Paper.pdf');
		await world.settle();
		const sql = world.server.core(world.vault)['sql'];
		sql.run("UPDATE sqlite_sequence SET seq = seq + 10000 WHERE name = 'log'");
		arthur.fs.put('Other.md', 'words');
		await world.settle();
		expect(await sent(basia, note, madeFor(5, stroke('b1')))).toMatchObject({ ok: true });
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ [note]: ['b1'] });
	});

	test('without its first note, whose place is taken: the second one goes in once, and for good', async () => {
		await withNote('a1');
		await offline(carl);
		await arthur.fs.rename(pdf, 'Read/Paper.pdf');
		arthur.engine.fileRenamed(pdf, 'Read/Paper.pdf');
		await world.settle();
		const there = 'Read/Paper.pdf.annotations.md';
		arthur.fs.put(there, noteWith(stroke('a2')));
		await world.settle();

		expect(await sent(basia, note, madeFor(5, stroke('b1')))).toMatchObject({ ok: false, code: 'path-taken' });
		// (What the server has in memory is what is stored.)
		const core = world.server.core(world.vault);
		const { fileId } = (await arthur.engine.api.snapshot()).files.find(({ path }) => path === there)!;
		const stored = () => (core['segments'].forget(fileId), [...idsIn(core['segments'].text(fileId))].sort());
		expect(core['segments'].text(fileId)).not.toContain('"b1"');
		expect(stored()).toEqual(['a2']);

		await sent(basia, `${pdf}.annotations (conflict Basia's laptop 2026-12-24 0900).md`, madeFor(5, stroke('b1')));
		await world.settle();
		expect(stored()).toEqual(['a2', 'b1']);
		await online(carl);
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ [note]: ['a1'], [there]: ['a2', 'b1'] });
	});

	test('the first note of another PDF at its old place stays there, also when it comes before its PDF', async () => {
		await withNote('a1');
		for (const path of [pdf, note]) {
			const to = path.replace('Papers/', 'Read/');
			await arthur.fs.rename(path, to);
			arthur.engine.fileRenamed(path, to);
		}
		await world.settle();
		expect(await sent(basia, note, madeFor(7, stroke('b1')))).toMatchObject({ ok: true });
		basia.fs.put(pdf, 'another');
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ 'Read/Paper.pdf.annotations.md': ['a1'], [note]: ['b1'] });
		// (And one made for the first PDF still goes to that.)
		expect(await sent(carl, note, madeFor(5, stroke('c1')))).toMatchObject({ ok: false });
	});

	test('with another PDF in its place by then: a note goes to the one it was made for', async () => {
		await arthur.fs.rename(pdf, 'Read/Paper.pdf');
		arthur.engine.fileRenamed(pdf, 'Read/Paper.pdf');
		arthur.fs.put(pdf, 'another');
		await world.settle();
		await sent(basia, note, madeFor(5, stroke('b1')));
		await sent(carl, note, madeFor(7, stroke('c1')));
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ 'Read/Paper.pdf.annotations.md': ['b1'], [note]: ['c1'] });
	});

	test('with two others in its place by then, one of them only its person’s: that one more stands there says nothing of where it went', async () => {
		await arthur.fs.rename(pdf, 'Read/Paper.pdf');
		arthur.engine.fileRenamed(pdf, 'Read/Paper.pdf');
		await arthur.engine.syncNow();
		await arthur.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Papers")', who: 'everyone', level: 'hidden' }]);
		arthur.fs.put(pdf, 'only his');
		await world.settle();
		basia.fs.put(pdf, 'another');
		await world.settle();
		await sent(carl, note, madeFor(5, stroke('c1')));
		await world.settle();
		expect(notesOf(basia)).toEqual({ 'Read/Paper.pdf.annotations.md': ['c1'] });
	});

	test('one for a PDF that was deleted is kept', async () => {
		await arthur.fs.remove(pdf, true);
		arthur.engine.fileDeleted(pdf);
		await world.settle();
		basia.fs.put(note, noteWith(stroke('b1')));
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ [note]: ['b1'] });
	});
});

describe('who may see what', () => {
	const priv = (text: string) => text.replace('---\n', '---\nPrivate: true\n');

	test('a note still held from the others is shared as a second one comes', async () => {
		// (The PDF's hold ends before its note's: both were new.)
		arthur.fs.put('New.pdf', 'another');
		await arthur.engine.syncNow();
		// (The PDF's begins with its device's next word, which comes by itself.)
		await until(() => !world.server.core(world.vault)['sql'].all('SELECT 1 FROM files WHERE wait_device IS NOT NULL').length);
		world.server.advance(900);
		arthur.fs.put('New.pdf.annotations.md', noteWith(stroke('a1')));
		await arthur.engine.syncNow();
		world.server.advance(500);
		await basia.engine.syncNow();
		expect(basia.fs.files.has('New.pdf')).toBe(true);
		expect(notesOf(basia)).toEqual({});
		expect(await sent(basia, 'New.pdf.annotations.md', noteWith(stroke('b1')))).toMatchObject({ joined: true });
		await basia.engine.syncNow();
		expect(notesOf(basia)).toEqual({ 'New.pdf.annotations.md': ['a1', 'b1'] });
	});

	test('a private note of one stays theirs beside the other’s', async () => {
		arthur.fs.put(note, priv(noteWith(stroke('a1'))));
		await world.settle();
		const result = await sent(basia, note, noteWith(stroke('b1')));
		expect(result.ok).toBe(true);
		await world.settle();
		expect(notesOf(basia)).toEqual({ [note]: ['b1'] });
		expect(notesOf(arthur)[note]).toEqual(['a1']);
	});

	test('two PDFs at one path, each its person’s own, keep a note each', async () => {
		const [own, ownNote] = ['Mine/Own.pdf', 'Mine/Own.pdf.annotations.md'];
		const theirs = [{ id: 'r', filter: 'file.inFolder("Mine")', who: 'everyone' as const, level: 'hidden' as const }];
		for (const [d, id] of [[arthur, 'a1'], [basia, 'b1']] as const) {
			await d.engine.api.setRules(theirs);
			d.fs.put(own, id);
			d.fs.put(ownNote, noteWith(stroke(id)));
			await world.settle();
		}
		expect(notesOf(arthur)).toEqual({ [ownNote]: ['a1'] });
		expect(notesOf(basia)).toEqual({ [ownNote]: ['b1'] });
	});

	test('her note for her own PDF isn’t joined to one of his she sees at its path', async () => {
		// His PDF is hidden from her, its note isn't. She has a PDF of her own there that he can't see.
		await arthur.engine.api.setRules([{ id: 'r', filter: 'file.name == "Own.pdf"', who: 'everyone', level: 'hidden' }]);
		await basia.engine.api.setRules([{ id: 'r', filter: 'file.name == "Own.pdf"', who: 'everyone', level: 'hidden' }]);
		await offline(basia);
		arthur.fs.put('Own.pdf', 'his');
		arthur.fs.put('Own.pdf.annotations.md', noteWith(stroke('a1')));
		basia.fs.put('Own.pdf', 'hers');
		await world.settle();
		await online(basia);
		await world.settle();
		expect('joined' in (await sent(basia, 'Own.pdf.annotations.md', noteWith(stroke('b1'))))).toBe(false);
		await world.settle();
		expect(notesOf(arthur)['Own.pdf.annotations.md']).toEqual(['a1']);
	});

	test('two notes that are joined are had by whom the first was, as they had it', async () => {
		const people = world.server.core(world.vault)['sql'].all<{ person_id: string; name: string }>('SELECT person_id, name FROM people');
		const rule = (name: string, level: 'read' | 'hidden') => ({ id: name, filter: 'file.name.contains("annotations")', who: people.filter((person) => person.name === name).map((person) => person.person_id), level });
		await arthur.engine.api.setRules([rule('Basia', 'read'), rule('Carl', 'hidden')]);
		await withNote('a1');
		expect(notesOf(carl)).toEqual({});
		// (`mayBe`: his device knows that it is no file of his from elsewhere.)
		expect(await sent(arthur, note, `${noteWith(stroke('a2'))}\nMy words.\n`, { mayBe: [] })).toMatchObject({ joined: true });
		await world.settle();
		for (const d of [arthur, basia]) expect(notesOf(d)).toEqual({ [note]: ['a1', 'a2'] });
		expect((await basia.engine.api.snapshot()).files.find(({ path }) => path === note)!.level).toBe('read');
		expect(notesOf(carl)).toEqual({});
	});

	test('who may only read the note joins nothing to it', async () => {
		await withNote('a1');
		await arthur.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Papers")', who: 'everyone', level: 'read' }]);
		await world.settle();
		const text = arthur.fs.text(note);
		const result = await sent(basia, note, noteWith(stroke('b1')));
		expect(result.ok).toBe(false);
		expect('joined' in result).toBe(false);
		await world.settle();
		expect(arthur.fs.text(note)).toBe(text);
	});
});

describe('large notes', () => {
	/** Strokes of about 1 KB each. */
	const many = (who: string, count: number) => Array.from({ length: count }, (_, n) => stroke(`${who}${n}`, { points: Array.from({ length: 100 }, () => [123, 456]) }));

	test('one in several segments takes the marks of another', async () => {
		arthur.fs.put(note, noteWith(...many('a', 700)));
		await world.settle();
		expect(await sent(basia, note, noteWith(...many('b', 40)))).toMatchObject({ joined: true });
		await world.settle();
		expect(idsIn(carl.fs.text(note)!).size).toBe(740);
		expect(carl.fs.text(note)).toBe(arthur.fs.text(note));
	});

	test('one whose text is near a segment’s most is laid out anew', async () => {
		arthur.fs.put(note, noteWith(...many('a', 450)));
		await world.settle();
		const update = toBase64(freshDocument(noteWith(...many('b', 600))));
		const [result] = await basia.engine.api.commit([{ op: 'note', path: note, update, mtime: 1 }]);
		expect(result).toMatchObject({ joined: true });
		await world.settle();
		expect(idsIn(carl.fs.text(note)!).size).toBe(1050);
		expect(carl.fs.text(note)).toBe(arthur.fs.text(note));
	});

	test('an earlier version that puts marks into several parts at once leaves none of them too large', async () => {
		const drawn = (who: string, count: number) => Array.from({ length: count }, (_, n) => stroke(`${who}${n}`, { points: Array.from({ length: 300 }, (_, at) => [at, n, 0.5]) }));
		const [first, between, last] = [drawn('a', 400), drawn('m', 60), drawn('b', 400)];
		arthur.fs.put(note, noteWith(...first, ...between, ...last));
		await world.settle();
		const { fileId } = (await arthur.engine.api.snapshot()).files.find((file) => file.path === note)!;
		const open = (await arthur.engine.openNote(note))!;
		for (const lines of [last, first]) {
			const at = joinTexts(open.segments()).indexOf(lines[0]);
			applyChange(open.segments(), at, at + lines.join('\n').length + 1, '', 'editor');
			await world.settle();
		}
		open.close();
		await world.settle();
		const { versions } = await arthur.engine.api.noteVersions(fileId);
		const ids = await Promise.all(versions.map(async ({ n }) => idsIn((await arthur.engine.api.noteVersion(fileId, n)).text).size));
		await arthur.engine.api.restoreNote(fileId, versions[ids.indexOf(860)].n);
		await world.settle();
		expect(idsIn(basia.fs.text(note)!).size).toBe(860);
		const core = world.server.core(world.vault);
		const sizes = core['segments'].layout(fileId).keys.map((key) => core['notes'].text(key).length);
		expect(sizes.filter((size) => size > LIMITS.segmentHardCap)).toEqual([]);
	}, 30_000);

	test('one that takes more at once than a segment holds has it in several, also for who has it open', async () => {
		await withNote('a1', 'gone');
		const open = (await arthur.engine.openNote(note))!;
		await offline(basia);
		basia.fs.put(note, noteWith(...many('b', 2500), stroke('a1')));
		await online(basia);
		await world.settle(6);
		const { fileId } = (await arthur.engine.api.snapshot()).files.find(({ path }) => path === note)!;
		const core = world.server.core(world.vault);
		for (const key of core['segments'].layout(fileId).keys) expect(core['notes'].text(key).length).toBeLessThanOrEqual(LIMITS.segmentHardCap);
		const text = joinTexts(open.segments());
		expect([idsIn(text).size, idsIn(text).has('gone')]).toEqual([2501, false]);
		open.close();
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(d.fs.text(note) === text).toBe(true);
		expect(basia.events.filter(({ type }) => type === 'unsaved' || type === 'refused')).toEqual([]);
	});
});

describe('a conflict copy, made where the server joined by a device that doesn’t know of it', () => {
	const copy = `${pdf}.annotations (conflict Basia's laptop 2026-12-24 0900).md`;

	test('goes away by itself, its marks in the note', async () => {
		await withNote('a1');
		expect(await sent(basia, copy, noteWith(stroke('a1'), stroke('b1')))).toMatchObject({ ok: true });
		await world.settle();
		for (const d of [arthur, basia, carl]) expect(notesOf(d)).toEqual({ [note]: ['a1', 'b1'] });
	});

	test('stays when it can’t be one note with it', async () => {
		await withNote('a1');
		await sent(basia, copy, noteWith(stroke('b1')).replace('"pageMap":0', '"pageMap":1'));
		await world.settle();
		expect(notesOf(arthur)).toEqual({ [note]: ['a1'], [copy]: ['b1'] });
	});

	test('stays when it has a mark as it was drawn on since', async () => {
		await withNote('a1');
		await sent(basia, copy, noteWith(stroke('a1', { x: 50 }), stroke('b1')));
		await world.settle();
		expect(notesOf(arthur)).toEqual({ [note]: ['a1'], [copy]: ['a1', 'b1'] });
	});

	test('stays when the note it is of is gone', async () => {
		await sent(basia, copy, noteWith(stroke('b1')));
		await world.settle();
		expect(notesOf(arthur)).toEqual({ [copy]: ['b1'] });
	});
});

test('a note from before deletions were remembered takes no mark that may have been deleted from it', async () => {
	await withNote('a1', 'a2');
	world.server.core(world.vault)['sql'].run('DELETE FROM pdf_deleted');
	expect('joined' in (await sent(basia, note, noteWith(stroke('a1'), stroke('b1'))))).toBe(false);
	expect(await sent(basia, note, noteWith(stroke('b1')))).toMatchObject({ joined: true });
});

/** The first note, made while Basia is away. */
async function withNoteWhileAway(...ids: string[]): Promise<void> {
	arthur.fs.put(note, noteWith(...ids.map((id) => stroke(id))));
	await world.settle();
}
