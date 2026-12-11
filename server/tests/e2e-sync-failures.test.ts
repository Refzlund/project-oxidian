import { afterAll, expect, test } from 'bun:test';
import { MemoryFs, MemoryStore, SyncEngine, type SocketLike } from '@oxidian/sync-client';
import { online, randomBytes, SMALL_CHUNKS, until, World } from './harness';

/**
 * The status never says "in sync" when it isn't: commits refused by the server's request limit (Cloudflare's 429)
 * leave the device "incomplete", the pass stops rather than spend more of the limit, and it all goes up later.
 */
const world = new World();
afterAll(() => world.stop());

test('a request limit mid-way shows as incomplete, stops the pass, and catches up when lifted', async () => {
	const owner = await world.setup('Arthur');
	await online(owner);
	const invite = await owner.engine.api.invite('device');
	const joined = await world.join(invite, 'Arthur', 'Phone');
	await joined.engine.stop();

	let limited = false;
	let commitsWhileLimited = 0;
	const fetchLimited: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (limited && url.endsWith('/commit')) {
			commitsWhileLimited++;
			return new Response('error code: 1027', { status: 429 });
		}
		return fetch(input, init);
	}) as typeof fetch;
	const fs = new MemoryFs();
	for (let i = 0; i < 30; i++) fs.put(`N/n${i}.md`, `note ${i}\n`);
	const engine = new SyncEngine({
		fs,
		store: new MemoryStore(),
		keys: (joined.engine as unknown as { ports: { keys: never } }).ports.keys,
		device: joined.info,
		fetch: fetchLimited,
		socket: (url) => new WebSocket(url) as unknown as SocketLike,
		chunking: SMALL_CHUNKS
	});
	const states: string[] = [];
	engine.on('status', ({ state }) => states.push(state));

	limited = true;
	await engine.start();
	await until(() => engine.connected);
	await engine.syncNow();
	let p = engine.progress;
	expect(p.state).toBe('incomplete');
	expect(states.at(-1)).toBe('incomplete');
	expect(p.lastSynced).toBeNull();
	expect(p.incomplete.failed).toBe(1);
	expect(p.incomplete.notTried).toBe(29);
	expect(p.lastError?.message).toContain('request limit');
	// One refused commit stopped the pass instead of 30 (a second pass from syncNow may add one more).
	expect(commitsWhileLimited).toBeLessThanOrEqual(2);

	limited = false;
	await engine.syncNow();
	p = engine.progress;
	expect(p.state).toBe('idle');
	expect(p.incomplete).toEqual({ failed: 0, notTried: 0, sample: [], pullFailed: null });
	expect(p.uploaded.files).toBe(30);
	expect(p.lastSynced).not.toBeNull();
	await engine.stop();
}, 60_000);

test("a file locked on this device when access is lost doesn't stop the device's own uploads", async () => {
	const arthur = world.devices[0];
	const basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	arthur.fs.put('Doc.md', 'shared for now\n');
	await world.settle();
	expect(basia.fs.text('Doc.md')).toBe('shared for now\n');

	// Doc.md is open in another program on Basia's computer: Windows won't let it be removed.
	let locked = true;
	const remove = basia.fs.remove.bind(basia.fs);
	basia.fs.remove = async (path, trash) => {
		if (locked && path === 'Doc.md') throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
		return remove(path, trash);
	};
	arthur.fs.put('Doc.md', '---\nPrivate: true\n---\nnow private\n');
	await arthur.engine.syncNow();
	// Basia had typed into it, unsent: kept in .oxidian/unsaved/, and said once, however often removal is retried.
	basia.fs.put('Doc.md', 'shared for now\nbasia typed\n');
	basia.fs.put('Mine.md', 'basia writes\n');
	await world.settle();
	await world.settle();
	expect(basia.events.filter((e) => e.type === 'unsaved')).toHaveLength(1);
	expect(basia.fs.text('.oxidian/unsaved/Doc.md')).toBe('shared for now\nbasia typed\n');
	expect(arthur.fs.text('Mine.md')).toBe('basia writes\n');
	const p = basia.engine.progress;
	expect(p.state).toBe('incomplete');
	expect(p.incomplete.pullFailed).toBeNull();
	expect(p.incomplete.sample[0]).toEqual({ path: 'Doc.md', message: expect.stringContaining("Couldn't remove it from this device") });
	expect(basia.fs.text('Doc.md')).toBe('shared for now\nbasia typed\n');

	locked = false;
	await world.settle();
	expect(basia.fs.files.has('Doc.md')).toBe(false);
	expect(basia.engine.progress.state).toBe('idle');
}, 60_000);

test("a file that can't be downloaded doesn't block the rest, and is retried even after a restart", async () => {
	const owner = world.devices[0];
	owner.fs.put('Pics/bad.png', randomBytes(30_000, 7));
	owner.fs.put('Pics/good.png', randomBytes(30_000, 8));
	await owner.engine.syncNow();
	const joined = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Tablet');
	await joined.engine.stop();
	const keys = (joined.engine as unknown as { ports: { keys: never } }).ports.keys;

	// Every chunk of bad.png comes back corrupted, as a broken proxy might.
	const badChunks = new Set((await owner.engine.api.snapshot()).files.find((f) => f.path === 'Pics/bad.png')!.chunks!.map((c) => c.hash));
	let corrupt = true;
	const fetchCorrupt: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const res = await fetch(input, init);
		const hash = String(input).split('/chunks/')[1];
		if (corrupt && hash && badChunks.has(hash) && (init?.method ?? 'GET') === 'GET') {
			const bytes = new Uint8Array(await res.arrayBuffer());
			bytes[0] ^= 0xff;
			return new Response(bytes, { status: 200, headers: res.headers });
		}
		return res;
	}) as typeof fetch;
	const fs = new MemoryFs();
	const store = new MemoryStore();
	const boot = () =>
		new SyncEngine({ fs, store, keys, device: joined.info, fetch: fetchCorrupt, socket: (url) => new WebSocket(url) as unknown as SocketLike, chunking: SMALL_CHUNKS });

	let engine = boot();
	await engine.start();
	await until(() => engine.connected);
	await engine.syncNow();
	expect(fs.files.has('Pics/good.png')).toBe(true);
	expect(fs.files.has('Pics/bad.png')).toBe(false);
	expect(engine.progress.state).toBe('incomplete');
	expect(engine.progress.incomplete.sample.map((s) => s.path)).toContain('Pics/bad.png');
	const position = engine.progress.log.position;
	expect(position).toBe(engine.progress.log.head);
	await engine.stop();

	// Restarted: the log is already read past it, but it's still tried, and arrives once the bytes are right.
	engine = boot();
	corrupt = false;
	await engine.start();
	await until(() => engine.connected);
	await engine.syncNow();
	expect(fs.files.has('Pics/bad.png')).toBe(true);
	expect(engine.progress.state).toBe('idle');
	expect(engine.progress.incomplete.failed).toBe(0);
	await engine.stop();
}, 60_000);
