import { afterAll, beforeAll, expect, test } from 'bun:test';
import { SyncEngine, type SocketLike } from '@oxidian/sync-client';
import { offline, online, randomBytes, SMALL_CHUNKS, until, World, type TestDevice } from './harness';

/**
 * A stopped engine is done: what it had under way when `stop` was called (transfers in its pool, files gathered by
 * a burst of vault events) finishes before `stop` resolves, and nothing of it reaches the network or the disk after.
 * Obsidian closes the store and the folder may start over once `stop` resolves (unload, unpair, self-update), so a
 * write after it lands in a store that's gone or a folder that's someone else's.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await world.settle();
	// Basia's harness engine steps aside: each test drives its own on her folder, with requests it can hold.
	await offline(basia);
});
afterAll(() => world.stop());

/**
 * An engine on Basia's folder whose chunk transfers (`/chunks/<hash>`, either way) can be held, and which records
 * every request and every write to the disk made once `stopped` is set.
 */
function watchedEngine() {
	const gate = { on: false, held: 0, open: () => {} };
	let opened = new Promise<void>((resolve) => (gate.open = resolve));
	const after = { stopped: false, requests: [] as string[], writes: [] as string[] };
	const watched = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input).replace(world.server.url, '');
		if (after.stopped) after.requests.push(`${init?.method ?? 'GET'} ${url}`);
		if (gate.on && /\/chunks\/(?!missing)/.test(url)) {
			gate.held++;
			await opened;
		}
		return fetch(input, init);
	}) as typeof fetch;
	const fs = basia.fs;
	for (const name of ['write', 'writeText', 'rename', 'remove'] as const) {
		const original = fs[name].bind(fs) as (...args: unknown[]) => Promise<void>;
		(fs as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
			if (after.stopped) after.writes.push(`${name} ${String(args[0])}`);
			return original(...args);
		};
	}
	const keys = (basia.engine as unknown as { ports: { keys: never } }).ports.keys;
	const engine = new SyncEngine({
		fs,
		store: basia.store,
		keys,
		device: basia.info,
		fetch: watched,
		socket: (url) => new WebSocket(url) as unknown as SocketLike,
		chunking: SMALL_CHUNKS
	});
	const release = () => {
		gate.on = false;
		gate.open();
		opened = new Promise<void>((resolve) => (gate.open = resolve));
	};
	return { engine, gate, after, release };
}

/** Stops `engine`, telling whether `stop` resolved yet. */
function stopping(engine: SyncEngine) {
	const state = { done: false };
	const promise = engine.stop().then(() => {
		state.done = true;
	});
	return { state, promise };
}

test('downloads in flight when the engine stops finish before stop resolves, and nothing is written after', async () => {
	const { engine, gate, after, release } = watchedEngine();
	await engine.start();
	await engine.syncNow();

	arthur.fs.put('Down/one.bin', randomBytes(60_000, 21));
	arthur.fs.put('Down/two.bin', randomBytes(60_000, 22));
	await arthur.engine.syncNow();
	world.server.advance(31_000);
	gate.on = true;
	void engine.syncNow();
	// Both in the pool at once, each with its chunks held.
	await until(() => gate.held >= 2, 5000);

	const stop = stopping(engine);
	await Bun.sleep(300);
	// Drained, not abandoned: stop waits for the transfers it found under way.
	expect(stop.state.done).toBe(false);
	release();
	await stop.promise;
	after.stopped = true;
	expect(basia.fs.files.get('Down/one.bin')?.bytes.length).toBe(60_000);
	expect(basia.fs.files.get('Down/two.bin')?.bytes.length).toBe(60_000);

	await Bun.sleep(1500);
	expect(after.requests).toEqual([]);
	expect(after.writes).toEqual([]);
});

test('an upload in flight finishes before stop resolves; files a burst gathered wait for the next start; nothing is sent after', async () => {
	const { engine, gate, after, release } = watchedEngine();
	await engine.start();
	await engine.syncNow();

	gate.on = true;
	basia.fs.put('Up/big.bin', randomBytes(60_000, 23));
	engine.fileChanged('Up/big.bin');
	await until(() => gate.held >= 1, 5000);
	// Gathered behind the upload, still waiting for their burst's timer when the engine stops.
	basia.fs.put('Up/a.md', 'a\n');
	engine.fileChanged('Up/a.md');
	basia.fs.put('Up/b.md', 'b\n');
	engine.fileChanged('Up/b.md');

	const stop = stopping(engine);
	await Bun.sleep(300);
	expect(stop.state.done).toBe(false);
	release();
	await stop.promise;
	after.stopped = true;
	// Read off the server's own rows: Arthur doesn't see Basia's new files during their hold.
	const onServer = () => world.server.core(world.vault).files['sql'].all<{ path: string }>('SELECT path FROM files WHERE deleted = 0').map((r) => r.path);
	expect(onServer()).toContain('Up/big.bin');
	// Not started when it stopped: left on the disk, for the next start's scan.
	expect(onServer()).not.toContain('Up/a.md');

	await Bun.sleep(1500);
	expect(after.requests).toEqual([]);
	expect(after.writes).toEqual([]);

	const next = watchedEngine();
	await next.engine.start();
	await next.engine.syncNow();
	await next.engine.stop();
	expect(onServer()).toEqual(expect.arrayContaining(['Up/big.bin', 'Up/a.md', 'Up/b.md']));
});
