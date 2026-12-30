import { afterAll, expect, test } from 'bun:test';
import { OXIDIAN_PLUGIN_ID, PROTOCOL_VERSION, type CommitOp } from '@oxidian/protocol';
import { MemoryFs, MemoryStore, SyncEngine, type EngineEvents, type SocketLike } from '@oxidian/sync-client';
import { online, SMALL_CHUNKS, until, World, type TestDevice } from './harness';

/**
 * Oxidian updates itself through its own sync: an admin's device with a new build sends its three code files in
 * one commit, and every other device puts them in place together, once all have arrived, also across a restart
 * part-way (the same staging as any plugin's). Two rules are Oxidian's own: a build that speaks another protocol
 * than the vault's server is never put in place (the device says why, once), and putting its own new code in place
 * says 'self-updated', since Obsidian keeps running the old code until Oxidian is reloaded.
 */
const world = new World();
afterAll(() => world.stop());

const P = `.obsidian/plugins/${OXIDIAN_PLUGIN_ID}`;
const manifest = (version: string, protocol = PROTOCOL_VERSION) => JSON.stringify({ id: OXIDIAN_PLUGIN_ID, version, oxidianProtocol: protocol });
const staged = (fs: MemoryFs) => [...fs.files.keys()].filter((p) => p.startsWith('.oxidian/staging/')).sort();
/** Collects one event of an engine, from now on. */
const record = <K extends keyof EngineEvents>(engine: SyncEngine, event: K) => {
	const seen: EngineEvents[K][] = [];
	engine.on(event, (value) => seen.push(value));
	return seen;
};

/** Every commit a device makes, as the paths it puts. */
function spyCommits(d: TestDevice): string[][] {
	const commits: string[][] = [];
	const commit = d.engine.api.commit.bind(d.engine.api);
	d.engine.api.commit = (ops: CommitOp[], ...rest: unknown[]) => {
		commits.push(ops.map((o) => (o.op === 'put' ? o.path : o.op)).sort());
		return (commit as (...a: unknown[]) => ReturnType<typeof commit>)(ops, ...rest);
	};
	return commits;
}

test("Oxidian's own update goes out in one commit and is put in place whole, even across a restart part-way", async () => {
	const owner = await world.setup('Arthur');
	await online(owner);
	const commits = spyCommits(owner);
	owner.fs.put(`${P}/manifest.json`, manifest('0.1.0'));
	owner.fs.put(`${P}/main.js`, 'main v1');
	owner.fs.put(`${P}/styles.css`, '.v1{}');
	await owner.engine.syncNow();
	const own = [`${P}/main.js`, `${P}/manifest.json`, `${P}/styles.css`];
	expect(commits.filter((c) => c.some((p) => p.startsWith(P)))).toEqual([own]);

	const joined = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone');
	const keys = (joined.engine as unknown as { ports: { keys: never } }).ports.keys;
	// The phone's fetches of a chunk holding `bad` arrive corrupted, so that file can't be fetched for now.
	let bad = '';
	const fetchBad: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const res = await fetch(input, init);
		const hash = String(input).split('/chunks/')[1];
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
	let updated = record(engine, 'self-updated');
	await engine.start();
	await until(() => engine.connected);
	await engine.syncNow();
	expect([fs.text(`${P}/manifest.json`), fs.text(`${P}/main.js`), fs.text(`${P}/styles.css`)]).toEqual([manifest('0.1.0'), 'main v1', '.v1{}']);
	// A first install here is Oxidian's own code put in place too.
	expect(updated).toEqual([{ version: '0.1.0' }]);
	// Old enough that a scan trusts the files' time and size, so only the staging's own record fetches them again.
	await Bun.sleep(2100);
	await engine.syncNow();

	// The admin's update: the phone can fetch its new main.js and styles, but not yet its manifest.
	bad = '0.2.0';
	owner.fs.put(`${P}/manifest.json`, manifest('0.2.0'));
	owner.fs.put(`${P}/main.js`, 'main v2');
	owner.fs.put(`${P}/styles.css`, '.v2{}');
	await owner.engine.syncNow();
	expect(commits.filter((c) => c.some((p) => p.startsWith(P)))).toEqual([own, own]);
	updated.length = 0;
	await engine.syncNow();
	const old = [manifest('0.1.0'), 'main v1', '.v1{}'];
	const now = () => [fs.text(`${P}/manifest.json`), fs.text(`${P}/main.js`), fs.text(`${P}/styles.css`)];
	expect(now()).toEqual(old);
	expect(staged(fs)).toEqual([`.oxidian/staging/${P}/main.js`, `.oxidian/staging/${P}/styles.css`]);
	expect(updated).toEqual([]);

	// Restarted part-way (as a phone is, any time): still the whole old version, and nothing said.
	await engine.stop();
	engine = boot();
	updated = record(engine, 'self-updated');
	await engine.start();
	await until(() => engine.connected);
	await engine.syncNow();
	expect(now()).toEqual(old);
	expect(updated).toEqual([]);

	// Fetchable again: all three in place together, and said once.
	bad = '';
	await engine.syncNow();
	expect(now()).toEqual([manifest('0.2.0'), 'main v2', '.v2{}']);
	expect(staged(fs)).toEqual([]);
	expect(updated).toEqual([{ version: '0.2.0' }]);
	await engine.syncNow();
	expect(updated).toEqual([{ version: '0.2.0' }]);
	// Nothing was sent back: the owner's last commit is still the only change to Oxidian's files.
	expect(commits.filter((c) => c.some((p) => p.startsWith(P)))).toEqual([own, own]);
	expect(engine.progress.state).toBe('idle');
	await engine.stop();
});

test('sync says so each time it has nothing left to do: what reloads Oxidian by itself listens for that moment', async () => {
	const { engine, fs } = world.devices[0];
	const idle: string[] = [];
	// (Asked right after, as the plugin does: what `status` itself names leaves out some of what still waits.)
	const off = engine.on('status', () => queueMicrotask(() => engine.progress.state === 'idle' && idle.push(fs.text('busy.md') ?? '')));
	for (const text of ['one', 'two', 'three']) {
		fs.put('busy.md', text);
		engine.fileChanged('busy.md');
		await until(() => idle.includes(text));
	}
	off();
});

test('while files change all the time, sync asked to send everything says when the server has it', async () => {
	const owner = world.devices[0];
	const busy = await world.join(await owner.engine.api.invite('device'), 'Owner', 'Computer');
	await online(busy);
	let n = 0;
	const more = setInterval(() => {
		busy.fs.put(`log ${n % 5}.txt`, `line ${n}`);
		busy.engine.fileChanged(`log ${n++ % 5}.txt`);
	}, 50);
	try {
		await Bun.sleep(300);
		busy.fs.put('edited.md', 'by the person');
		busy.engine.fileChanged('edited.md');
		// (Now and then the next line comes in the middle of it: asked again, it says so soon.)
		await until(async () => (await busy.engine.flush({ waitMs: 0 })).done, 20_000);
		await owner.engine.syncNow();
		expect(owner.fs.text('edited.md')).toBe('by the person');
	} finally {
		clearInterval(more);
		await busy.engine.stop();
		busy.online = false;
	}
}, 30_000);

// Found by a reader: sync is `syncing` for good then, with no file that failed. What reloads by itself took that for a busy vault.
test("the server fails a note's edit, and everything else goes well: sync asked to send everything never says that it's done", async () => {
	const owner = world.devices[0];
	let fails = false;
	const failing: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
		fails && /\/notes?\//.test(new URL(String(input)).pathname) ? new Response('{}', { status: 500 }) : fetch(input, init)) as typeof fetch;
	const computer = await world.join(await owner.engine.api.invite('device'), 'Owner', 'Desk', undefined, { fetch: failing });
	await online(computer);
	computer.fs.put('Kept.md', 'as it was');
	await computer.engine.syncNow();
	expect((await computer.engine.flush({ waitMs: 0 })).done).toBe(true);

	const { warn, error } = console;
	console.warn = console.error = () => {};
	fails = true;
	computer.fs.put('Kept.md', 'as it was, and more');
	computer.engine.fileChanged('Kept.md');
	const first = await computer.engine.flush({ waitMs: 0 });
	const { state, incomplete, connected } = computer.engine.progress;
	expect([state, connected, incomplete.failed, incomplete.notTried, incomplete.pullFailed]).toEqual(['syncing', true, 0, 0, null]);
	expect([first.done, (await computer.engine.flush({ waitMs: 0 })).done]).toEqual([false, false]);
	await owner.engine.syncNow();
	expect(owner.fs.text('Kept.md')).toBe('as it was');

	fails = false;
	await until(async () => (await computer.engine.flush({ waitMs: 0 })).done, 20_000);
	await owner.engine.syncNow();
	expect(owner.fs.text('Kept.md')).toBe('as it was, and more');
	Object.assign(console, { warn, error });
	await computer.engine.stop();
	computer.online = false;
}, 60_000);

test("a build that speaks another protocol than the vault's server isn't put in place, and the device says why once", async () => {
	const owner = world.devices[0];
	const tablet = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Tablet');
	await online(tablet);
	await world.settle();
	expect(tablet.fs.text(`${P}/manifest.json`)).toBe(manifest('0.2.0'));
	const held = record(tablet.engine, 'self-update-held');
	const updated = record(tablet.engine, 'self-updated');

	// Made for a newer server than this vault runs.
	owner.fs.put(`${P}/manifest.json`, manifest('0.3.0', PROTOCOL_VERSION + 1));
	owner.fs.put(`${P}/main.js`, 'main v3');
	// Another plugin's manifest may carry the same field: only Oxidian's own folder is judged by it.
	owner.fs.put('.obsidian/plugins/other/manifest.json', JSON.stringify({ id: 'other', version: '1.0.0', oxidianProtocol: PROTOCOL_VERSION + 1 }));
	owner.fs.put('.obsidian/plugins/other/main.js', 'other v1');
	await world.settle();
	await world.settle();

	expect([tablet.fs.text(`${P}/manifest.json`), tablet.fs.text(`${P}/main.js`)]).toEqual([manifest('0.2.0'), 'main v2']);
	expect(staged(tablet.fs)).toEqual([`.oxidian/staging/${P}/main.js`, `.oxidian/staging/${P}/manifest.json`]);
	expect(held).toEqual([{ version: '0.3.0', protocol: PROTOCOL_VERSION + 1, serverProtocol: PROTOCOL_VERSION }]);
	expect(updated).toEqual([]);
	expect(tablet.fs.text('.obsidian/plugins/other/main.js')).toBe('other v1');
	// The tablet didn't send its old version back over the admin's new one.
	expect(owner.fs.text(`${P}/manifest.json`)).toBe(manifest('0.3.0', PROTOCOL_VERSION + 1));
	// Not a failure of sync: everything else syncs, and the held build is said with its reason.
	expect(tablet.engine.progress.state).toBe('idle');

	// The admin puts back a build this server speaks: it replaces the held one, and goes in place.
	owner.fs.put(`${P}/manifest.json`, manifest('0.4.0'));
	owner.fs.put(`${P}/main.js`, 'main v4');
	await world.settle();
	expect([tablet.fs.text(`${P}/manifest.json`), tablet.fs.text(`${P}/main.js`)]).toEqual([manifest('0.4.0'), 'main v4']);
	expect(staged(tablet.fs)).toEqual([]);
	expect(updated).toEqual([{ version: '0.4.0' }]);
	expect(held).toHaveLength(1);
});

test("a build whose manifest can't be read is held too: there's no telling what it speaks", async () => {
	const owner = world.devices[0];
	const tablet = world.devices[world.devices.length - 1];
	const held = record(tablet.engine, 'self-update-held');
	owner.fs.put(`${P}/manifest.json`, '{ "id": "project-oxidian", "version": "0.5.0",');
	owner.fs.put(`${P}/main.js`, 'main v5');
	await world.settle();
	expect([tablet.fs.text(`${P}/manifest.json`), tablet.fs.text(`${P}/main.js`)]).toEqual([manifest('0.4.0'), 'main v4']);
	expect(held).toEqual([{ version: null, protocol: null, serverProtocol: PROTOCOL_VERSION }]);
});

test("a device that joins with Oxidian's files already the vault's (a ready vault) puts nothing in place and offers no reload", async () => {
	const ready = new World();
	ready.adoptConfig = true;
	try {
		const owner = await ready.setup('Arthur');
		await online(owner);
		// The vault has an older version in its log too: only the files as they are now count.
		owner.fs.put(`${P}/manifest.json`, manifest('0.1.0'));
		owner.fs.put(`${P}/main.js`, 'main v1');
		await ready.settle();
		owner.fs.put(`${P}/manifest.json`, manifest('0.2.0'));
		owner.fs.put(`${P}/main.js`, 'main v2');
		owner.fs.put(`${P}/styles.css`, '.v2{}');
		owner.fs.put('.obsidian/community-plugins.json', `["${OXIDIAN_PLUGIN_ID}"]`);
		await ready.settle();

		const phone = await ready.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone');
		phone.fs.put(`${P}/manifest.json`, manifest('0.2.0'));
		phone.fs.put(`${P}/main.js`, 'main v2');
		phone.fs.put(`${P}/styles.css`, '.v2{}');
		phone.fs.put('.obsidian/community-plugins.json', `["${OXIDIAN_PLUGIN_ID}"]`);
		const written = record(phone.engine, 'remote-file');
		const updated = record(phone.engine, 'self-updated');
		await online(phone);
		await ready.settle();
		expect(written.filter((w) => w.path.startsWith('.obsidian/'))).toEqual([]);
		expect(updated).toEqual([]);
		expect(staged(phone.fs)).toEqual([]);
		expect(phone.fs.files.has(`.oxidian/config-backup/${P}/main.js`)).toBe(false);
	} finally {
		await ready.stop();
	}
});
