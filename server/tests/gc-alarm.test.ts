import { expect, test } from 'bun:test';
import { callCore } from '../src/core/rpc';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

const H = 3600_000;

/** What the Durable Object's alarm does: tick, the clean-up when due, then the next alarm. */
function alarm(core: VaultCore, deleted: boolean) {
	core.tick();
	const vault = core.gcDue() ? core.vaultId() : null;
	if (vault) {
		const hashes = core.collectGarbage();
		if (deleted) core.chunksDeleted(hashes);
	}
	return core.nextDue();
}

test('a vault whose id was never learned never leaves its alarm in the past', () => {
	let now = Date.now();
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => now });
	callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA']);
	expect(core.vaultId()).toBeNull();
	// The Durable Object asks for the next alarm after every call, setup included.
	core.nextDue();
	now += 25 * H;
	for (let i = 0; i < 3; i++) {
		const next = alarm(core, true);
		expect(next === null || next > now).toBe(true);
	}
});

test('setting up remembers the vault id; the daily clean-up then runs and the next is a day on', () => {
	let now = Date.now();
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => now });
	callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']);
	expect(core.vaultId()).toBe('home');
	expect(core.nextDue()).toBe(now + 24 * H);
	now += 25 * H;
	const next = alarm(core, true)!;
	expect(next).toBe(now + 24 * H);
});

test('deletions storage never confirmed are tried again within a minute, not a day later', () => {
	let now = Date.now();
	const core = new VaultCore(bunSql(), { conns: () => [], now: () => now });
	callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']);
	const sql = (core as unknown as { sql: { run(q: string, ...a: unknown[]): void } }).sql;
	// A chunk unused for over a day: the clean-up hands it out, and the platform stops before confirming.
	sql.run('INSERT INTO chunks (hash, size, created, unused_since, offered) VALUES (?, 1, 0, 0, 0)', 'a'.repeat(64));
	// The Durable Object asks for the next alarm after every call, setup included.
	core.nextDue();
	now += 25 * H;
	let next = alarm(core, false)!;
	expect(next).toBeGreaterThan(now);
	expect(next).toBeLessThanOrEqual(now + 60_000);
	now = next;
	expect(core.gcDue()).toBe(true);
	// This time storage confirms: back to the daily schedule.
	next = alarm(core, true)!;
	expect(next).toBeGreaterThan(now + 23 * H);
});
