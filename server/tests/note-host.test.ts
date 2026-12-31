import { expect, test } from 'bun:test';
import { docFrom, freshDocument, textOf, Y } from '@oxidian/notes';
import { NoteHost } from '../src/core/notes';
import { migrate } from '../src/core/schema';
import { bunSql } from '../src/local/bun-sql';

function host() {
	const sql = bunSql();
	migrate(sql);
	return { sql, notes: new NoteHost(sql) };
}

test('updates are stored in parts of at most 1 MB (Durable Object SQLite refuses rows over 2 MB)', () => {
	const { sql, notes } = host();
	const text = 'y'.repeat(3 * 1024 * 1024);
	notes.create('n1', freshDocument(text), 'Big.md');
	const rows = sql.all<{ size: number }>('SELECT length(data) AS size FROM note_parts WHERE file_id = ?', 'n1');
	expect(rows.length).toBeGreaterThan(2);
	expect(Math.max(...rows.map((r) => r.size))).toBeLessThanOrEqual(1024 * 1024);
	notes.forget('n1');
	expect(notes.text('n1')).toBe(text);
});

test('a deletion-only update is stored, and survives a reload', () => {
	const { notes } = host();
	const first = freshDocument('Hello world\n');
	notes.create('n2', first, 'D.md');
	const doc = docFrom(first);
	const sv = Y.encodeStateVector(doc);
	textOf(doc).delete(5, 6);
	expect(Y.encodeStateVector(doc)).toEqual(sv); // the state vector doesn't move on a delete
	expect(notes.apply('n2', Y.encodeStateAsUpdate(doc, sv), 'D.md', false)).not.toBeNull();
	notes.forget('n2');
	expect(notes.text('n2')).toBe('Hello\n');
	// Sending the same delete again changes nothing.
	expect(notes.apply('n2', Y.encodeStateAsUpdate(doc, sv), 'D.md', false)).toBeNull();
});

test('text that whoever has a state of a note hasn’t got: only what is still there', () => {
	const { notes } = host();
	const first = freshDocument('Hello world\n');
	notes.create('n3', first, 'D.md');
	const doc = docFrom(first);
	const seen = Y.encodeStateVector(doc);
	const send = (edit: () => void) => {
		const before = Y.encodeStateVector(doc);
		edit();
		notes.apply('n3', Y.encodeStateAsUpdate(doc, before), 'D.md', false);
	};
	expect(notes.textBeyond('n3', seen)).toBe(false);
	send(() => textOf(doc).delete(0, 6));
	expect(notes.textBeyond('n3', seen)).toBe(false);
	send(() => textOf(doc).insert(0, 'new'));
	expect(notes.textBeyond('n3', seen)).toBe(true);
	expect(notes.textBeyond('n3', Y.encodeStateVector(doc))).toBe(false);
	// Typed on in one go, it's one piece with what was seen.
	const part = Y.encodeStateVector(doc);
	send(() => textOf(doc).insert(3, 'er'));
	expect(notes.textBeyond('n3', part)).toBe(true);
	send(() => textOf(doc).delete(0, 5));
	expect(notes.textBeyond('n3', seen)).toBe(false);
	expect(notes.textBeyond('n3', Y.encodeStateVector(new Y.Doc()))).toBe(true);
	// (A mark on words that were seen is no text.)
	const all = Y.encodeStateVector(doc);
	send(() => textOf(doc).format(0, 2, { bold: true }));
	expect(Y.encodeStateVector(doc)).not.toEqual(all);
	expect(notes.textBeyond('n3', all)).toBe(false);
	expect(() => notes.textBeyond('n3', new Uint8Array([255]))).toThrow('malformed');
});

test('text that whoever has a state of a note hasn’t got: also below what was typed and is out again, and by whichever of its writers', () => {
	const { notes } = host();
	const first = freshDocument('Hello world\n');
	notes.create('n4', first, 'D.md');
	const seen = Y.encodeStateVector(docFrom(first));
	const writer = (id: number) => {
		const doc = docFrom(first);
		doc.clientID = id;
		return {
			sends: (edit: (text: Y.Text) => void) => {
				const before = Y.encodeStateVector(doc);
				edit(textOf(doc));
				notes.apply('n4', Y.encodeStateAsUpdate(doc, before), 'D.md', false);
			},
			has: () => Y.encodeStateVector(doc)
		};
	};
	const [one, two] = [writer(1), writer(2)];
	one.sends((text) => text.insert(0, 'kept'));
	one.sends((text) => text.insert(text.length, 'out again'));
	one.sends((text) => text.delete(text.length - 9, 9));
	expect(notes.text('n4')).toBe('keptHello world\n');
	expect(notes.textBeyond('n4', seen)).toBe(true);
	two.sends((text) => text.insert(0, 'more'));
	expect([notes.textBeyond('n4', one.has()), notes.textBeyond('n4', two.has())]).toEqual([true, true]);
	expect(notes.textBeyond('n4', notes.state('n4', seen).sv)).toBe(false);
});

test('a malformed update is refused and leaves the stored note unchanged', () => {
	const { notes } = host();
	notes.create('n3', freshDocument('safe\n'), 'S.md');
	expect(() => notes.apply('n3', new Uint8Array([1, 2, 3, 250, 250]), 'S.md', false)).toThrow();
	expect(notes.text('n3')).toBe('safe\n');
});
