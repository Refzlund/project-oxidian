import { afterAll, expect, test } from 'bun:test';
import type { SyncProgress } from '@oxidian/sync-client';
import { online, randomBytes, snapshot, until, World } from './harness';

/**
 * A vault's first sync: everything already on the device goes up to the server, the status says how far it got,
 * and stopping part-way (closing Obsidian) loses nothing and redoes nothing.
 */
const world = new World();
afterAll(() => world.stop());

// More new files than one batch takes (`LIMITS.commitBatch`), so stopping part-way can come between two batches.
const NOTES = 320;
const PICTURES = 30;

test('the first sync uploads every file, reports progress, and resumes after a stop', async () => {
	// The second batch's first request waits until the test has stopped the engine, so the stop lands part-way
	// whatever the machine's speed.
	let commits = 0;
	let holding = false;
	let release = () => {};
	const gate = new Promise<void>((resolve) => (release = resolve));
	const held = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		if (url.endsWith('/commit')) commits++;
		else if (url.endsWith('/chunks/missing') && commits > 0 && !holding) {
			holding = true;
			await gate;
		}
		return fetch(input, init);
	}) as typeof fetch;
	const laptop = await world.setup('Arthur', { fetch: held });
	for (let i = 0; i < NOTES; i++) laptop.fs.put(`Notes/${i}.md`, `note ${i}\n`);
	for (let i = 0; i < PICTURES; i++) laptop.fs.put(`Pics/${i}.png`, randomBytes(40_000, i));

	const seen: SyncProgress[] = [];
	await online(laptop);
	// Stop part-way through, as closing Obsidian would.
	await until(() => {
		const p = laptop.engine.progress;
		seen.push(p);
		return p.uploaded.files >= 40;
	}, 20_000);
	const during = laptop.engine.progress;
	expect(during.connected).toBe(true);
	expect(during.state).toBe('syncing');
	expect(during.scan).toEqual({ done: expect.any(Number), total: NOTES + PICTURES, bytesDone: expect.any(Number), bytesTotal: expect.any(Number) });
	expect(during.scan!.bytesTotal).toBeGreaterThan(PICTURES * 40_000);
	expect(during.scan!.bytesDone).toBeLessThan(during.scan!.bytesTotal);
	const stopping = Date.now();
	const stopped = laptop.engine.stop();
	release();
	await stopped;
	expect(Date.now() - stopping).toBeLessThan(2000);
	const firstRun = laptop.engine.progress.uploaded.files;
	expect(firstRun).toBeLessThan(NOTES + PICTURES);

	// Started again: only what's left goes up.
	await laptop.engine.start();
	await laptop.engine.syncNow();
	const after = laptop.engine.progress;
	expect(after.uploaded.files).toBe(NOTES + PICTURES);
	expect(after.synced).toBe(NOTES + PICTURES);
	expect(after.scan).toBeNull();
	expect(after.state).toBe('idle');
	expect(after.lastSynced).not.toBeNull();
	expect(after.lastError).toBeNull();
	expect(after.uploaded.bytes).toBeGreaterThan(PICTURES * 40_000);
	expect(after.log.position).toBe(after.log.head);
	// The scan's count only ever rose during a pass.
	const totals = seen.map((p) => p.scan?.total).filter(Boolean);
	expect(new Set(totals)).toEqual(new Set([NOTES + PICTURES]));

	// A second device gets all of it, and its status says what came down.
	const desktop = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Desktop');
	await online(desktop);
	await desktop.engine.syncNow();
	expect(snapshot(desktop.fs)).toEqual(snapshot(laptop.fs));
	const got = desktop.engine.progress;
	expect(got.downloaded.files).toBe(NOTES + PICTURES);
	expect(got.downloaded.bytes).toBeGreaterThan(PICTURES * 40_000);
	expect(got.uploaded.files).toBe(0);
	expect(got.synced).toBe(NOTES + PICTURES);
}, 60_000);

test('a device that already has the files (a copied vault) joins without duplicates or conflict copies', async () => {
	const laptop = world.devices[0];
	const copy = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'New computer');
	for (const [path, f] of laptop.fs.files) copy.fs.put(path, f.bytes);
	await online(copy);
	await copy.engine.syncNow();
	expect(snapshot(copy.fs)).toEqual(snapshot(laptop.fs));
	expect(copy.events.filter((e) => e.type === 'conflict')).toEqual([]);
	expect(copy.engine.progress.uploaded.files).toBe(0);
	expect(copy.engine.progress.synced).toBe(NOTES + PICTURES);
}, 60_000);
