import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { FACTS_READER } from '@oxidian/metadata';
import { FactsReread, type LastStep, type NoteReread } from '../src/core/facts-reread';
import { olderRuns } from '../src/core/older-server';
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
const kept = (sql: Sql, key: string) => sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value;
const progressOf = (sql: Sql) => JSON.parse(kept(sql, 'notes_read')!);
/** A pass that is over, but for what is said of notes that failed. */
const OVER = { reader: FACTS_READER, reads: 2, after: null, retry: [], failed: [], failedTwice: [], done: true, older: 1 };

/** The notes a pass read, in order, each reading as `read` says (default: unchanged, 10 characters). */
function reading(sql: Sql, read: (fileId: string) => NoteReread = () => ({ changed: false, chars: 10 }), ...last: LastStep[]) {
	const seen: string[] = [];
	const pass = new FactsReread(
		sql,
		(fileId) => {
			seen.push(fileId);
			return read(fileId);
		},
		last
	);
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
		expect(progressOf(sql)).toEqual(OVER);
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
		const done = OVER;
		const values = [
			JSON.stringify({ ...done, reader: FACTS_READER - 1 }),
			JSON.stringify({ ...done, reads: 0 }),
			JSON.stringify({ ...done, done: undefined }),
			JSON.stringify({ ...done, older: 0 }),
			'{not json',
			'null',
			'[]',
			JSON.stringify({ reader: FACTS_READER }),
			JSON.stringify({ ...done, after: '7' }),
			JSON.stringify({ ...done, failed: [1] }),
			JSON.stringify({ ...done, failedTwice: undefined })
		];
		for (const value of values) {
			const sql = vaultWith(3);
			sql.run("INSERT INTO meta (key, value) VALUES ('notes_read', ?)", value);
			const { pass, seen } = reading(sql);
			finish(pass);
			expect([value, seen]).toEqual([value, ['n0', 'n1', 'n2']]);
		}
		// The control: the same shape, whole, is a finished pass.
		const sql = vaultWith(3);
		sql.run("INSERT INTO meta (key, value) VALUES ('notes_read', ?)", JSON.stringify(done));
		const { pass, seen } = reading(sql);
		finish(pass);
		expect(seen).toEqual([]);
	});

	test('a failure outside any one note stops the pass for this object, never the request it runs in', () => {
		// More notes than one step reads, so the pass isn't done when its place can't be kept.
		const sql = vaultWith(25);
		const run = sql.run.bind(sql);
		spyOn(sql, 'run').mockImplementation((query: string, ...params) => {
			if (query.includes('notes_read')) throw new Error('storage refused the write');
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
		expect(progressOf(sql)).toMatchObject({ ...OVER, failed: ['n3'] });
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
		expect(progressOf(sql)).toMatchObject({ ...OVER, failedTwice: ['n2'] });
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

describe('what follows once every note was read', () => {
	/** Two things to do, one a step. */
	function last(sql: Sql) {
		const did: string[] = [];
		const step = (read: LastStep['step']): LastStep => ({ step: read });
		return { did, step, two: step((_meter, read) => (did.push(`${progressOf(sql).after}`), read('n0'), { changed: 1, more: did.length < 2, failed: false })) };
	}

	test('is done after the last of them, a step at a time, and not again', () => {
		const sql = vaultWith(25);
		const { did, two } = last(sql);
		const { pass, seen } = reading(sql, undefined, two);
		expect([pass.step(), did.length]).toEqual([0, 0]);
		// (The first of it along with the last notes.)
		expect([pass.step(), did.length, pass.pending(), progressOf(sql).done]).toEqual([1, 1, true, false]);
		expect([pass.step(), did.length, pass.pending(), progressOf(sql).done]).toEqual([1, 2, false, true]);
		expect(seen.slice(25)).toEqual(['n0', 'n0']);
		const next = reading(sql, undefined, two);
		finish(next.pass);
		expect([did.length, next.seen]).toEqual([2, []]);
	});

	test('goes on when the server starts again in between, and again once a note was read that had failed', () => {
		const sql = vaultWith(5);
		const { did, two } = last(sql);
		reading(sql, () => {
			if (!did.length) throw new Error('broken note');
			return { changed: false, chars: 1 };
		}, two).pass.step();
		expect([did.length, progressOf(sql).done]).toEqual([1, false]);
		const next = reading(sql, undefined, two);
		finish(next.pass);
		expect([next.seen.slice(0, 5), did.length, progressOf(sql).done]).toEqual([['n0', 'n1', 'n2', 'n3', 'n4'], 2, true]);
	});

	test('of which something failed is tried again by the next server to start, and not by this one', () => {
		const sql = vaultWith(1);
		let failed = true;
		const { did, step } = last(sql);
		const some = step(() => (did.push(''), { changed: 0, more: false, failed }));
		const { pass } = reading(sql, undefined, some);
		finish(pass);
		pass.step();
		expect([did.length, pass.pending()]).toEqual([1, false]);
		failed = false;
		finish(reading(sql, undefined, some).pass);
		finish(reading(sql, undefined, some).pass);
		expect(did.length).toBe(2);
	});
});

test('of more than one kind of thing that follows, each waits for the one before, and all hear that it’s over', () => {
	const sql = vaultWith(1);
	const did: string[] = [];
	const kind = (name: string, steps: number, failed = false): LastStep => ({
		step() {
			const before = did.filter((d) => d === name).length;
			if (before < steps) did.push(name);
			return { changed: before < steps ? 1 : 0, more: before + 1 < steps, failed };
		},
		over: () => void did.push(`${name} over`)
	});
	const { pass } = reading(sql, undefined, kind('a', 2), kind('b', 2));
	expect([pass.step(), pass.step(), pass.step()]).toEqual([1, 2, 1]);
	expect(did).toEqual(['a', 'a', 'b', 'b', 'a over', 'b over']);
	expect(pass.pending()).toBe(false);
	// One of which something failed holds up no other, and is tried again at the next start.
	sql.run("DELETE FROM meta WHERE key = 'notes_read'");
	did.length = 0;
	finish(reading(sql, undefined, kind('a', 1, true), kind('b', 1)).pass);
	expect([did, progressOf(sql).done]).toEqual([['a', 'b', 'a over', 'b over'], false]);
});

describe('an older server that runs in between', () => {
	/**
	 * What one does at its first step: it knows only the row it keeps itself, and nothing of notes read since.
	 * @returns the notes it read once more
	 */
	function older(sql: Sql, reader = FACTS_READER): string[] {
		const value = kept(sql, 'facts_read');
		const theirs = value === undefined ? null : (JSON.parse(value) as { reader: number; after: number | null; retry: string[]; failed: string[]; failedTwice: string[] });
		const progress = theirs?.reader === reader ? theirs : { reader, after: 0, retry: [], failed: [], failedTwice: [] };
		if (progress.after === null) Object.assign(progress, { retry: [...progress.retry, ...progress.failed], failed: [] });
		const read = progress.after === null ? progress.retry.splice(0) : [];
		if (progress.after !== null) progress.after = 20;
		if (JSON.stringify(progress) !== value) sql.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('facts_read', ?)", JSON.stringify(progress));
		return read;
	}
	const reads = (sql: Sql) => {
		const { pass, seen } = reading(sql);
		finish(pass);
		return seen.length;
	};

	test('is seen by the newer one at its next start, which reads every note once more, wherever the pass had got to', () => {
		for (const start of [undefined, { reader: FACTS_READER, after: null, retry: [], failed: [], failedTwice: [] }, { reader: FACTS_READER - 1, after: null, retry: [], failed: ['n3'], failedTwice: [] }, { reader: FACTS_READER, after: 7, retry: [], failed: [], failedTwice: [] }]) {
			for (const reader of [FACTS_READER, FACTS_READER - 1]) {
				const sql = vaultWith(25);
				if (start) sql.run("INSERT INTO meta (key, value) VALUES ('facts_read', ?)", JSON.stringify(start));
				// Cut off after a step.
				reading(sql).pass.step();
				older(sql, reader);
				expect(reads(sql)).toBe(25);
				expect(reads(sql)).toBe(0);
				// When it was over.
				older(sql, reader);
				expect(reads(sql)).toBe(25);
				expect(reads(sql)).toBe(0);
			}
		}
	});

	test('is told to read no note that there is: those are read by now, and only what stands for none is on its list', () => {
		const sql = vaultWith(3);
		finish(reading(sql).pass);
		expect(older(sql)).toEqual(['-']);
		expect(older(sql)).toEqual([]);
	});

	test('isn’t forgotten when the newer one stops as it begins', () => {
		for (const row of ['facts_read', 'older_runs', 'notes_read']) {
			const sql = vaultWith(25);
			finish(reading(sql).pass);
			older(sql);
			const run = sql.run.bind(sql);
			const refuse = spyOn(sql, 'run').mockImplementation((query: string, ...params) => {
				if (query.includes(row)) throw new Error('stopped');
				return run(query, ...params);
			});
			reading(sql).pass.step();
			refuse.mockRestore();
			expect([row, reads(sql)]).toEqual([row, 25]);
		}
	});

	test('is seen too when it leaves such a sign itself, and only knows less', () => {
		const sql = vaultWith(1);
		expect(olderRuns(sql)).toBe(1);
		const now = kept(sql, 'older_runs')!;
		sql.run("UPDATE meta SET value = ? WHERE key = 'older_runs'", JSON.stringify({ ...JSON.parse(now), knows: 0 }));
		expect([olderRuns(sql), olderRuns(sql), kept(sql, 'older_runs')]).toEqual([2, 2, now.replace('"times":1', '"times":2')]);
	});

	test('is told of by a number, to whoever else asks', () => {
		const sql = vaultWith(1);
		expect([olderRuns(sql), olderRuns(sql)]).toEqual([1, 1]);
		finish(reading(sql).pass);
		older(sql);
		older(sql);
		expect([olderRuns(sql), olderRuns(sql)]).toEqual([2, 2]);
		finish(reading(sql).pass);
		expect(olderRuns(sql)).toBe(2);
		older(sql);
		finish(reading(sql).pass);
		expect(olderRuns(sql)).toBe(3);
	});
});
