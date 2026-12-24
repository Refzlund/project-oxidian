import { describe, expect, test } from 'bun:test';
import type { CommitOp, Principal } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import type { Sql } from '../src/core/sql';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * On Cloudflare's free plan all vaults of an account may write 100,000 rows a day, and past that none of them can be used until midnight
 * (UTC). So what the vault tidies by itself only takes what the end of a day has left (`Meter.spare`, src/core/meter.ts).
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FREE_DAY = 100_000;
/** Midnight, UTC. */
const START = Math.floor(1_800_000_000_000 / DAY) * DAY;

/** A vault with a log from before it was kept short, and what it wrote on days before. */
class Older {
	now = START - HOUR;
	/** Rows written, as Cloudflare counts them: a line of the log that goes is two, as its entry in the index goes too. */
	written = 0;
	private readonly db = bunSql();
	private readonly sql: Sql = {
		...this.db,
		run: (query, ...params) => {
			const rows = (this.db.run(query, ...params) as number) * (query.startsWith('DELETE FROM log') ? 2 : 1);
			this.written += rows;
			return rows;
		}
	};
	core = this.boot();
	private readonly ada: Principal;

	constructor(lines: number, wrote: [daysAgo: number, rows: number][] = []) {
		const { personId, deviceId } = this.core.setup('Ada', 'Laptop', 'A', 'v');
		this.ada = { vault: 'v', person: personId, device: deviceId };
		const [made] = this.call<{ fileId: string }[]>('commit', this.ada, [this.put('chunk')]);
		this.db.tx(() => {
			for (let i = 0; i < lines; i++) this.db.run("INSERT INTO log (file_id, action, path, at) VALUES (?, 'put', 'data.json', 0)", made.fileId);
			this.db.run('DELETE FROM meter');
			for (const [daysAgo, rows] of wrote) this.db.run('INSERT INTO meter (hour, requests, messages, writes) VALUES (?, 0, 0, ?)', START - daysAgo * DAY + HOUR, rows);
			this.db.run('DELETE FROM _migrations WHERE n = 43');
		});
		this.now = START;
		this.sleep();
		this.written = 0;
	}
	private boot(): VaultCore {
		return new VaultCore(this.sql, { conns: () => [], now: () => this.now });
	}
	private put(chunk: string): CommitOp {
		this.call('chunkPresent', this.ada, chunk, 1);
		return { op: 'put', path: 'data.json', base: null, hash: chunk, size: 1, mtime: 1, chunks: [{ hash: chunk, size: 1 }] };
	}
	private call<T>(method: string, ...args: unknown[]): T {
		const reply = callCore(this.core, method, structuredClone(args));
		if (!reply.ok) throw new Error(`${method}: ${reply.code}`);
		return reply.value as T;
	}
	/** The object sleeps and wakes: nothing in memory, the same database. */
	sleep(): void {
		this.core = this.boot();
	}
	/** When tidying goes on; null: it is done. */
	due(): number | null {
		return this.core.files.repeats.nextDue();
	}
	lines(): number {
		return this.db.all<{ n: number }>("SELECT COUNT(*) AS n FROM log WHERE action = 'put'")[0].n;
	}

	/**
	 * A day on which people and agents make it write `own` rows, evenly, with its alarm.
	 * @param sleeps - the object sleeps after every step of its own, and whenever nobody asks anything
	 * @returns the rows written that day
	 */
	day(own: number, sleeps = false): number {
		this.written = 0;
		const midnight = this.now;
		for (let minute = 0; minute < DAY; minute += 10 * MINUTE) {
			const end = midnight + minute + 10 * MINUTE;
			const rows = Math.round(own / (6 * 24));
			this.core.meter.request();
			this.core.meter.write(rows);
			this.written += rows;
			for (;;) {
				// What the Durable Object does a moment after each request and alarm (do.vault.ts `saveCountsSoon`).
				if (this.core.countsUnsaved()) this.core.saveCounts();
				if (sleeps) this.sleep();
				const due = this.due();
				if (due === null || due >= end) break;
				this.now = Math.max(this.now, due);
				this.core.meter.request();
				this.core.tidy();
				// (After a sleep nothing says when the last step was.)
				if (sleeps) this.now += 1_000;
			}
			this.now = end;
		}
		return this.written;
	}
}

describe('on the free plan', () => {
	for (const sleeps of [false, true]) {
		const how = sleeps ? ', also when the object sleeps after each step' : '';

		test(`a vault that writes 70,000 rows on every day has room for them on the day after an update too${how}`, () => {
			const vault = new Older(60_000, [[1, 70_000], [2, 70_000], [3, 70_000]]);
			for (let day = 0; day < 2; day++) expect(vault.day(70_000, sleeps)).toBeLessThan(0.8 * FREE_DAY);
		});

		test(`one that writes little is done in a few evenings, none of which comes near the day’s end${how}`, () => {
			const vault = new Older(80_000);
			const days: number[] = [];
			while (vault.due() !== null && days.length < 10) days.push(vault.day(10_000, sleeps));
			expect(days.length).toBeLessThan(5);
			expect(vault.lines()).toBe(1);
			expect(Math.max(...days)).toBeLessThan(0.75 * FREE_DAY);
		});
	}

	test('nothing is tidied before the evening (UTC), and the alarm is set for then, not for every hour or for now', () => {
		const vault = new Older(80_000);
		vault.now = START + 9 * HOUR;
		expect(vault.due()).toBe(START + 22 * HOUR);
		vault.core.tidy();
		expect(vault.lines()).toBe(80_001);
		vault.now = START + 22 * HOUR;
		expect(vault.due()).toBe(vault.now);
		while (vault.due()! < START + DAY) {
			vault.core.tidy();
			vault.now = vault.due()!;
		}
		expect(vault.now).toBe(START + DAY + 22 * HOUR);
		expect(vault.written).toBeGreaterThan(0.6 * FREE_DAY);
		expect(vault.written).toBeLessThan(0.71 * FREE_DAY);
	});

	test('one that reached the day’s end, and a little past it, isn’t taken for one on a larger plan', () => {
		const vault = new Older(120_000, [[3, 100_400], [2, 101_000]]);
		expect(vault.day(20_000)).toBeLessThan(0.75 * FREE_DAY);
	});

	test('rows that a sleep would have forgotten are written down before it', () => {
		const vault = new Older(10);
		vault.core.meter.request();
		vault.core.saveCounts();
		expect(vault.core.countsUnsaved()).toBe(false);
		vault.core.meter.write(68_000);
		expect(vault.core.countsUnsaved()).toBe(true);
		vault.core.saveCounts();
		vault.sleep();
		vault.now = START + 23 * HOUR;
		expect(vault.due()).toBe(START + DAY + 22 * HOUR);
	});
});

describe('on a larger plan', () => {
	test('one that wrote several times a free day on a day before tidies at once, whatever the hour, and is done in minutes', () => {
		const vault = new Older(120_000, [[13, 210_000]]);
		while (vault.due() !== null) {
			vault.now = vault.due()!;
			vault.core.tidy();
		}
		expect(vault.lines()).toBe(1);
		expect(vault.now - START).toBeLessThan(5 * MINUTE);
	});

	test('one that never did before tidies as soon as it has written that much today', () => {
		const vault = new Older(5_000);
		vault.now = START + 5 * HOUR;
		vault.core.meter.write(150_000);
		expect(vault.due()).toBe(START + 22 * HOUR);
		vault.core.meter.write(51_000);
		expect(vault.due()).toBe(vault.now);
		vault.core.saveCounts();
		vault.sleep();
		expect(vault.due()).toBe(vault.now);
	});
});
