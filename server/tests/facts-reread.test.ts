import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { FACTS_READER } from '@oxidian/metadata';
import { FactsReread, UNREAD_NOTES, type NoteReread } from '../src/core/facts-reread';
import { migrate } from '../src/core/schema';
import type { Sql } from '../src/core/sql';
import { bunSql } from '../src/local/bun-sql';

/**
 * The pass that reads stored notes' facts again after the reader changed (facts-reread.ts), over a database of
 * `files` rows and a stand-in for the vault's per-note read: which notes it reads, in what batches, where it keeps
 * its place, and what a failing note does. The vault's part (what a changed note's facts do) is in
 * e2e-facts-reread.test.ts.
 */

/** A database with `notes` live notes (n0, n1, …), plus a deleted note and a picture the pass must skip. */
function vaultWith(notes: number): Sql {
	const sql = bunSql();
	migrate(sql);
	const add = (id: string, kind: string, deleted = 0) =>
		sql.run("INSERT INTO files (file_id, path, scope, owner, kind, version, path_key, deleted) VALUES (?, ?, 'vault', 'p', ?, 1, ?, ?)", id, `${id}.md`, kind, `${id}.md`, deleted);
	add('gone', 'note', 1);
	add('pic', 'blob');
	for (let i = 0; i < notes; i++) add(`n${i}`, 'note');
	return sql;
}

/** What the pass keeps in `meta`. */
const progressOf = (sql: Sql) => JSON.parse(sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'facts_read'")[0]!.value);

/** The notes a pass read, in order, each reading as `read` says (default: unchanged, 10 characters). */
function reading(sql: Sql, read: (fileId: string) => NoteReread = () => ({ changed: false, chars: 10 })) {
	const seen: string[] = [];
	const pass = new FactsReread(sql, (fileId) => {
		seen.push(fileId);
		return read(fileId);
	});
	return { pass, seen };
}

/** Steps until the pass has nothing left, at most `max` times; returns how many it took. */
function finish(pass: FactsReread, max = 100): number {
	let steps = 0;
	while (pass.pending() && steps < max) {
		pass.step();
		steps++;
	}
	return steps;
}

const errors = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => errors.mockClear());

describe('the pass', () => {
	test('reads every live note once, 20 a step, in files order; deleted notes and other files are left alone', () => {
		const sql = vaultWith(45);
		const { pass, seen } = reading(sql);
		expect(pass.pending()).toBe(true);
		pass.step();
		expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => `n${i}`));
		expect(progressOf(sql)).toMatchObject({ reader: FACTS_READER, failed: [] });
		expect(progressOf(sql).after).not.toBeNull();
		expect(finish(pass)).toBe(2);
		expect(seen).toEqual(Array.from({ length: 45 }, (_, i) => `n${i}`));
		expect(progressOf(sql)).toEqual({ reader: FACTS_READER, after: null, retry: [], failed: [], failedTwice: [] });
		expect(pass.pending()).toBe(false);
	});

	test('a step returns how many notes changed', () => {
		const sql = vaultWith(5);
		const { pass } = reading(sql, (id) => ({ changed: id === 'n1' || id === 'n3', chars: 1 }));
		expect(pass.step()).toBe(2);
	});

	test('a multiple of 20 notes ends with a step that finds none', () => {
		const sql = vaultWith(40);
		const { pass, seen } = reading(sql);
		expect(finish(pass)).toBe(3);
		expect(seen.length).toBe(40);
	});

	test('a step stops once past 2 million characters, after at least one note however long', () => {
		const sql = vaultWith(6);
		const { pass, seen } = reading(sql, (id) => ({ changed: false, chars: id === 'n0' ? 5_000_000 : 1_500_000 }));
		pass.step();
		expect(seen).toEqual(['n0']);
		pass.step();
		expect(seen).toEqual(['n0', 'n1', 'n2']);
		finish(pass);
		expect(seen).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5']);
	});

	test('a restart carries on where the pass stopped', () => {
		const sql = vaultWith(30);
		reading(sql).pass.step();
		const { pass, seen } = reading(sql);
		finish(pass);
		expect(seen).toEqual(Array.from({ length: 10 }, (_, i) => `n${20 + i}`));
	});

	test('a pass finished for this reader reads nothing again, and a finished object asks the database nothing', () => {
		const sql = vaultWith(3);
		finish(reading(sql).pass);
		const { pass, seen } = reading(sql);
		pass.step();
		expect(seen).toEqual([]);
		expect(pass.pending()).toBe(false);
		const all = spyOn(sql, 'all');
		pass.step();
		expect(all).not.toHaveBeenCalled();
	});

	test('a pass kept for another reader, kept unreadable or kept in another shape, starts over from the first note', () => {
		const done = { reader: FACTS_READER, after: null, retry: [], failed: [], failedTwice: [] };
		const kept = [
			JSON.stringify({ ...done, reader: FACTS_READER - 1 }),
			'{not json',
			'null',
			'[]',
			JSON.stringify({ reader: FACTS_READER }),
			JSON.stringify({ ...done, after: '7' }),
			JSON.stringify({ ...done, failed: [1] }),
			JSON.stringify({ ...done, failedTwice: undefined })
		];
		for (const value of kept) {
			const sql = vaultWith(3);
			sql.run("INSERT INTO meta (key, value) VALUES ('facts_read', ?)", value);
			const { pass, seen } = reading(sql);
			finish(pass);
			expect([value, seen]).toEqual([value, ['n0', 'n1', 'n2']]);
		}
		// The control: the same shape, whole, is a finished pass.
		const sql = vaultWith(3);
		sql.run("INSERT INTO meta (key, value) VALUES ('facts_read', ?)", JSON.stringify(done));
		const { pass, seen } = reading(sql);
		finish(pass);
		expect(seen).toEqual([]);
	});

	test('a failure outside any one note stops the pass for this object, never the request it runs in', () => {
		// More notes than one step reads, so the pass isn't done when its place can't be kept.
		const sql = vaultWith(25);
		const run = sql.run.bind(sql);
		spyOn(sql, 'run').mockImplementation((query: string, ...params) => {
			if (query.includes('facts_read')) throw new Error('storage refused the write');
			return run(query, ...params);
		});
		const { pass, seen } = reading(sql, () => ({ changed: true, chars: 1 }));
		// Notes changed before it stopped are still counted, so the vault tells devices of them.
		expect(pass.step()).toBe(20);
		expect(seen.length).toBe(20);
		expect(pass.pending()).toBe(false);
		expect(errors).toHaveBeenCalledTimes(1);
		expect(pass.step()).toBe(0);
		expect(seen.length).toBe(20);
	});
});

describe('a note that fails', () => {
	test('is reported and listed, and the rest of its batch and the pass go on', () => {
		const sql = vaultWith(25);
		const { pass, seen } = reading(sql, (id) => {
			if (id === 'n3') throw new Error('broken note');
			return { changed: true, chars: 1 };
		});
		expect(pass.step()).toBe(19);
		finish(pass);
		expect(seen.length).toBe(25);
		expect(progressOf(sql)).toEqual({ reader: FACTS_READER, after: null, retry: [], failed: ['n3'], failedTwice: [] });
		expect(errors).toHaveBeenCalledTimes(1);
		expect(String(errors.mock.calls[0]![0])).toContain('n3');
		expect(pass.pending()).toBe(false);
	});

	test('is read once more by the next object to start: kept when it reads, and left as it is when it fails again', () => {
		const sql = vaultWith(4);
		finish(reading(sql, (id) => {
			if (id === 'n1' || id === 'n2') throw new Error('broken note');
			return { changed: false, chars: 1 };
		}).pass);
		expect(progressOf(sql).failed).toEqual(['n1', 'n2']);

		const next = reading(sql, (id) => {
			if (id === 'n2') throw new Error('still broken');
			return { changed: true, chars: 1 };
		});
		expect(next.pass.pending()).toBe(true);
		finish(next.pass);
		expect(next.seen).toEqual(['n1', 'n2']);
		expect(progressOf(sql)).toEqual({ reader: FACTS_READER, after: null, retry: [], failed: [], failedTwice: ['n2'] });
		// Once per object: the same object doesn't try it again.
		next.pass.step();
		expect(next.seen).toEqual(['n1', 'n2']);
		// Nor does any later one: it waits for its next edit, or the next reader.
		const later = reading(sql);
		finish(later.pass);
		expect(later.seen).toEqual([]);
		expect(later.pass.pending()).toBe(false);
	});

	test('is read once more over as many steps as that takes, and not again by the same object when it fails again', () => {
		const sql = vaultWith(25);
		const broken = () => {
			throw new Error('broken note');
		};
		finish(reading(sql, broken).pass);
		const next = reading(sql, broken);
		expect(finish(next.pass)).toBe(2);
		expect(next.seen.length).toBe(25);
		expect(progressOf(sql)).toMatchObject({ failed: [], retry: [] });
		expect(progressOf(sql).failedTwice.length).toBe(25);
	});

	test('fails no more than 100 times into the list, however many fail', () => {
		const sql = vaultWith(130);
		finish(reading(sql, () => {
			throw new Error('every note broken');
		}).pass);
		expect(progressOf(sql).failed.length).toBe(100);
		expect(errors).toHaveBeenCalledTimes(130);
	});
});

describe('the pass over the notes that couldn\'t be read', () => {
	test('reads those alone, once, and keeps its place beside the other pass', () => {
		const sql = vaultWith(50);
		for (const i of [3, 30, 44]) sql.run('UPDATE files SET facts = ? WHERE file_id = ?', JSON.stringify({ error: 'frontmatter', reader: FACTS_READER }), `n${i}`);
		sql.run('UPDATE files SET facts = ? WHERE file_id = ?', JSON.stringify({ properties: { error: 'late' }, reader: FACTS_READER }), 'n5');
		finish(reading(sql).pass);
		const all = progressOf(sql);

		const seen: string[] = [];
		const pass = () => new FactsReread(sql, (fileId) => (seen.push(fileId), { changed: false, chars: 1 }), UNREAD_NOTES);
		expect(finish(pass())).toBe(1);
		expect(seen).toEqual(['n3', 'n30', 'n44']);
		expect(finish(pass())).toBe(1);
		expect(seen.length).toBe(3);
		expect(progressOf(sql)).toEqual(all);
	});
});
