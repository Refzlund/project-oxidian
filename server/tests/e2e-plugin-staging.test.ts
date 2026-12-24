import { afterAll, expect, test } from 'bun:test';
import { MemoryFs, MemoryStore, SyncEngine, type SocketLike } from '@oxidian/sync-client';
import { online, SMALL_CHUNKS, until, World } from './harness';

/**
 * A plugin's new code files are put in place together: while one of them can't be fetched yet, and across a
 * restart part-way, the device keeps the whole old version, so Obsidian never starts a new main.js with an old
 * manifest. Once all have arrived, all are in place.
 */
const world = new World();
afterAll(() => world.stop());

const P = '.obsidian/plugins/foo';

test("an update is put in place only once all of the plugin's files are here, even across a restart", async () => {
	const owner = await world.setup('Arthur');
	await online(owner);
	owner.fs.put(`${P}/manifest.json`, '{"id":"foo","version":"1.0.0"}');
	owner.fs.put(`${P}/main.js`, 'main v1');
	await owner.engine.syncNow();
	const joined = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone');
	await joined.engine.stop();
	const keys = (joined.engine as unknown as { ports: { keys: never } }).ports.keys;

	let bad = '';
	/** What the device fetched, chunk by chunk. */
	const fetched: string[] = [];
	const fetchBad: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const res = await fetch(input, init);
		const hash = String(input).split('/chunks/')[1];
		if (hash && (init?.method ?? 'GET') === 'GET') fetched.push(await res.clone().text());
		if (bad && hash && (init?.method ?? 'GET') === 'GET') {
			const bytes = new Uint8Array(await res.arrayBuffer());
			if (new TextDecoder().decode(bytes).includes(bad)) bytes[0] ^= 0xff;
			return new Response(bytes, { status: 200, headers: res.headers });
		}
		return res;
	}) as typeof fetch;
	const fs = new MemoryFs();
	const store = new MemoryStore();
	const boot = () => new SyncEngine({ fs, store, keys, device: joined.info, fetch: fetchBad, socket: (url) => new WebSocket(url) as unknown as SocketLike, chunking: SMALL_CHUNKS });
	let engine = boot();
	const placed: string[] = [];
	const watch = (e: SyncEngine) => e.on('remote-file', ({ path }) => placed.push(path));
	watch(engine);
	await engine.start();
	await until(() => engine.connected);
	await engine.syncNow();
	expect(fs.text(`${P}/main.js`)).toBe('main v1');
	expect(fs.text(`${P}/manifest.json`)).toBe('{"id":"foo","version":"1.0.0"}');
	// Old enough that a scan trusts the files' time and size, so only the staging's own record fetches them again.
	await Bun.sleep(2100);
	await engine.syncNow();

	// The update: its manifest can't be fetched for now.
	bad = '2.0.0';
	owner.fs.put(`${P}/manifest.json`, '{"id":"foo","version":"2.0.0"}');
	owner.fs.put(`${P}/main.js`, 'main v2');
	await owner.engine.syncNow();
	placed.length = 0;
	await engine.syncNow();
	expect(fs.text(`${P}/main.js`)).toBe('main v1');
	expect(fs.text(`${P}/manifest.json`)).toBe('{"id":"foo","version":"1.0.0"}');
	expect(placed).toEqual([]);
	expect(fs.text(`.oxidian/staging/${P}/main.js`)).toBe('main v2');
	// Waiting a while: the person is told once which plugin, and which file it waits for.
	const told: { plugin: string; files: string[]; reason: string }[] = [];
	engine.on('plugin-waiting', (w) => told.push(w));
	for (let i = 0; i < 10; i++) await engine.syncNow();
	expect(told).toEqual([{ plugin: 'foo', files: ['manifest.json'], reason: 'fetch' }]);
	expect(fs.text(`${P}/main.js`)).toBe('main v1');

	// Restarted part-way (the log is read past both): still the old version while the manifest can't be fetched.
	await engine.stop();
	fetched.length = 0;
	engine = boot();
	watch(engine);
	await engine.start();
	await until(() => engine.connected);
	await engine.syncNow();
	expect(fs.text(`${P}/main.js`)).toBe('main v1');
	expect(fs.text(`${P}/manifest.json`)).toBe('{"id":"foo","version":"1.0.0"}');
	expect(placed).toEqual([]);

	// Fetchable again: both arrive, together.
	bad = '';
	await engine.syncNow();
	expect(fs.text(`${P}/main.js`)).toBe('main v2');
	expect(fs.text(`${P}/manifest.json`)).toBe('{"id":"foo","version":"2.0.0"}');
	expect(placed.sort()).toEqual([`${P}/main.js`, `${P}/manifest.json`]);
	// What was staged before the restart was used, not fetched again (a plugin's code is megabytes).
	expect(fetched).not.toContain('main v2');
	expect(fetched).toContain('{"id":"foo","version":"2.0.0"}');
	expect([...fs.files.keys()].filter((p) => p.startsWith('.oxidian/staging/'))).toEqual([]);
	// Nothing is sent back: the tree knows both are the server's version.
	await engine.syncNow();
	expect((await owner.engine.api.snapshot()).files.find((f) => f.path === `${P}/main.js`)!.version).toBe(
		(await engine.api.snapshot()).files.find((f) => f.path === `${P}/main.js`)!.version
	);
	expect(engine.progress.state).not.toBe('incomplete');
	await engine.stop();
});

test('on a connected device, an update with a new file arrives whole, and nothing is left in staging', async () => {
	const owner = world.devices[0];
	const phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Tablet');
	await online(phone);
	await world.settle();
	expect(phone.fs.text(`${P}/main.js`)).toBe('main v2');
	owner.fs.put(`${P}/styles.css`, '.a{}');
	owner.fs.put(`${P}/main.js`, 'main v3');
	await world.settle();
	expect(phone.fs.text(`${P}/main.js`)).toBe('main v3');
	expect(phone.fs.text(`${P}/styles.css`)).toBe('.a{}');
	expect([...phone.fs.files.keys()].filter((p) => p.startsWith('.oxidian/staging/'))).toEqual([]);
});

test('a write that fails while a plugin is put in place puts back the files already written: never half new', async () => {
	const owner = world.devices[0];
	const phone = world.devices[world.devices.length - 1];
	const Q = '.obsidian/plugins/qux';
	owner.fs.put(`${Q}/manifest.json`, '{"version":"1.0.0"}');
	owner.fs.put(`${Q}/main.js`, 'q1');
	owner.fs.put(`${Q}/styles.css`, 'css1');
	await world.settle();
	expect(phone.fs.text(`${Q}/main.js`)).toBe('q1');
	const fs = phone.fs as unknown as { set: (p: string, b: Uint8Array) => void };
	const set = fs.set.bind(fs);
	let failing = true;
	fs.set = (p, b) => {
		if (failing && p === `${Q}/styles.css`) throw new Error('EBUSY: locked');
		return set(p, b);
	};
	const state = () => [phone.fs.text(`${Q}/main.js`), phone.fs.text(`${Q}/manifest.json`), phone.fs.text(`${Q}/styles.css`)];
	owner.fs.put(`${Q}/main.js`, 'q2');
	owner.fs.put(`${Q}/manifest.json`, '{"version":"2.0.0"}');
	owner.fs.put(`${Q}/styles.css`, 'css2');
	await world.settle(3);
	expect(state()).toEqual(['q1', '{"version":"1.0.0"}', 'css1']);
	failing = false;
	fs.set = set;
	await world.settle(3);
	expect(state()).toEqual(['q2', '{"version":"2.0.0"}', 'css2']);
	expect([...phone.fs.files.keys()].filter((p) => p.startsWith('.oxidian/staging/'))).toEqual([]);
	expect(phone.events.filter((e) => e.type === 'conflict')).toEqual([]);
});

test('a write that fails and takes the old file with it: that file is put back first, the manifest as well', async () => {
	const owner = world.devices[0];
	const phone = world.devices[world.devices.length - 1];
	const Q = '.obsidian/plugins/quux';
	const state = () => [phone.fs.text(`${Q}/main.js`), phone.fs.text(`${Q}/manifest.json`)];
	owner.fs.put(`${Q}/manifest.json`, '{"version":"1.0.0"}');
	owner.fs.put(`${Q}/main.js`, 'q1');
	await world.settle();
	const fs = phone.fs as unknown as { set: (p: string, b: Uint8Array) => void };
	const set = fs.set.bind(fs);
	let failing = true;
	/** What Obsidian would find if it were closed after each write in the plugin's folder, from the one that failed on. */
	const seen: unknown[] = [];
	fs.set = (p, b) => {
		if (!failing || p !== `${Q}/manifest.json`) {
			set(p, b);
			if (!failing && p.startsWith(`${Q}/`)) seen.push(state());
			return;
		}
		failing = false;
		phone.fs.files.delete(p);
		throw new Error('Unable to rename, unknown reason');
	};
	owner.fs.put(`${Q}/main.js`, 'q2');
	owner.fs.put(`${Q}/manifest.json`, '{"version":"2.0.0"}');
	await owner.engine.syncNow();
	await until(() => seen.length > 1);
	fs.set = set;
	// Never without a manifest again, and whole before anything else is tried.
	expect(seen.slice(0, 2)).toEqual([
		['q2', '{"version":"1.0.0"}'],
		['q1', '{"version":"1.0.0"}']
	]);
	await world.settle(3);
	expect(state()).toEqual(['q2', '{"version":"2.0.0"}']);
});

test("one plugin that can't be written doesn't hold up the others, isn't fetched again each pass, and is named", async () => {
	const owner = world.devices[0];
	const phone = world.devices[world.devices.length - 1];
	const A = '.obsidian/plugins/stuck';
	const B = '.obsidian/plugins/fine';
	for (const d of [A, B]) {
		owner.fs.put(`${d}/manifest.json`, '{"version":"1.0.0"}');
		owner.fs.put(`${d}/main.js`, 'v1');
	}
	await world.settle();
	const fs = phone.fs as unknown as { set: (p: string, b: Uint8Array) => void };
	const set = fs.set.bind(fs);
	let staged = 0;
	fs.set = (p, b) => {
		if (p === `${A}/main.js`) throw new Error('EACCES: read-only');
		if (p.startsWith(`.oxidian/staging/${A}/`)) staged++;
		return set(p, b);
	};
	const before = phone.events.length;
	for (const d of [A, B]) {
		owner.fs.put(`${d}/manifest.json`, '{"version":"2.0.0"}');
		owner.fs.put(`${d}/main.js`, 'v2');
	}
	await world.settle(3);
	for (let i = 0; i < 12; i++) await phone.engine.syncNow();
	// The other plugin is updated; the stuck one stays wholly old.
	expect([phone.fs.text(`${B}/main.js`), phone.fs.text(`${B}/manifest.json`)]).toEqual(['v2', '{"version":"2.0.0"}']);
	expect([phone.fs.text(`${A}/main.js`), phone.fs.text(`${A}/manifest.json`)]).toEqual(['v1', '{"version":"1.0.0"}']);
	// Fetched once (two files), not again each pass.
	expect(staged).toBeLessThanOrEqual(2);
	expect(phone.events.slice(before).filter((e) => e.type === 'plugin-waiting').map((e) => e.value)).toEqual([{ plugin: 'stuck', files: ['main.js'], reason: 'write' }]);
	fs.set = set;
	await world.settle(3);
	expect([phone.fs.text(`${A}/main.js`), phone.fs.text(`${A}/manifest.json`)]).toEqual(['v2', '{"version":"2.0.0"}']);
	expect([...phone.fs.files.keys()].filter((p) => p.startsWith('.oxidian/staging/'))).toEqual([]);
});

test('a staged file cleared away by something else while its plugin waits: the plugin waits, whole, until it is fetched again', async () => {
	const owner = world.devices[0];
	const phone = world.devices[world.devices.length - 1];
	const R = '.obsidian/plugins/swept';
	const state = () => [phone.fs.text(`${R}/main.js`), phone.fs.text(`${R}/manifest.json`)];
	owner.fs.put(`${R}/manifest.json`, '{"version":"1.0.0"}');
	owner.fs.put(`${R}/main.js`, 'r1');
	await world.settle();
	const fs = phone.fs as unknown as { set: (p: string, b: Uint8Array) => void };
	const set = fs.set.bind(fs);
	fs.set = (p, b) => {
		if (p === `${R}/main.js`) throw new Error('EBUSY: locked');
		return set(p, b);
	};
	owner.fs.put(`${R}/main.js`, 'r2');
	owner.fs.put(`${R}/manifest.json`, '{"version":"2.0.0"}');
	await world.settle();
	expect(state()).toEqual(['r1', '{"version":"1.0.0"}']);
	fs.set = set;
	// Its main.js could go in now; its manifest.json is gone from staging. Every moment it is seen from here on is whole.
	phone.fs.files.delete(`.oxidian/staging/${R}/manifest.json`);
	const before = phone.events.length;
	const seen = new Set<string>();
	const off = phone.engine.on('status', () => seen.add(state().join()));
	await phone.engine.syncNow();
	await phone.engine.syncNow();
	off();
	expect(state()).toEqual(['r2', '{"version":"2.0.0"}']);
	expect([...seen].filter((s) => s !== 'r1,{"version":"1.0.0"}' && s !== 'r2,{"version":"2.0.0"}')).toEqual([]);
	expect(phone.events.slice(before).filter((e) => e.type === 'error')).toEqual([]);
});

test('a plugin removed, or moved to another folder, while its update waits here: the update is dropped with it', async () => {
	const owner = world.devices[0];
	const phone = world.devices[world.devices.length - 1];
	const fs = phone.fs as unknown as { set: (p: string, b: Uint8Array) => void };
	const set = fs.set.bind(fs);
	const names = ['main.js', 'manifest.json'];
	const put = (id: string, v: string) => names.forEach((name) => owner.fs.put(`.obsidian/plugins/${id}/${name}`, `${id} ${name} ${v}`));
	for (const id of ['removed', 'moved']) put(id, '1');
	await world.settle();
	// Both updates arrive, and one new plugin; none can be put in place yet.
	const plugins = /^\.obsidian\/plugins\/(removed|moved|new)\//;
	fs.set = (p, b) => {
		if (plugins.test(p)) throw new Error('EBUSY: locked');
		return set(p, b);
	};
	for (const id of ['removed', 'moved', 'new']) put(id, '2');
	await world.settle();
	for (const name of names) {
		for (const id of ['removed', 'new']) owner.fs.files.delete(`.obsidian/plugins/${id}/${name}`);
		await owner.fs.rename(`.obsidian/plugins/moved/${name}`, `.obsidian/plugins/moved-to/${name}`);
		owner.engine.fileRenamed(`.obsidian/plugins/moved/${name}`, `.obsidian/plugins/moved-to/${name}`);
	}
	await world.settle();
	fs.set = set;
	await world.settle(3);
	const code = (fs: MemoryFs) => Object.fromEntries([...fs.files.keys()].filter((p) => /plugins\/(removed|moved|new)/.test(p)).sort().map((p) => [p, fs.text(p)]));
	expect(code(phone.fs)).toEqual({ '.obsidian/plugins/moved-to/main.js': 'moved main.js 2', '.obsidian/plugins/moved-to/manifest.json': 'moved manifest.json 2' });
	expect(code(owner.fs)).toEqual(code(phone.fs));
});
