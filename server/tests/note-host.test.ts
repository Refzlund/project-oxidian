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

test('a malformed update is refused and leaves the stored note unchanged', () => {
	const { notes } = host();
	notes.create('n3', freshDocument('safe\n'), 'S.md');
	expect(() => notes.apply('n3', new Uint8Array([1, 2, 3, 250, 250]), 'S.md', false)).toThrow();
	expect(notes.text('n3')).toBe('safe\n');
});
