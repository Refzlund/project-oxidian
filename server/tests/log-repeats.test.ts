import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS, type CommitOp, type CommitResult, type FileMeta, type Principal } from '@oxidian/protocol';
import type { LogPage } from '../src/core/files';
import { callCore } from '../src/core/rpc';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * The log keeps one line for a file that was changed many times (src/core/log-repeats.ts), and whoever reads it, from wherever they were,
 * ends up with the same as by the whole log.
 */

const DAY = 86_400_000;
const START = Math.floor(1_800_000_000_000 / DAY) * DAY;

interface Line {
	seq: number;
	file_id: string;
	action: string;
	path: string;
	person: string | null;
}

/** A vault of Ada's, with Basia in it and an agent of Ada's that works in the folder A. */
class Vault {
	now = START;
	readonly sql = bunSql();
	core = this.boot();
	readonly ada: Principal;
	readonly basia: Principal;
	readonly agent: Principal;
	readonly agentId: string;
	/** Every file made here, in order, by its id. */
	readonly made: string[] = [];

	/** @param whole - its log keeps every line, as before repeats were dropped */
	constructor(private readonly whole = false) {
		this.start();
		this.ada = this.as(this.core.setup('Ada', 'Laptop', 'A', 'v'));
		this.basia = this.as(this.core.claim(this.core.invite(this.ada, 'person'), 'Basia', 'Basia', 'B'));
		this.agentId = this.core.agentCreate(this.ada, { name: 'Agent', folders: [{ path: 'A', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 90 }, 'key').agentId;
		const { person, device } = this.core.agentSignIn(this.agentId, 'key', { name: 'cloud' });
		this.agent = { vault: 'v', person, device };
	}

	private as({ personId, deviceId }: { personId: string; deviceId: string }): Principal {
		return { vault: 'v', person: personId, device: deviceId };
	}
	private boot(): VaultCore {
		return new VaultCore(this.sql, { conns: () => [], now: () => this.now });
	}
	private start(): void {
		if (this.whole) this.core.files.repeats.written = () => {};
	}
	/** The server starts again: nothing in memory, the same database. */
	restart(): void {
		this.core = this.boot();
		this.start();
	}
	/** The server is updated: it finds a log from before. */
	update(): void {
		this.sql.run('DELETE FROM _migrations WHERE n = 43');
		this.core = this.boot();
	}

	/** A request, as the Worker makes it. */
	call<T>(method: string, ...args: unknown[]): T {
		const reply = callCore(this.core, method, structuredClone(args));
		if (!reply.ok) throw new Error(`${method}: ${reply.code}`);
		return reply.value as T;
	}
	commit(by: Principal, op: CommitOp): CommitResult {
		if (op.op === 'put') for (const { hash, size } of op.chunks) this.call('chunkPresent', by, hash, size);
		const [result] = this.call<CommitResult[]>('commit', by, [op]);
		if (result.ok && op.op === 'put' && !op.fileId) this.made.push(result.fileId);
		return result;
	}
	put(by: Principal, path: string, text: string, fileId?: string): CommitResult {
		const base = fileId ? this.version(fileId) : null;
		return this.commit(by, { op: 'put', path, base, ...(fileId ? { fileId } : {}), hash: text, size: text.length, mtime: 1, chunks: [{ hash: `chunk of ${text}`, size: text.length }] } as CommitOp);
	}
	version(fileId: string): number {
		return this.sql.all<{ version: number }>('SELECT version FROM files WHERE file_id = ?', fileId)[0].version;
	}
	path(fileId: string): string {
		return this.sql.all<{ path: string }>('SELECT path FROM files WHERE file_id = ?', fileId)[0].path;
	}
	live(fileId: string): boolean {
		return !this.sql.all<{ deleted: number }>('SELECT deleted FROM files WHERE file_id = ?', fileId)[0].deleted;
	}

	/** On a day before (UTC) it wrote this many rows: how it's told whether it can be on a free plan (`Meter.spare`). */
	wrote(rows: number, daysAgo: number): void {
		this.sql.run('INSERT INTO meter (hour, requests, messages, writes) VALUES (?, 0, 0, ?)', (Math.floor(this.now / DAY) - daysAgo) * DAY, rows);
	}

	/** The log, each file by the order it was made in. */
	lines(): (Omit<Line, 'file_id'> & { file: number })[] {
		return this.sql
			.all<Line>('SELECT seq, file_id, action, path, person FROM log ORDER BY seq')
			.map(({ file_id, person, ...line }) => ({ ...line, file: this.made.indexOf(file_id), person: this.who(person) }));
	}
	private who(person: string | null): string | null {
		return person === null ? null : person === this.ada.person ? 'Ada' : person === this.basia.person ? 'Basia' : 'the agent';
	}
	/** The meter's count of what the vault was asked for while `work` ran. */
	asked(work: () => void): number {
		const before = this.core.meter.asked;
		work();
		return this.core.meter.asked - before;
	}
}

/** What a device does with the log, in short: each entry says where a file is now, or that it's gone. */
class Device {
	position = 0;
	readonly has = new Map<string, { path: string; hash: string }>();
	/** Files it was told of at a place where it had another one then, as `<file>@<path>`. */
	readonly inTheWay = new Set<string>();
	private compare = false;

	constructor(
		private readonly vault: Vault,
		private readonly who: Principal
	) {}

	/** Reads one page. Returns whether there is more. */
	page(): boolean {
		const { entries, next, more, rescope } = this.vault.call<LogPage>('changes', this.who, this.position);
		for (const entry of entries) {
			if (entry.action === 'hidden') this.has.delete(entry.fileId);
			else this.take(entry.file);
		}
		this.compare ||= !!rescope;
		this.position = next;
		if (!more && this.compare) {
			const { files } = this.vault.call<{ files: FileMeta[] }>('snapshot', this.who);
			for (const id of [...this.has.keys()]) if (!files.some((f) => f.fileId === id)) this.has.delete(id);
			for (const file of files) if (!this.has.has(file.fileId)) this.take(file);
			this.compare = false;
		}
		return more;
	}
	private take(file: FileMeta): void {
		if (file.deleted) return void this.has.delete(file.fileId);
		for (const [id, { path }] of this.has) if (id !== file.fileId && path === file.path) this.inTheWay.add(`${this.vault.made.indexOf(file.fileId)}@${path}`);
		this.has.set(file.fileId, { path: file.path, hash: file.hash });
	}
	readAll(): void {
		while (this.page());
	}
	files(): string[] {
		return [...this.has].map(([id, { path, hash }]) => `${this.vault.made.indexOf(id)}: ${path} = ${hash}`).sort();
	}
	/** What the server says it has. */
	expected(): string[] {
		return this.vault
			.call<{ files: FileMeta[] }>('snapshot', this.who)
			.files.map((f) => `${this.vault.made.indexOf(f.fileId)}: ${f.path} = ${f.hash}`)
			.sort();
	}
}

const limits = LIMITS as unknown as { changesPage: number };
const PAGE = limits.changesPage;
afterEach(() => void (limits.changesPage = PAGE));

function random(seed: number): (below: number) => number {
	let s = seed;
	return (below) => {
		s = (s * 1664525 + 1013904223) >>> 0;
		return Math.floor((s / 2 ** 32) * below);
	};
}

/** One of the things that happen in a vault, for both of the two that are compared: `pick` gives the same to each. */
type Step = (v: Vault) => string;
function step(pick: (below: number) => number, n: number): Step {
	const place = () => `${'AB'[pick(2)]}/${'xyz'[pick(3)]}.bin`;
	const by = pick(4) === 0 ? 'basia' : pick(3) === 0 ? 'agent' : 'ada';
	const file = pick(1_000);
	const to = place();
	const what = pick(20);
	const said = (r: CommitResult) => (r.ok ? 'ok' : r.code);
	/** One of the files that are there, the newest ones more often. */
	const one = (v: Vault) => {
		const there = v.made.filter((id) => v.live(id));
		return there.length ? there[there.length - 1 - (file % Math.min(4, there.length))] : null;
	};
	const on = (act: (v: Vault, id: string) => CommitResult): Step => (v) => {
		const id = one(v);
		return id ? said(act(v, id)) : 'nothing there';
	};
	if (what < 9) return on((v, id) => v.put(v[by], v.path(id), `text ${n}`, id));
	if (what < 12) return (v) => said(v.put(v[by], to, `text ${n}`));
	if (what < 14) return on((v, id) => v.commit(v[by], { op: 'rename', fileId: id, base: v.version(id), to }));
	if (what < 16) return on((v, id) => v.commit(v[by], { op: 'delete', fileId: id, base: v.version(id) }));
	if (what === 16) return (v) => (v.call('setRules', v.ada, file % 2 ? [{ id: 'r', filter: 'file.inFolder("B")', who: 'everyone', level: 'hidden' }] : []), 'rules');
	if (what === 17) return (v) => (v.call('agentEdit', v.ada, v.agentId, { folders: [{ path: file % 2 ? 'A' : 'B', level: 'edit' }] }), 'folders');
	return (v) => ((v.now += 40_000), 'later');
}

/** The lines of a run without those that a later one says again: worked out here in the plainest way. */
function withoutRepeats(lines: ReturnType<Vault['lines']>): ReturnType<Vault['lines']> {
	return lines.filter((line) => {
		if (line.action !== 'put') return true;
		const after = lines.filter((l) => l.file === line.file && l.seq > line.seq);
		const end = after.findIndex((l) => l.action !== 'put');
		return !(end < 0 ? after : after.slice(0, end)).some((l) => l.person === null || l.person === line.person);
	});
}

test('whatever happens in a vault, everybody ends up with what is there, wherever they were in the log', () => {
	let dropped = 0;
	for (let seed = 1; seed <= 12; seed++) {
		const pick = random(seed);
		const short = new Vault();
		const long = new Vault(true);
		// Of each: one that reads a page now and then, one that was there at first and comes back at the end, and a new one.
		const readers = (v: Vault) => [v.ada, v.basia, v.agent].map((who) => ({ often: new Device(v, who), away: new Device(v, who), fresh: new Device(v, who) }));
		const [mine, theirs] = [readers(short), readers(long)];
		for (let n = 0; n < 120; n++) {
			const act = step(pick, n);
			expect([seed, n, act(short)]).toEqual([seed, n, act(long)]);
			limits.changesPage = 3;
			if (pick(3) === 0) for (const r of [...mine, ...theirs]) r.often.page();
			limits.changesPage = PAGE;
			if (n === 30) for (const r of [...mine, ...theirs]) r.away.readAll();
		}
		for (const v of [short, long]) {
			v.now += 60_000;
			v.call('rules', v.ada);
		}
		// What is gone from the log is what a later line says again, and all of that.
		expect([seed, short.lines()]).toEqual([seed, withoutRepeats(long.lines())]);
		dropped += long.lines().length - short.lines().length;
		for (const [i, r] of mine.entries())
			for (const kind of ['often', 'away', 'fresh'] as const) {
				limits.changesPage = kind === 'often' ? 3 : PAGE;
				r[kind].readAll();
				theirs[i][kind].readAll();
				expect([seed, i, kind, r[kind].files()]).toEqual([seed, i, kind, r[kind].expected()]);
				expect([seed, i, kind, r[kind].files()]).toEqual([seed, i, kind, theirs[i][kind].files()]);
				// And no file comes to a place before the one that had it left, where it didn't by the whole log. (Not asked of the one that
				// reads now and then: the two logs' pages end at other places, so it has read at other moments of each.)
				if (kind !== 'often') expect([seed, i, kind, [...r[kind].inTheWay].filter((f) => !theirs[i][kind].inTheWay.has(f))]).toEqual([seed, i, kind, []]);
			}

		// The log from before is gone through in steps to the same, also when the server starts again between them.
		long.wrote(400_000, 1);
		long.update();
		let steps = 0;
		for (; long.core.files.repeats.nextDue() !== null && steps < 500; steps++) {
			long.core.files.repeats.step(5);
			long.now += 1_000;
			if (steps % 3 === 0) long.core = new VaultCore(long.sql, { conns: () => [], now: () => long.now });
		}
		expect(long.core.files.repeats.nextDue()).toBeNull();
		expect(steps).toBeGreaterThan(2);
		expect([seed, long.lines()]).toEqual([seed, short.lines()]);
	}
	expect(dropped).toBeGreaterThan(200);
}, 120_000);

describe('one file changed all day', () => {
	const change = (v: Vault, times: number, id = v.made[0]) => {
		for (let i = 0; i < times; i++) expect(v.put(v.agent, v.path(id), `text ${v.core.files.head()}`, id).ok).toBe(true);
	};
	const vault = (whole = false) => {
		const v = new Vault(whole);
		expect(v.put(v.agent, 'A/data.bin', 'first').ok).toBe(true);
		v.now += 60_000;
		return v;
	};

	test('has one line, and the numbers go on', () => {
		const v = vault();
		const at = v.core.files.head();
		change(v, 200);
		expect(v.lines().filter((l) => l.file === 0)).toEqual([{ seq: v.core.files.head(), action: 'put', path: 'A/data.bin', person: null, file: 0 }]);
		expect(v.core.files.head()).toBeGreaterThanOrEqual(at + 200);
		const { entries, more } = v.call<LogPage>('changes', v.ada, 0);
		expect([entries.length, more]).toEqual([1, false]);
	});

	test('no two lines ever have the same number, also when the newest one is replaced', () => {
		const v = vault();
		const seen: number[] = [];
		for (let i = 0; i < 20; i++) {
			change(v, 1);
			seen.push(v.core.files.head());
		}
		expect(new Set(seen).size).toBe(seen.length);
	});

	test("a plugin's code files keep each line, as they are put in place together", () => {
		const v = new Vault();
		const names = ['main.js', 'manifest.json', 'styles.css'].map((name) => `.obsidian/plugins/tasks/${name}`);
		for (const path of names) expect(v.put(v.ada, path, path).ok).toBe(true);
		for (const id of v.made.slice(0, 2)) expect(v.put(v.ada, v.path(id), `new ${id}`, id).ok).toBe(true);
		expect(v.lines().flatMap((l) => (l.file < 0 ? [] : [l.path]))).toEqual([...names, ...names.slice(0, 2)]);
	});

	/** A log of so many lines from before, all of one file. */
	const older = (lines: number) => {
		const v = vault(true);
		v.sql.tx(() => {
			for (let i = 0; i < lines; i++) v.sql.run("INSERT INTO log (file_id, action, path, at) VALUES (?, 'put', 'A/data.bin', 0)", v.made[0]);
		});
		// On a larger plan than the free one.
		v.wrote(400_000, 1);
		v.update();
		return v;
	};

	test('after an update, a change asks for as little with a long log behind it as with a short one', () => {
		const cost = (lines: number) => {
			const v = older(lines);
			return v.asked(() => change(v, 1));
		};
		expect(cost(20_000)).toBe(cost(100));
	});

	test('a log of 20,000 lines is gone through in steps, each of them small, and then the vault is done with it', () => {
		const v = older(20_000);
		const asked: number[] = [];
		const lines = () => v.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM log')[0].n;
		let left = lines();
		while (v.core.files.repeats.nextDue() !== null) {
			asked.push(v.asked(() => v.core.tidy()));
			expect(left - lines()).toBeLessThanOrEqual(2_500);
			left = lines();
			// Nothing more until a moment later: requests come between.
			expect(v.asked(() => v.core.tidy())).toBe(0);
			v.now += 1_000;
		}
		expect(Math.max(...asked)).toBeLessThan(3_000);
		expect(asked.length).toBeLessThan(15);
		expect(v.lines().filter((l) => l.file === 0)).toHaveLength(1);
		// Nor is there anything to do after a restart.
		v.restart();
		expect(v.core.files.repeats.nextDue()).toBeNull();
	});

	test('a new vault has nothing to go through', () => {
		const v = new Vault();
		change(v, 0);
		expect(v.core.files.repeats.nextDue()).toBeNull();
	});

	test('none of its questions reads through the log', () => {
		const v = older(3_000);
		const sql = v.sql as unknown as { all: (q: string, ...p: unknown[]) => unknown[]; run: (q: string, ...p: unknown[]) => unknown };
		const seen = new Map<string, unknown[]>();
		const { all, run } = sql;
		sql.all = (q, ...p) => (seen.set(q, p), all(q, ...p));
		sql.run = (q, ...p) => (seen.set(q, p), run(q, ...p));
		const core = new VaultCore(v.sql, { conns: () => [], now: () => v.now });
		seen.clear();
		core.tidy();
		core.files.repeats.written(v.made[0]);
		sql.all = all;
		sql.run = run;
		const ofLog = [...seen].filter(([q]) => /FROM log\b/.test(q));
		expect(ofLog.length).toBeGreaterThanOrEqual(3);
		for (const [q, p] of ofLog)
			for (const { detail } of all(`EXPLAIN QUERY PLAN ${q}`, ...p) as { detail: string }[]) {
				expect(detail).not.toMatch(/^SCAN/);
				// The newest lines of a file are read, not all of them to be put in order.
				if (q.includes('LIMIT')) expect(detail).not.toContain('TEMP B-TREE');
			}
	});
});
