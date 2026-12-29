import { describe, expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { toBase64, type CommitOp, type Principal, type SubscriptionItem, type SubscriptionSpec } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import type { SqlValue } from '../src/core/sql';

/**
 * The bookkeeping behind changes-since answers, at the server core: what one request writes, and what a phone
 * that merges the changes ends up with. A merged copy that differs from the whole answer is not healed until the
 * phone's next whole fetch, so every case compares the two.
 */

const CAL = { id: 'cal', filter: 'file.inFolder("Calendar") && note.Start', props: ['Start'] };
const dated = (d: string) => `---\nStart: ${d}\n---\n`;
const undated = '---\ntitle: x\n---\n';

type Sql = ReturnType<typeof bunSql>;
/** The core's insides these tests reach: its database and its subscriptions. */
type Inside = { sql: Sql; subs: { touched(id: string): void; drain(): unknown; removedKeep: number; compiled: Map<string, unknown> } };

function vault(): { core: VaultCore; p: Principal; inside: Inside } {
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => 1_000_000, noteLogMs: 0 });
	const joined = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
	return { core, inside: core as unknown as Inside, p: { vault: 'home', person: joined.value.personId, device: joined.value.deviceId } };
}

/** A note: `create` makes it (a commit op); `edit` changes its text afterwards, as its own request. */
class Note {
	private doc = new Y.Doc();
	constructor(readonly path: string) {}
	/** @description The update that sets the whole text to `text`. */
	private update(text: string): string {
		const before = Y.encodeStateVector(this.doc);
		const t = textOf(this.doc);
		t.delete(0, t.length);
		t.insert(0, text);
		return toBase64(Y.encodeStateAsUpdate(this.doc, before));
	}
	/** @description The op that makes the note with `text`. */
	create(text: string): CommitOp {
		return { op: 'note', path: this.path, update: this.update(text), mtime: 1 };
	}
	/** @description Edits the note to `text`, as one request. */
	edit(core: VaultCore, inside: Inside, p: Principal, text: string): void {
		core.noteUpdate(p, fileIdOf(inside, this.path), this.update(text));
	}
}

const fileIdOf = (inside: Inside, path: string) => inside.sql.all<{ file_id: string }>('SELECT file_id FROM files WHERE path = ?', path)[0].file_id;

function commit(core: VaultCore, p: Principal, ops: CommitOp[]): void {
	expect(core.commit(p, ops).filter((r) => !r.ok)).toEqual([]);
}

/**
 * One request that sees a file several times (as a commit batch with renames does): each step is what the
 * request leaves in the files table, then the subscriptions look at the file; the changes go out once, at the end.
 */
function oneRequest(inside: Inside, fileId: string, deletedSteps: number[]): void {
	for (const deleted of deletedSteps) {
		inside.sql.run('UPDATE files SET deleted = ? WHERE file_id = ?', deleted, fileId);
		inside.subs.touched(fileId);
	}
	inside.subs.drain();
}

/** The phone's merge (SubscriptionChanges.kt): drop the removed, then put each changed item in place. */
function merged(had: SubscriptionItem[], changes: { items: SubscriptionItem[]; removed?: string[] }): string[] {
	const byId = new Map(had.map((i) => [i.fileId, i]));
	for (const id of changes.removed ?? []) byId.delete(id);
	for (const i of changes.items) byId.set(i.fileId, i);
	return [...byId.values()].map((i) => i.path).sort();
}
const paths = (items: SubscriptionItem[]) => items.map((i) => i.path).sort();

describe('changes-since bookkeeping', () => {
	test('a note leaving, coming back and leaving again in one request ends up removed on the phone', () => {
		const { core, p, inside } = vault();
		commit(core, p, [new Note('Calendar/x.md').create(dated('2026-12-01')), new Note('Calendar/y.md').create(dated('2026-12-02'))]);
		const had = core.subscribe(p, CAL);
		expect(paths(had.items)).toEqual(['Calendar/x.md', 'Calendar/y.md']);

		oneRequest(inside, fileIdOf(inside, 'Calendar/x.md'), [1, 0, 1]);
		const changes = core.subscription(p, 'cal', undefined, had.version);
		expect(changes.since).toBe(had.version);
		expect(merged(had.items, changes)).toEqual(paths(core.subscription(p, 'cal').items));
		expect(merged(had.items, changes)).toEqual(['Calendar/y.md']);
	});

	test('a removal from an earlier request survives a later request that adds and removes it again', () => {
		const { core, p, inside } = vault();
		const x = new Note('Calendar/x.md');
		commit(core, p, [x.create(dated('2026-12-01')), new Note('Calendar/y.md').create(dated('2026-12-02'))]);
		const had = core.subscribe(p, CAL);
		x.edit(core, inside, p, undated);
		oneRequest(inside, fileIdOf(inside, 'Calendar/x.md'), [0, 1]);
		const changes = core.subscription(p, 'cal', undefined, had.version);
		expect(merged(had.items, changes)).toEqual(paths(core.subscription(p, 'cal').items));
		expect(merged(had.items, changes)).toEqual(['Calendar/y.md']);
	});

	test('one request changing N notes stamps N items, not N²', () => {
		const { core, p, inside } = vault();
		core.subscribe(p, CAL);
		let stamps = 0;
		const run = inside.sql.run.bind(inside.sql);
		inside.sql.run = ((q: string, ...args: unknown[]) => {
			if (/UPDATE sub_items SET ver/.test(q)) stamps++;
			return (run as (q: string, ...a: unknown[]) => unknown)(q, ...args);
		}) as Sql['run'];
		commit(core, p, Array.from({ length: 200 }, (_, i) => new Note(`Calendar/e${i}.md`).create(dated('2026-12-01'))));
		expect(stamps).toBe(200);
	});

	test('pruned removals raise the floor: a phone older than that gets the whole answer', () => {
		const { core, p, inside } = vault();
		inside.subs.removedKeep = 2;
		const notes = Array.from({ length: 4 }, (_, i) => new Note(`Calendar/r${i}.md`));
		commit(core, p, notes.map((n) => n.create(dated('2026-12-01'))));
		const had = core.subscribe(p, CAL);
		for (const n of notes) n.edit(core, inside, p, undated);
		expect(core.subscription(p, 'cal', undefined, had.version).since).toBeUndefined();
		const now = core.subscription(p, 'cal').version;
		expect(core.subscription(p, 'cal', undefined, now).since).toBe(now);
	});

	test('removals kept from before a rollback that re-registered never name a live item as removed', () => {
		const { core, p, inside } = vault();
		const x = new Note('Calendar/x.md');
		commit(core, p, [x.create(dated('2026-12-01')), new Note('Calendar/y.md').create(dated('2026-12-02'))]);
		core.subscribe(p, CAL);
		const y = fileIdOf(inside, 'Calendar/y.md');
		const yItem = inside.sql.all<Record<string, SqlValue>>('SELECT * FROM sub_items WHERE file_id = ?', y)[0];
		// This server records y's removal (at a version above what the older server will restart from).
		x.edit(core, inside, p, dated('2026-12-03'));
		oneRequest(inside, y, [1]);
		// Server 0.1.23 unregisters and registers again: versions restart, y is back, and `sub_removed`,
		// which it doesn't know, is left as it was.
		inside.sql.run('UPDATE files SET deleted = 0 WHERE file_id = ?', y);
		const cols = Object.keys(yItem);
		inside.sql.run(`INSERT INTO sub_items (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => (c === 'ver' ? 0 : yItem[c])));
		inside.sql.run('UPDATE subscriptions SET version = 0');
		inside.subs.compiled.clear();
		// As after a restart: the subscriptions are read from the database again.
		(inside.subs as unknown as { loaded: boolean }).loaded = false;
		// Back on this server: a change, a whole fetch, another change, then a changes-only fetch.
		x.edit(core, inside, p, dated('2026-12-04'));
		const whole = core.subscription(p, 'cal');
		expect(paths(whole.items)).toEqual(['Calendar/x.md', 'Calendar/y.md']);
		x.edit(core, inside, p, dated('2026-12-05'));
		const changes = core.subscription(p, 'cal', undefined, whole.version);
		expect(changes.since).toBe(whole.version);
		expect(merged(whole.items, changes)).toEqual(paths(core.subscription(p, 'cal').items));
	});

	test('versions an older server bumped without recording (a rollback) are never answered with changes', () => {
		const { core, p, inside } = vault();
		const x = new Note('Calendar/x.md');
		commit(core, p, [x.create(dated('2026-12-01'))]);
		const had = core.subscribe(p, CAL);
		// What server 0.1.23 does on a change: the version moves, and nothing is recorded.
		inside.sql.run('UPDATE subscriptions SET version = version + 1');
		inside.subs.compiled.clear();
		const rolledBack = core.subscription(p, 'cal').version;
		expect(core.subscription(p, 'cal', undefined, had.version).since).toBeUndefined();
		// The next change on this server again: still no changes since a version from the rollback window.
		x.edit(core, inside, p, dated('2026-12-02'));
		expect(core.subscription(p, 'cal', undefined, rolledBack).since).toBeUndefined();
		const now = core.subscription(p, 'cal').version;
		expect(core.subscription(p, 'cal', undefined, now).since).toBe(now);
	});
});

describe('a look at many files of one view', () => {
	/** Notes that all leave a view together, as its midnight comes, and what the view counts and reads for it. */
	function leaving(notes: number, spec: Partial<SubscriptionSpec> = {}) {
		const clock = { now: Date.parse('2026-12-01T12:00:00Z') };
		const core = new VaultCore(bunSql(), { conns: () => [], now: () => clock.now, noteLogMs: 0 });
		const joined = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
		const p: Principal = { vault: 'home', person: joined.value.personId, device: joined.value.deviceId };
		const inside = core as unknown as Inside;
		const until = (path: string, day: string) => new Note(path).create(dated(day));
		commit(core, p, Array.from({ length: notes }, (_, i) => until(`Calendar/e${i}.md`, '2026-12-01')));
		commit(core, p, [until('Calendar/z.md', '2026-12-09')]);
		const had = core.subscribe(p, { id: 'cal', filter: 'Start >= today()', ...spec });
		let reads: string[] = [];
		const all = inside.sql.all.bind(inside.sql);
		inside.sql.all = ((q: string, ...args: SqlValue[]) => (reads.push(q), all(q, ...args))) as Sql['all'];
		const midnight = () => {
			clock.now = Date.parse('2026-12-02T00:00:00Z');
			reads = [];
			core.tick();
			return { counted: reads.filter((q) => q.includes('COUNT(*) AS n FROM sub_removed')).length, shown: reads.filter((q) => q.startsWith('SELECT sig, item FROM sub_items')).length };
		};
		return { core, p, inside, had, midnight };
	}

	test('what is kept of the removals is counted once, and a phone from before them gets the whole answer', () => {
		const { core, p, inside, had, midnight } = leaving(20);
		inside.subs.removedKeep = 15;
		expect(midnight()).toEqual({ counted: 1, shown: 0 });
		const since = core.subscription(p, 'cal', undefined, had.version);
		expect([since.since, paths(since.items)]).toEqual([undefined, ['Calendar/z.md']]);
		const now = core.subscription(p, 'cal').version;
		// (One version for all of them.)
		expect(now).toBe(had.version + 1);
		expect(core.subscription(p, 'cal', undefined, now)).toMatchObject({ since: now, items: [], removed: [] });
	});

	test('fewer than are kept: all of them are told', () => {
		const { core, p, inside, had, midnight } = leaving(15);
		inside.subs.removedKeep = 15;
		midnight();
		const since = core.subscription(p, 'cal', undefined, had.version);
		expect([since.since, since.removed!.length]).toEqual([had.version, 15]);
		expect(merged(had.items, since)).toEqual(['Calendar/z.md']);
	});

	test('what a limited view shows is read once before and once after', () => {
		const { inside, had, midnight } = leaving(20, { limit: 3 });
		inside.subs.drain();
		expect(paths(had.items)).toEqual(['Calendar/e0.md', 'Calendar/e1.md', 'Calendar/e10.md']);
		const drain = inside.subs.drain.bind(inside.subs);
		const told: { change: { added: SubscriptionItem[]; changed: unknown[]; removed: string[] } }[] = [];
		inside.subs.drain = () => (told.push(...(drain() as typeof told)), []);
		expect(midnight()).toEqual({ counted: 0, shown: 2 });
		expect(told.map(({ change }) => [paths(change.added), change.changed, change.removed.sort()])).toEqual([[['Calendar/z.md'], [], had.items.map((i) => i.fileId).sort()]]);
	});

	test.each([{}, { limit: 3 }])('one that fails half-way records what it got to: %p', (spec) => {
		const { core, p, inside, had } = leaving(20, spec);
		inside.subs.removedKeep = 5;
		inside.sql.run("UPDATE files SET facts = replace(facts, '2026-12-01', '2026-11-01') WHERE path LIKE 'Calendar/e%'");
		const { subs } = inside as unknown as { subs: { evaluate: (...args: unknown[]) => unknown; recheckDevice(device: string): void } };
		const real = subs.evaluate.bind(subs);
		// (Files come in no set order: one that the answer has is among those looked at before.)
		const answered = new Set(had.items.map(({ fileId }) => fileId));
		let looked = 0;
		let changed = false;
		subs.evaluate = (...args) => {
			if (++looked >= 12 && changed) throw new Error('half-way');
			changed ||= answered.has((args[1] as { file_id: string }).file_id);
			return real(...args);
		};
		expect(() => subs.recheckDevice(p.device)).toThrow('half-way');
		const [{ change }] = inside.subs.drain() as { change: { version: number; added: SubscriptionItem[]; changed: SubscriptionItem[]; removed: string[] } }[];
		const whole = core.subscription(p, 'cal');
		expect(change.version).toBe(whole.version);
		expect(change.version).toBeGreaterThan(had.version);
		expect(merged(had.items, { items: [...change.added, ...change.changed], removed: change.removed })).toEqual(paths(whole.items));
		expect(inside.sql.all('SELECT 1 FROM sub_removed').length).toBeLessThanOrEqual(5);
		// Older than what is kept of the removals.
		expect(core.subscription(p, 'cal', undefined, had.version).since).toBeUndefined();
	});
});

test('upgrading starts every existing subscription at its current version: nothing older can be answered with changes', async () => {
	const { migrate } = await import('../src/core/schema');
	const sql = bunSql();
	migrate(sql);
	sql.run("INSERT INTO subscriptions (device_id, sub_id, person_id, spec, version, floor, stamped) VALUES ('d', 'cal', 'p', '{}', 5, 0, 0)");
	// The database as it was before this server: migrations 18 and 19 not yet run.
	sql.run('DELETE FROM _migrations WHERE n IN (18, 19)');
	migrate(sql);
	expect(sql.all<{ floor: number; stamped: number }>("SELECT floor, stamped FROM subscriptions WHERE sub_id = 'cal'")[0]).toEqual({ floor: 5, stamped: 5 });
});

test('a database that already ran migration 18 still gets `stamped`, and answers whole once', async () => {
	const { migrate } = await import('../src/core/schema');
	const sql = bunSql();
	migrate(sql);
	// As left by a build whose migration 18 had no `stamped` column.
	sql.run('ALTER TABLE subscriptions DROP COLUMN stamped');
	sql.run('DELETE FROM _migrations WHERE n = 19');
	sql.run("INSERT INTO subscriptions (device_id, sub_id, person_id, spec, version, floor) VALUES ('d', 'cal', 'p', '{}', 7, 3)");
	migrate(sql);
	expect(sql.all<{ floor: number; stamped: number }>("SELECT floor, stamped FROM subscriptions WHERE sub_id = 'cal'")[0]).toEqual({ floor: 7, stamped: 7 });
});
