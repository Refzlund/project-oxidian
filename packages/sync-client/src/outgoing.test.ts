import { expect, test } from 'bun:test';
import type { Claim } from '@oxidian/protocol';
import { Emitter } from './events';
import { MemoryFs } from './memory';
import { OutgoingGate } from './outgoing';
import type { Outgoing, Stat } from './ports';

/** A gate over an in-memory vault whose answers and clock the test sets. */
function gate(answer?: (path: string, stat: Stat) => Outgoing | Promise<Outgoing>) {
	const world = { now: 0, waits: 0, asked: 0, answer, told: [] as string[], refused: [] as string[] };
	const fs = new MemoryFs();
	const events = new Emitter();
	events.on('held-back', ({ path, why }) => world.told.push(`${path}: ${why}`));
	events.on('refused', ({ path, code, claim }) => world.refused.push(`${path}: ${code} ${claim?.machine}`));
	const ask = answer && (async (path: string, stat: Stat) => (world.asked++, world.answer!(path, stat)));
	const made = new OutgoingGate(ask, fs, events, { now: () => world.now, after: () => () => {} }, async (path) => fs.text(path)!, () => void world.waits++);
	const mayGo = async (path: string) => made.mayGo(path, (await fs.stat(path))!);
	return { world, fs, gate: made, mayGo };
}

const claim = (folder: string, more: Partial<Claim> = {}): Claim => ({ folder, agentId: 'a', name: 'Codex', color: '#000000', machine: 'cloud-1', mine: false, since: 1, until: 9, ...more });

test('without anyone to ask, everything goes and nothing is remembered', async () => {
	const t = gate();
	t.fs.put('a.md', 'a');
	expect(await t.mayGo('a.md')).toBe(true);
	expect(t.gate.list()).toEqual([]);
});

test('one yes stands for a content until it went or changed, so a second try isn’t refused as a second file', async () => {
	let sent = 0;
	const t = gate(() => (sent++ ? 'wait' : 'send'));
	t.fs.put('a.md', 'a');
	expect([await t.mayGo('a.md'), await t.mayGo('a.md')]).toEqual([true, true]);
	expect(t.world.asked).toBe(1);
	t.gate.went('a.md');
	expect(await t.mayGo('a.md')).toBe(false);

	const u = gate(() => 'send');
	u.fs.put('a.md', 'a');
	await u.mayGo('a.md');
	u.fs.put('a.md', 'longer');
	await u.mayGo('a.md');
	expect(u.world.asked).toBe(2);
});

test('a file written to while it was judged waits: what was judged isn’t what would go', async () => {
	const t = gate((path) => (t.fs.put(path, 'something else entirely'), 'send'));
	t.fs.put('a.md', 'a');
	expect(await t.mayGo('a.md')).toBe(false);
	expect(t.gate.list().map((h) => h.kind)).toEqual(['wait']);
	expect(t.world.waits).toBe(1);
});

test('a yes given before the file was read is no yes for what was written into it since', async () => {
	const t = gate(() => 'wait');
	t.fs.put('a.md', 'a');
	await t.mayGo('a.md');
	const judged = (await t.fs.stat('a.md'))!;
	t.world.answer = () => 'send';
	expect(await t.gate.stillWaits('a.md', judged)).toBe(false);
	t.fs.put('a.md', 'a secret since');
	expect(await t.gate.mayGo('a.md', judged)).toBe(false);
});

test('a refusal is told once per content, touched or not, and again for another reason or content', async () => {
	const t = gate(() => ({ refuse: 'no' }));
	t.fs.put('a.md', 'secret');
	await t.mayGo('a.md');
	await t.mayGo('a.md');
	t.fs.put('a.md', 'secret');
	await t.mayGo('a.md');
	expect(t.world.told).toEqual(['a.md: no']);
	t.fs.put('a.md', 'secret 2');
	await t.mayGo('a.md');
	t.world.answer = () => ({ refuse: 'too large' });
	await t.mayGo('a.md');
	expect(t.world.told).toEqual(['a.md: no', 'a.md: no', 'a.md: too large']);
	// Gone and made again: a file of its own.
	t.gate.begin(new Set());
	await t.mayGo('a.md');
	expect(t.world.told).toHaveLength(4);
});

test('a file that waits is asked about before it’s read, also in the next scan; one that doesn’t isn’t', async () => {
	const t = gate(() => 'wait');
	t.fs.put('log', 'line');
	const stat = (await t.fs.stat('log'))!;
	expect(await t.gate.stillWaits('log', stat)).toBe(false);
	expect(t.world.asked).toBe(0);
	await t.mayGo('log');
	t.gate.release('log');
	expect(await t.gate.stillWaits('log', stat)).toBe(true);
	t.gate.begin(new Set(['log']));
	expect(t.gate.list()).toEqual([]);
	expect(await t.gate.stillWaits('log', stat)).toBe(true);
	// The yes counts for the ask that follows.
	t.world.answer = () => 'send';
	expect(await t.gate.stillWaits('log', stat)).toBe(false);
	t.world.answer = () => 'wait';
	expect(await t.mayGo('log')).toBe(true);
});

test('a claimed folder holds its files, told once each, until it’s given back or believed too long', async () => {
	const t = gate(() => 'send');
	for (const p of ['Log/a.txt', 'Log/b.txt', 'Logs/c.txt']) t.fs.put(p, p);
	t.gate.refusedByClaim('Log/a.txt', claim('log'));
	expect([await t.mayGo('Log/a.txt'), await t.mayGo('Log/b.txt'), await t.mayGo('Logs/c.txt')]).toEqual([false, false, true]);
	expect(t.world.refused).toEqual(['Log/a.txt: claimed cloud-1', 'Log/b.txt: claimed cloud-1']);
	expect(t.gate.unclaimed()).toEqual([]);
	t.gate.setClaims([claim('Log', { mine: true })]);
	expect(t.gate.unclaimed()).toEqual(['Log/a.txt', 'Log/b.txt']);
	expect(await t.mayGo('Log/a.txt')).toBe(true);

	// Its own lane in there is no part of what is claimed.
	t.fs.put('Log/Lanes/mine x7Qa/b.txt', 'b');
	t.fs.put('Log/Lanes/other/b.txt', 'b');
	t.gate.setClaims([claim('Log', { lanes: ['Log/Lanes/mine x7Qa'] })]);
	expect([await t.mayGo('Log/Lanes/mine x7Qa/b.txt'), await t.mayGo('Log/Lanes/other/b.txt')]).toEqual([true, false]);
	expect(await t.mayGo('Log/b.txt')).toBe(false);
	t.world.now = 3 * 60_000;
	expect(await t.mayGo('Log/b.txt')).toBe(true);
});
