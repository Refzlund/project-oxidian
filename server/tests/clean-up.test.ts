import { afterEach, describe, expect, test } from 'bun:test';
import { SyncError, type CommitOp, type CommitResult, type Principal } from '@oxidian/protocol';
import { CleanUp } from '../src/core/clean-up';
import { callCore, type RpcMethod } from '../src/core/rpc';
import { VaultCore } from '../src/core/vault';
import { storeChunk } from '../src/http/store-chunk';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';
import { online, randomBytes, World } from './harness';

/** The clean-up goes in rounds until nothing is due (src/core/clean-up.ts), and never takes content that is used, or that is just being sent. */

const DAY = 86_400_000;

/** A vault with nobody but Ada. */
function vault(start = 1_800_000_000_000) {
	const sql = bunSql();
	const v = { now: start, sql, core: null as unknown as VaultCore, ada: null as unknown as Principal, restart: () => {} };
	v.restart = () => void (v.core = new VaultCore(sql, { conns: () => [], now: () => v.now }));
	v.restart();
	const { personId, deviceId } = v.core.setup('Ada', 'Laptop', 'A', 'v');
	v.ada = { vault: 'v', person: personId, device: deviceId };
	// (What a new vault still works out by itself is done with.)
	for (let i = 0; i < 3; i++) v.core.tick();
	v.core.nextDue();
	return v;
}
const put = (path: string, chunk: string, had?: { fileId: string; version: number }) =>
	({ op: 'put', path, base: had?.version ?? null, ...(had ? { fileId: had.fileId } : {}), hash: `file of ${chunk}`, size: 1, mtime: 1, chunks: [{ hash: chunk, size: 1 }] }) as CommitOp;
const used = (v: { sql: ReturnType<typeof bunSql> }) => new Set(v.sql.all<{ hash: string }>('SELECT hash FROM file_chunks').map((r) => r.hash));

describe('content sent again while it is being deleted', () => {
	/** Time that only passes as the test says, with what happens in it in order. */
	class Time {
		now = 1_800_000_000_000;
		private readonly due: { at: number; go: () => void }[] = [];
		after = (ms: number) => new Promise<void>((go) => void this.due.push({ at: this.now + ms, go }));
		async run(until: number, check: () => void): Promise<void> {
			for (;;) {
				// (What the last one set off gets as far as it goes.)
				await new Promise((done) => setImmediate(done));
				check();
				const next = this.due.sort((a, b) => a.at - b.at)[0];
				if (!next || next.at > until) return;
				this.due.shift();
				this.now = Math.max(this.now, next.at);
				next.go();
			}
		}
	}
	function random(seed: number): (below: number) => number {
		let s = seed;
		return (below) => ((s = (s * 1664525 + 1013904223) >>> 0), Math.floor((s / 2 ** 32) * below));
	}

	/** How a chunk was stored before: the vault was asked, and nothing kept a deletion under way from coming after it. */
	const asBefore: typeof storeChunk = async (platform, vaultId, call, p, { hash, bytes }) => {
		if (!((await call('missing', p, [hash])) as string[]).length) return;
		await platform.blobs.put(`${vaultId}/${hash}`, bytes);
		await call('chunkPresent', p, hash, bytes.length);
	};

	/**
	 * Three devices that keep saving files with one of five contents, and a clean-up all the while. Every request takes a moment on its
	 * way there and back, and storage does what it's asked at some point in between. Some deletions fail, or are never confirmed.
	 * @returns the contents that a file had while storage lacked them, and how much was deleted
	 */
	async function days(seed: number, store: typeof storeChunk): Promise<{ lost: string[]; deleted: number; saved: number }> {
		const pick = random(seed);
		const time = new Time();
		const v = vault(time.now);
		const core = new VaultCore(v.sql, { conns: () => [], now: () => time.now });
		// A day is 400 ms here, and a version is kept for 200: longer than it takes to send a file, as they are really.
		const cleanUp = new CleanUp(v.sql, () => time.now, core.meter, { versionMs: 200, chunkMs: 400 });
		Object.assign(core, { cleanUp });
		const storage = new Set<string>();
		const lost = new Set<string>();
		let deleted = 0;
		let saved = 0;
		const way = () => time.after(1 + pick(15));
		const call = async (method: RpcMethod, ...args: unknown[]) => {
			await way();
			const reply = callCore(core, method, structuredClone(args));
			await way();
			if (!reply.ok) throw new SyncError(reply.code);
			return reply.value;
		};
		const blobs = {
			put: async (key: string) => {
				await way();
				storage.add(key);
				await way();
			}
		} as unknown as Parameters<typeof storeChunk>[0]['blobs'];

		const device = async (n: number) => {
			let file: { fileId: string; version: number } | undefined;
			for (let i = 0; i < 25; i++) {
				await time.after(pick(300));
				const chunk = `content ${pick(5)}`;
				try {
					if (((await call('missing', v.ada, [chunk])) as string[]).length) await store({ blobs }, 'v', call, v.ada, { hash: chunk, bytes: new Uint8Array(1) }, () => time.after(20));
					const [result] = (await call('commit', v.ada, [put(`${n}.bin`, chunk, file)])) as CommitResult[];
					if (result.ok) [file, saved] = [result, saved + 1];
				} catch (e) {
					// RECOVER: still being deleted: the device tries again later, as it does really.
					if (!(e instanceof SyncError && e.code === 'server-error')) throw e;
				}
			}
		};
		const alarm = async () => {
			for (let i = 0; i < 200; i++) {
				await time.after(20 + pick(30));
				cleanUp.begin();
				const hashes = cleanUp.round(true);
				if (!hashes.length) continue;
				await way();
				const fate = pick(10);
				if (fate === 0) continue;
				for (const h of hashes) if (storage.delete(`v/${h}`)) deleted++;
				await way();
				if (fate > 1) cleanUp.deleted(hashes);
			}
		};
		void Promise.all([device(0), device(1), device(2), alarm()]);
		await time.run(time.now + 20_000, () => {
			for (const hash of used(v)) if (!storage.has(`v/${hash}`)) lost.add(hash);
		});
		return { lost: [...lost], deleted, saved };
	}

	test('is there whenever a file has it, in whatever order things reach storage', async () => {
		const all = { lost: [] as string[], deleted: 0, saved: 0 };
		for (let seed = 1; seed <= 25; seed++) {
			const { lost, deleted, saved } = await days(seed, storeChunk);
			all.lost.push(...lost.map((hash) => `${seed}: ${hash}`));
			all.deleted += deleted;
			all.saved += saved;
		}
		expect(all.lost).toEqual([]);
		expect(all.saved).toBeGreaterThan(1_200);
		expect(all.deleted).toBeGreaterThan(120);
	}, 60_000);

	// Whether the days above would show it at all.
	test('was not always, when nothing kept it from being put there too early', async () => {
		let lost = 0;
		for (let seed = 1; seed <= 60 && !lost; seed++) lost += (await days(seed, asBefore)).lost.length;
		expect(lost).toBeGreaterThan(0);
	}, 60_000);

	test('its deletion does not begin when somebody is about to send it who may not know that it is there', () => {
		const v = vault();
		const { agentId } = v.core.agentCreate(v.ada, { name: 'one', folders: [{ path: 'Site', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 90 }, 'key');
		const { person, device } = v.core.agentSignIn(agentId, 'key', { name: 'cloud' });
		const agent: Principal = { vault: 'v', person, device };
		v.core.chunkPresent(v.ada, 'c', 1);
		v.now += 2 * DAY;
		expect(v.core.collectGarbage()).toEqual([]);
		v.now += DAY + 1;
		// It would be picked now. The agent's machine is told that it's missing, and puts it into storage next.
		expect(v.core.missing(agent, ['c'], true)).toEqual(['c']);
		expect(v.core.collectGarbage()).toEqual([]);
		v.core.chunkPresent(agent, 'c', 1);
		v.now += DAY - 60_000;
		expect(v.core.collectGarbage()).toEqual([]);
		expect(v.core.commit(agent, [put('Site/a.bin', 'c')])[0].ok).toBe(true);
	});

	test('nor may it be put there while the object stops between handing it out and the answer, again and again', () => {
		const v = vault();
		v.core.chunkPresent(v.ada, 'c', 1);
		v.now += 2 * DAY;
		v.core.collectGarbage();
		v.now += DAY + 1;
		expect(v.core.collectGarbage()).toEqual(['c']);
		for (let i = 0; i < 2; i++) {
			v.restart();
			expect(callCore(v.core, 'missing', [v.ada, ['c'], true])).toEqual({ ok: false, code: 'server-error' });
			expect(v.core.commit(v.ada, [put('a.bin', 'c')])[0].ok).toBe(false);
			expect(v.core.nextDue()!).toBeGreaterThan(v.now);
			v.now += 60_001;
			expect(v.core.gcDue()).toBe(true);
			expect(v.core.collectGarbage()).toEqual(['c']);
		}
		v.core.chunksDeleted(['c']);
		expect(v.core.missing(v.ada, ['c'], true)).toEqual(['c']);
	});

	test('a commit that names it is refused, and it can be sent again once the deletion is over', () => {
		const v = vault();
		v.core.chunkPresent(v.ada, 'c', 1);
		v.now += 2 * DAY;
		expect(v.core.collectGarbage()).toEqual([]);
		v.now += DAY + 1;
		expect(v.core.collectGarbage()).toEqual(['c']);
		expect(v.core.commit(v.ada, [put('a.bin', 'c')])).toEqual([{ ok: false, code: 'missing-chunks', current: undefined }]);
		expect(callCore(v.core, 'missing', [v.ada, ['c'], true])).toEqual({ ok: false, code: 'server-error' });
		expect(v.core.missing(v.ada, ['c'])).toEqual(['c']);
		v.core.chunksDeleted(['c']);
		expect(v.core.missing(v.ada, ['c'], true)).toEqual(['c']);
		v.core.chunkPresent(v.ada, 'c', 1);
		expect(v.core.commit(v.ada, [put('a.bin', 'c')])[0].ok).toBe(true);
	});
});

describe('over the network', () => {
	let world: World;
	afterEach(() => world?.stop());

	test('a device that sends it meanwhile waits for the deletion, and the file is whole', async () => {
		world = new World();
		const laptop = await world.setup('Ada');
		await online(laptop);
		const bytes = randomBytes(1_000, 7);
		laptop.fs.put('first.bin', bytes);
		await world.settle(2);
		const [{ hash }] = (await laptop.engine.api.snapshot()).files[0].chunks!;
		const core = world.server.core(world.vault);
		const key = `${world.vault}/${hash}`;
		// As a round of the clean-up leaves it that has just asked storage to delete it.
		core['sql'].run('DELETE FROM file_chunks WHERE hash = ?', hash);
		core['sql'].run('INSERT INTO gc_pending (hash) VALUES (?)', hash);
		const { blobs } = world.server;
		const order: string[] = [];
		const set = blobs.set.bind(blobs);
		blobs.set = (at, value) => (order.push('put'), set(at, value));
		laptop.fs.put('second.bin', bytes);
		const sent = laptop.engine.syncNow();
		await Bun.sleep(400);
		order.push('deleted');
		blobs.delete(key);
		core.chunksDeleted([hash]);
		await sent;
		await world.settle(2);
		expect(order).toEqual(['deleted', 'put']);
		expect(blobs.get(key)).toEqual(bytes);
		expect((await laptop.engine.api.snapshot()).files.map((f) => f.path).sort()).toEqual(['first.bin', 'second.bin']);
	});
});

describe('rounds', () => {
	/** So many versions of one file, each with content of its own, replaced this long ago. The newest is the file's. On a larger plan than the free one. */
	function rewritten(count: number, agoMs: number) {
		const v = vault();
		v.core.chunkPresent(v.ada, 'now', 1);
		const [file] = v.core.commit(v.ada, [put('data.bin', 'now')]) as { fileId: string }[];
		v.sql.tx(() => {
			for (let n = 0; n < count; n++) {
				const version = 1_000_000 + n;
				v.sql.run('INSERT INTO blob_versions (file_id, version, hash, size, mtime, created, replaced) VALUES (?, ?, ?, 1, 1, 0, ?)', file.fileId, version, `v${n}`, v.now - agoMs + n);
				v.sql.run('INSERT INTO file_chunks (file_id, version, ord, hash, size) VALUES (?, ?, 0, ?, 1)', file.fileId, version, `c${n}`);
				v.sql.run('INSERT INTO chunks (hash, size, created, offered) VALUES (?, 1, 0, 0)', `c${n}`);
			}
			v.sql.run('INSERT INTO meter (hour, requests, messages, writes) VALUES (?, 0, 0, 400000)', (Math.floor(v.now / DAY) - 1) * DAY);
		});
		v.restart();
		return v;
	}
	const count = (v: { sql: ReturnType<typeof bunSql> }, table: string) => v.sql.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0].n;
	/** What the Durable Object's alarm does with the clean-up, each time it is due, until it's a while off. */
	function alarms(v: ReturnType<typeof vault>, each: (deleted: string[]) => void = () => {}) {
		let rounds = 0;
		let asked = 0;
		while (v.core.gcDue()) {
			v.core.tick();
			v.core.tidy();
			const before = v.core.meter.asked;
			const hashes = v.core.collectGarbage();
			expect(hashes.length).toBeLessThanOrEqual(1_000);
			asked = Math.max(asked, v.core.meter.asked - before);
			v.core.chunksDeleted(hashes);
			each(hashes);
			rounds++;
			const next = v.core.nextDue()!;
			expect(next).toBeGreaterThan(v.now);
			if (next < v.now + DAY / 2) v.now = next;
		}
		return { rounds, asked };
	}

	test('go on until nothing is due, however much a day made, and take nothing that is used', () => {
		const v = rewritten(12_500, 31 * DAY);
		// The same content in a version that goes and in a file that stays.
		v.core.chunkPresent(v.ada, 'shared', 1);
		expect(v.core.commit(v.ada, [put('kept.bin', 'shared')])[0].ok).toBe(true);
		const [{ file_id, version }] = v.sql.all<{ file_id: string; version: number }>("SELECT file_id, version FROM file_chunks WHERE hash = 'c5'");
		v.sql.run("INSERT INTO file_chunks (file_id, version, ord, hash, size) VALUES (?, ?, 1, 'shared', 1)", file_id, version);
		v.now += DAY;
		const started = v.now;
		const first = alarms(v);
		// The versions are gone; what they held is kept for a day, as somebody may be about to send it again.
		expect([count(v, 'blob_versions'), count(v, 'chunks')]).toEqual([2, 12_502]);
		expect(first.rounds).toBeLessThan(20);
		v.now += DAY + 60_000;
		const gone: string[] = [];
		const second = alarms(v, (hashes) => gone.push(...hashes));
		expect(gone.length).toBe(12_500);
		expect(v.sql.all<{ hash: string }>('SELECT hash FROM chunks ORDER BY hash').map((r) => r.hash)).toEqual(['now', 'shared']);
		expect([count(v, 'gc_pending'), v.core.cleanUp.underWay()]).toEqual([0, false]);
		// Small ones, a moment apart, and all in a few minutes.
		expect(second.rounds).toBeLessThan(20);
		expect(Math.max(first.asked, second.asked)).toBeLessThan(10_000);
		expect(v.now - started).toBeLessThan(DAY + 5 * 60_000);
		expect(v.core.nextDue()! - v.now).toBeGreaterThan(DAY / 2);
	});

	test('a restart in between loses nothing, and a deletion that was not confirmed is tried again after a minute, not at once', () => {
		const v = rewritten(2_500, 31 * DAY);
		v.now += DAY;
		alarms(v);
		v.now += DAY + 60_000;
		expect(v.core.gcDue()).toBe(true);
		const [first] = [v.core.collectGarbage()];
		expect(first).toHaveLength(1_000);
		v.restart();
		v.core.tick();
		expect(v.core.nextDue()).toBe(v.now + 60_000);
		expect(v.core.gcDue()).toBe(false);
		v.now += 60_000;
		expect(v.core.collectGarbage()).toEqual(first);
		v.core.chunksDeleted(first);
		v.now += 2_000;
		alarms(v);
		expect(count(v, 'chunks')).toBe(1);
	});

	test('content that was sent and never used goes too', () => {
		const v = vault();
		v.core.chunkPresent(v.ada, 'half a file', 1);
		for (let day = 0; day < 3; day++) {
			v.now += DAY + 60_000;
			alarms(v);
		}
		expect(count(v, 'chunks')).toBe(0);
	});

	test('no round reads through what there is to find what is due', () => {
		const v = rewritten(50, 31 * DAY);
		const sql = v.sql as unknown as { all: (q: string, ...p: unknown[]) => unknown[] };
		const { all } = sql;
		const seen = new Map<string, unknown[]>();
		sql.all = (q, ...p) => (seen.set(q, p), all(q, ...p));
		const core = new VaultCore(v.sql, { conns: () => [], now: () => v.now });
		seen.clear();
		core.cleanUp.begin();
		core.cleanUp.round(true);
		sql.all = all;
		const plans = [...seen].filter(([q]) => /FROM (chunks|blob_versions|file_chunks)\b/.test(q)).map(([q, p]) => (all(`EXPLAIN QUERY PLAN ${q}`, ...p) as { detail: string }[]).map((r) => r.detail).join('; '));
		expect(plans.length).toBeGreaterThanOrEqual(4);
		for (const plan of plans) expect(plan).not.toMatch(/SCAN (chunks|blob_versions|file_chunks|fc)/);
		expect(plans.join('\n')).toContain('chunks_unused');
	});
});

describe('the first round of a day, in a vault that may be on the free plan', () => {
	/** So many versions of a file of twenty pieces, all due, each with one piece of its own. The other nineteen the file still has. */
	function due(count: number) {
		const v = vault();
		v.core.chunkPresent(v.ada, 'now', 1);
		const [file] = v.core.commit(v.ada, [put('data.bin', 'now')]) as { fileId: string; version: number }[];
		const pieces = (version: number, own: string[]) => {
			for (const [ord, hash] of [...own, ...Array.from({ length: 19 }, (_, n) => `same ${n}`)].entries())
				v.sql.run('INSERT OR IGNORE INTO file_chunks (file_id, version, ord, hash, size) VALUES (?, ?, ?, ?, 1)', file.fileId, version, ord, hash);
		};
		v.sql.tx(() => {
			pieces(file.version, ['now']);
			for (let n = 0; n < 19; n++) v.sql.run('INSERT INTO chunks (hash, size, created, offered) VALUES (?, 1, 0, 0)', `same ${n}`);
			for (let n = 0; n < count; n++) {
				v.sql.run('INSERT INTO blob_versions (file_id, version, hash, size, mtime, created, replaced) VALUES (?, ?, ?, 20, 1, 0, ?)', file.fileId, 1_000_000 + n, `v${n}`, v.now - 31 * DAY + n);
				v.sql.run('INSERT INTO chunks (hash, size, created, offered) VALUES (?, 1, 0, 0)', `own ${n}`);
				pieces(1_000_000 + n, [`own ${n}`]);
			}
		});
		v.now += DAY + 1;
		return v;
	}
	const versions = (v: ReturnType<typeof vault>) => v.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM blob_versions')[0].n;
	const file = (v: ReturnType<typeof vault>) => v.sql.all('SELECT 1 FROM file_chunks fc JOIN chunks c ON c.hash = fc.hash JOIN files f ON f.file_id = fc.file_id AND f.version = fc.version').length;

	test('lets go of every version that is due, on a day that has nothing left for more', () => {
		const v = due(600);
		v.core.meter.request();
		v.core.meter.write(90_000);
		expect(v.core.gcDue()).toBe(true);
		v.core.chunksDeleted(v.core.collectGarbage());
		expect([versions(v), file(v)]).toEqual([1, 20]);
	});

	test('takes no more than half of a free day, however much is due at once, and goes on the next day', () => {
		const v = due(5_000);
		const left: number[] = [];
		for (let day = 0; day < 3; day++) {
			expect(v.core.gcDue()).toBe(true);
			const before = v.core.meter.today().written;
			v.core.chunksDeleted(v.core.collectGarbage());
			expect(v.core.meter.today().written - before).toBeLessThan(55_000);
			left.push(versions(v));
			v.now += DAY + 1;
		}
		expect(left[0]).toBeGreaterThan(2_000);
		expect(left[0]).toBeLessThan(3_500);
		expect([left[2], file(v)]).toEqual([1, 20]);
	});

	test('texts of notes and what is known of deleted files count among those rows, and what does not fit goes on the next days', () => {
		const v = due(1_000);
		const old = v.now - 31 * DAY;
		const count = (table: string) => v.sql.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0].n;
		v.sql.tx(() => {
			for (let n = 0; n < 30_000; n++) {
				v.sql.run('INSERT INTO note_versions (file_id, n, created, size, by_person, parts) VALUES (?, 1, ?, 1, NULL, 1)', `note ${n}`, old + n);
				v.sql.run("INSERT INTO note_version_parts (file_id, n, part, data) VALUES (?, 1, 0, x'31')", `note ${n}`);
			}
			v.sql.run("INSERT INTO note_versions (file_id, n, created, size, by_person, parts) VALUES ('young', 1, ?, 1, NULL, 1)", v.now - 28 * DAY);
			for (const [n, at] of [...Array.from({ length: 20_000 }, () => old), v.now - 28 * DAY].entries())
				v.sql.run("INSERT INTO left_closed (person, hash, name_key, file_id, path, path_key, size, kept, words, at) VALUES (?, 'h', 'n', ?, 'p', 'p', 1, '[]', '[]', ?)", v.ada.person, `f${n}`, at);
		});
		const left: number[][] = [];
		for (let day = 0; day < 4; day++) {
			const before = v.core.meter.today().written;
			v.core.chunksDeleted(v.core.collectGarbage());
			// (And a thousand pieces, which go in any case.)
			expect(v.core.meter.today().written - before).toBeLessThan(60_000);
			left.push([count('left_closed'), count('note_versions'), versions(v)]);
			v.now += DAY + 1;
		}
		expect(left[0][0]).toBeGreaterThan(5_000);
		expect(left[0][1]).toBeGreaterThan(1_000);
		// (The young ones stay, until they are thirty days old too.)
		expect([left.at(-1), file(v)]).toEqual([[0, 0, 1], 20]);
	});

	test('so does what was written down of files that came, thousands in one day', () => {
		const v = due(0);
		v.sql.tx(() => {
			for (let n = 0; n < 40_000; n++) v.sql.run("INSERT INTO came_from (file_id, person, hash, name_key, was, at) VALUES (?, ?, 'h', 'n', 0, 0)", `f${n}`, v.ada.person);
		});
		const left: number[] = [];
		for (let day = 0; day < 6; day++) {
			const before = v.core.meter.today().written;
			v.core.chunksDeleted(v.core.collectGarbage());
			expect(v.core.meter.today().written - before).toBeLessThan(55_000);
			left.push(v.sql.all('SELECT 1 FROM came_from').length);
			v.now += DAY + 1;
		}
		expect(left[0]).toBeGreaterThan(10_000);
		expect(left.at(-1)).toBe(0);
	});

	/** Two days ago the vault wrote this many rows. */
	function wrote(v: ReturnType<typeof vault>, rows: number): void {
		v.sql.run('INSERT OR REPLACE INTO meter (hour, requests, messages, writes) VALUES (?, 0, 0, ?)', (Math.floor(v.now / DAY) - 2) * DAY, rows);
		v.restart();
		expect(v.core.meter.spareFrom()).toBeGreaterThan(v.now);
	}

	for (const rows of [180_000, 180_001])
		test(`takes up to 60% of the busiest day where that was more, so that it keeps up with what such days leave (${rows})`, () => {
			// (More than half of that day.)
			const v = due(4_700);
			wrote(v, rows);
			v.core.chunksDeleted(v.core.collectGarbage());
			expect([versions(v), file(v)]).toEqual([1, 20]);
		});

	test('leaves room in a free day also where the busiest day was a whole one', () => {
		const v = due(5_000);
		wrote(v, 100_001);
		const before = v.core.meter.today().written;
		v.core.chunksDeleted(v.core.collectGarbage());
		expect(v.core.meter.today().written - before).toBeLessThan(65_000);
		expect(versions(v)).toBeGreaterThan(2_000);
	});
});

describe('on the free plan, with pieces left over from when only a thousand a day went', () => {
	const FREE_DAY = 100_000;
	/**
	 * A day (UTC) in which somebody asks something every five minutes, and nothing else, with the Durable Object's alarms in between. The
	 * day's clean-up is due just after midnight.
	 * @param sleeps - the object sleeps between two requests, as it does when nothing keeps it awake
	 * @returns the rows written that day, and the pieces left
	 */
	function day(sleeps: boolean, left: number): { written: number; pieces: number } {
		const midnight = Math.floor(1_800_000_000_000 / DAY) * DAY;
		const v = vault(midnight + 60_000);
		v.sql.tx(() => {
			for (let n = 0; n < left; n++) v.sql.run('INSERT INTO chunks (hash, size, created, offered, unused_since) VALUES (?, 1, 0, 0, 0)', `c${n}`);
		});
		v.now = midnight + DAY + 120_000;
		let written = 0;
		const raw = v.sql as unknown as { run: (q: string, ...p: unknown[]) => number };
		const { run } = raw;
		raw.run = (q, ...p) => {
			const rows = run(q, ...p);
			written += rows;
			return rows;
		};
		v.restart();
		while (v.now < midnight + 2 * DAY) {
			if (sleeps) v.restart();
			expect(callCore(v.core, 'device', [v.ada]).ok).toBe(true);
			const next = v.now + 5 * 60_000;
			for (let due = v.core.nextDue(); due !== null && due < next; due = v.core.nextDue()) {
				v.now = Math.max(v.now, due);
				v.core.meter.request();
				v.core.tick();
				v.core.tidy();
				if (v.core.gcDue()) v.core.chunksDeleted(v.core.collectGarbage());
			}
			v.now = next;
		}
		return { written, pieces: v.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM chunks')[0].n };
	}

	for (const sleeps of [true, false])
		test(`they go in the evenings, and the day keeps room for what people write${sleeps ? ', though the object sleeps between requests' : ''}`, () => {
			const { written, pieces } = day(sleeps, 45_000);
			// (The local database counts a row as one, Cloudflare each of its index entries too: there fewer pieces go, for as many rows.)
			expect(written).toBeLessThan(0.7 * FREE_DAY);
			expect(pieces).toBeLessThan(30_000);
		}, 60_000);

	test('a day with little to do is done at once', () => {
		const { written, pieces } = day(true, 500);
		expect(written).toBeLessThan(5_000);
		expect(pieces).toBe(0);
	}, 60_000);

	test('the day’s first round goes in any case, whatever was written already', () => {
		const v = vault();
		v.sql.tx(() => {
			for (let n = 0; n < 1_500; n++) v.sql.run('INSERT INTO chunks (hash, size, created, offered, unused_since) VALUES (?, 1, 0, 0, 0)', `c${n}`);
		});
		v.now += DAY + 1;
		v.core.meter.request();
		v.core.meter.write(90_000);
		expect(v.core.gcDue()).toBe(true);
		const hashes = v.core.collectGarbage();
		expect(hashes).toHaveLength(1_000);
		v.core.chunksDeleted(hashes);
		expect(v.core.gcDue()).toBe(false);
		expect(v.core.cleanUp.nextDue()! % DAY).toBe(22 * 3_600_000);
	});
});

describe('the update that brings the index of unused pieces (step 44)', () => {
	/** A vault as an older server left it, with so many unused pieces, just before the update. */
	function before(left: number) {
		const v = vault(Math.floor(1_800_000_000_000 / DAY) * DAY + 60_000);
		v.sql.db.run('DROP INDEX chunks_unused');
		v.sql.run('DELETE FROM _migrations WHERE n = 44');
		v.sql.run("DELETE FROM meta WHERE key = 'steps_rows'");
		v.sql.tx(() => {
			for (let n = 0; n < left; n++) v.sql.run('INSERT INTO chunks (hash, size, created, offered, unused_since) VALUES (?, 1, 0, 0, 0)', `c${n}`);
		});
		return v;
	}
	const hasIndex = (v: ReturnType<typeof vault>) => v.sql.all("SELECT 1 FROM sqlite_master WHERE name = 'chunks_unused'").length === 1;
	const pieces = (v: ReturnType<typeof vault>) => v.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM chunks')[0].n;

	test('makes it at once where few are left over', () => {
		const v = before(10_000);
		v.restart();
		expect(hasIndex(v)).toBe(true);
	});

	test('and not where that would take a whole free day: the clean-up makes it once they are gone', () => {
		const v = before(60_000);
		v.restart();
		expect(hasIndex(v)).toBe(false);
		let days = 0;
		for (; days < 12 && !(hasIndex(v) && !pieces(v)); days++) {
			const end = (Math.floor(v.now / DAY) + 1) * DAY;
			for (let due = v.core.nextDue()!; due < end; due = v.core.nextDue()!) {
				v.now = Math.max(v.now + 1, due);
				v.core.tick();
				v.core.tidy();
				if (v.core.gcDue()) v.core.chunksDeleted(v.core.collectGarbage());
			}
			expect(v.core.meter.today().written).toBeLessThan(75_000);
			// (Not while there are many.)
			if (pieces(v) > 20_000) expect(hasIndex(v)).toBe(false);
			v.now = end;
		}
		expect([hasIndex(v), pieces(v)]).toEqual([true, 0]);
		expect(days).toBeGreaterThan(1);
	}, 60_000);

	/** The update, on a platform that says the index took so many rows, as Cloudflare does. */
	function updated(rows: number) {
		const v = before(5);
		const { run } = v.sql;
		v.sql.run = (query, ...params) => (query.startsWith('CREATE INDEX IF NOT EXISTS chunks_unused') ? (run(query, ...params), rows) : run(query, ...params));
		v.restart();
		expect(hasIndex(v)).toBe(true);
		const evening = Math.floor(v.now / DAY) * DAY + 23 * 3_600_000;
		return { v, evening };
	}

	test('the rows it took are not spared a second time that day, nor after a restart, and are forgotten the next', () => {
		const { v, evening } = updated(40_000);
		v.now = evening;
		for (let i = 0; i < 2; i++) {
			expect(v.core.meter.spare()).toBeGreaterThan(29_000);
			expect(v.core.meter.spare()).toBeLessThanOrEqual(30_000);
			v.restart();
		}
		v.now += DAY;
		expect(v.core.meter.spare()).toBeGreaterThan(69_000);
		expect(v.core.meter.today().most).toBeLessThan(1_000);
	});

	test('however many they are, they do not make a server on the free plan look like one on a larger', () => {
		const { v, evening } = updated(250_000);
		for (const [now, most] of [[v.now, 0], [evening, 0], [evening + DAY, 70_000], [evening + 2 * DAY, 70_000]]) {
			v.now = now;
			v.restart();
			expect(v.core.meter.spare()).toBeLessThanOrEqual(most);
		}
	});
});

describe('what is kept for thirty days', () => {
	const MINUTE = 60_000;
	/** Ada, Basia, and an agent of Ada's. */
	function three() {
		const v = vault();
		const basia = v.core.claim(v.core.invite(v.ada, 'person'), 'Basia', 'Basia', 'B');
		const { agentId } = v.core.agentCreate(v.ada, { name: 'one', folders: [{ path: 'Site', level: 'edit' }], includePrivate: false, hidden: [], hiddenExact: false, days: 90 }, 'key');
		const { person, device } = v.core.agentSignIn(agentId, 'key', { name: 'cloud' });
		const who = { ada: v.ada, basia: { vault: 'v', person: basia.personId, device: basia.deviceId } as Principal, agent: { vault: 'v', person, device } as Principal };
		const commit = (by: Principal, op: CommitOp) => {
			const [result] = v.core.commit(by, [op], [], null, false, true);
			if (!result.ok) throw new Error(result.code);
			return result;
		};
		const save = (by: Principal, path: string, holds: string, had?: { fileId: string; version: number }) => {
			v.core.chunkPresent(by, holds, holds.length);
			return commit(by, { op: 'put', path, base: had?.version ?? null, ...(had && { fileId: had.fileId }), hash: holds, size: holds.length, mtime: 1, chunks: [{ hash: holds, size: holds.length }] });
		};
		const text = (n: number) => `the numbers of this week, as they are for the ${n}th time`;
		/** Ada's file, and the agent writes it anew every ten seconds. */
		const rewritten = () => {
			let file = save(who.ada, 'Site/data.csv', text(0));
			// (A new file goes to nobody else in its first moments.)
			v.now += 2 * MINUTE;
			v.core.tick();
			for (let n = 1; n < 40; n++) {
				v.now += 10_000;
				file = save(who.agent, 'Site/data.csv', text(n), file);
			}
			return file;
		};
		const pass = (days: number) => {
			for (let day = 0; day < days; day++) {
				v.now += DAY;
				v.core.tick();
				for (; v.core.gcDue(); v.now += 2_000) v.core.chunksDeleted(v.core.collectGarbage());
			}
		};
		return { v, who, commit, save, text, rewritten, pass };
	}

	test('every version of a file, also of one that an agent rewrote and deleted itself', () => {
		const { v, who, commit, text, rewritten, pass } = three();
		const file = rewritten();
		commit(who.agent, { op: 'delete', fileId: file.fileId, base: file.version });
		pass(29);
		const { versions } = v.core.versions(who.ada, file.fileId);
		expect(versions.map(({ hash }) => hash).reverse()).toEqual(Array.from({ length: 40 }, (_, n) => text(n)));
		expect(versions.every(({ chunks }) => chunks.every(({ hash }) => v.core.canReadChunk(who.ada, hash)))).toBe(true);
		expect(v.core.deletedFiles(who.ada).map(({ path }) => path)).toEqual(['Site/data.csv']);
		pass(3);
		expect(v.core.versions(who.ada, file.fileId).versions).toEqual([]);
	});

	for (const days of [2, 29])
		test(`what a closed file held: it is known again under another name, ${days} days after it was deleted`, () => {
			const { v, who, commit, save, text, rewritten, pass } = three();
			const page = 'plum on Monday, and a walk by the sea\n';
			const file = rewritten();
			const note = commit(who.ada, { op: 'note', path: 'Site/1.md', update: noteOf(page), mtime: 1 });
			v.core.setPathSetting(who.ada, 'folder', 'Site', 'hidden');
			v.now += 60 * MINUTE;
			for (const { fileId, version } of [file, note]) commit(who.ada, { op: 'delete', fileId, base: version });
			pass(days);

			const again = [save(who.ada, 'Else/data.csv', text(39)), commit(who.ada, { op: 'note', path: 'Else/1.md', update: noteOf(page), mtime: 1 }), save(who.ada, 'Else/other.csv', 'something that was never in there, for everybody')];
			expect(again.map(({ fileId }) => v.core.sharing.leftClosed.waits(fileId, who.basia.person))).toEqual([true, true, null]);
			// The question about the empty Private folder reads what those two held as well (look-back.ts).
			expect(v.core.lookBack(who.ada).map(({ folder, now }) => [folder, now])).toEqual([['Site', 'Else']]);
			v.now += 60 * MINUTE;
			v.core.tick();
			expect(v.core.snapshot(who.basia).files.map(({ path }) => path).filter((path) => /data|1\.md/.test(path))).toEqual([]);
		});
});
