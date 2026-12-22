import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { MOBILE_DATA_DEFAULTS, type MobileDataLimits, type MobileDataSettings } from '@oxidian/protocol';
import type { Clock, NetworkState } from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';

/*
	Mobile-data limits on a phone (sync-client mobile-data.ts), end to end against a real server. The laptop is on
	Wi-Fi throughout; the phone's network and limits are set per test, the way the plugin feeds them
	(`Ports.network`, `Ports.mobileData`). Each test ends back on Wi-Fi with everything synced.
*/

let world: World;
let laptop: TestDevice;
let phone: TestDevice;

const OPEN: MobileDataLimits = { maxFileBytes: 'always', bytesPerHour: 'unlimited', waitAboveFiles: 'never' };
const net: NetworkState = { mobile: false, roaming: false };
const limits: MobileDataSettings = { ...MOBILE_DATA_DEFAULTS, changedAt: 1, home: { ...OPEN }, roaming: { ...OPEN } };

/** The phone's clock: real, but `shift` ahead, with its long waits (the hour's wake-up) held for the test to fire. */
const shift = { ms: 0 };
const held: { ms: number; fn: () => void }[] = [];
const clock: Clock = {
	now: () => Date.now() + shift.ms,
	after(ms, fn) {
		if (ms < 10 * 60_000) {
			const t = setTimeout(fn, ms);
			return () => clearTimeout(t);
		}
		const timer = { ms, fn };
		held.push(timer);
		return () => void held.splice(held.indexOf(timer), 1);
	}
};

const bytes = (n: number, fill = 'x') => fill.repeat(n);

/** The phone's requests for one file's state (`GET …/files/<id>`), as its network sees them. */
const fileRequests: string[] = [];
/** The phone's questions about which chunks the server lacks (`POST …/chunks/missing`): an upload getting ready. */
const missingRequests: string[] = [];
const counting: typeof fetch = Object.assign(
	(input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		if (/\/api\/vaults\/[^/]+\/files\/[^/?]+$/.test(url)) fileRequests.push(url);
		if (/\/api\/vaults\/[^/]+\/chunks\/missing$/.test(url)) missingRequests.push(url);
		return fetch(input, init);
	},
	{ preconnect: fetch.preconnect }
);
const whole = (path: string) => phone.fs.files.has(path) && !phone.engine.placeholderOf(path);

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, {
		network: () => ({ ...net }),
		mobileData: async () => structuredClone(limits),
		clock,
		fetch: counting
	});
	await online(phone);
	await world.settle();
});

afterAll(() => world.stop());

/** Back on Wi-Fi, as the plugin tells it, with everything synced. */
afterEach(async () => {
	Object.assign(net, { mobile: false, roaming: false, roamingUnknown: false });
	phone.engine.networkChanged();
	await world.settle();
	limits.home = { ...OPEN };
	limits.roaming = { ...OPEN };
});

describe('on mobile data', () => {
	test('a new file over the size limit arrives as a placeholder and comes down whole on Wi-Fi; notes always come', async () => {
		limits.home = { ...OPEN, maxFileBytes: 1000 };
		net.mobile = true;
		laptop.fs.put('Pics/big.png', bytes(5000));
		laptop.fs.put('Pics/small.png', bytes(100));
		laptop.fs.put('Notes/trip.md', 'A note always syncs.\n');
		await world.settle();
		expect(whole('Pics/small.png')).toBe(true);
		expect(phone.engine.placeholderOf('Pics/big.png')).toEqual({ size: 5000 });
		expect(phone.fs.text('Notes/trip.md')).toBe('A note always syncs.\n');
		expect(phone.engine.waitingForWifi().get('Pics/big.png')).toBe('size');
		// Not a failure: nothing reported.
		expect(phone.events.filter((e) => e.type === 'error')).toEqual([]);

		// Wi-Fi again: being told so is enough, without waiting for the next pass.
		net.mobile = false;
		phone.engine.networkChanged();
		await until(() => phone.fs.text('Pics/big.png') === bytes(5000));
		expect(phone.engine.waitingForWifi().size).toBe(0);
	});

	test('a file this phone has, changed elsewhere past the size limit, keeps its version until Wi-Fi, across a restart', async () => {
		laptop.fs.put('Pics/grows.png', bytes(100, 'a'));
		await world.settle();
		expect(phone.fs.text('Pics/grows.png')).toBe(bytes(100, 'a'));

		limits.home = { ...OPEN, maxFileBytes: 1000 };
		net.mobile = true;
		laptop.fs.put('Pics/grows.png', bytes(5000, 'b'));
		await world.settle();
		expect(phone.fs.text('Pics/grows.png')).toBe(bytes(100, 'a'));
		expect(phone.events.filter((e) => e.type === 'error')).toEqual([]);

		// The log has moved past the change: what waits is kept in the store, so a restart doesn't lose it.
		await phone.engine.stop();
		await phone.engine.start();
		net.mobile = false;
		await world.settle();
		expect(phone.fs.text('Pics/grows.png')).toBe(bytes(5000, 'b'));
	});

	test("the phone's own new files over the size limit wait, and so does a pile above the limit; notes go", async () => {
		limits.home = { ...OPEN, maxFileBytes: 1000, waitAboveFiles: 2 };
		net.mobile = true;
		phone.fs.put('Up/video.mp4', bytes(5000));
		await world.settle();
		expect(laptop.fs.files.has('Up/video.mp4')).toBe(false);

		phone.fs.put('Up/a.png', bytes(10));
		phone.fs.put('Up/b.png', bytes(10));
		phone.fs.put('Up/c.png', bytes(10));
		phone.fs.put('Up/list.md', 'A note goes.\n');
		await world.settle();
		expect(laptop.fs.text('Up/list.md')).toBe('A note goes.\n');
		for (const p of ['Up/a.png', 'Up/b.png', 'Up/c.png']) {
			expect(laptop.fs.files.has(p)).toBe(false);
			expect(phone.engine.waitingForWifi().get(p)).toBe('files');
		}

		net.mobile = false;
		phone.engine.networkChanged();
		await world.settle();
		for (const p of ['Up/video.mp4', 'Up/a.png', 'Up/b.png', 'Up/c.png']) expect(laptop.fs.files.has(p)).toBe(true);
	});

	test("abroad the roaming limits hold, and when abroad can't be told, the stricter of the two", async () => {
		limits.roaming = { ...OPEN, maxFileBytes: 'never' };
		net.mobile = true;
		laptop.fs.put('Abroad/home.png', bytes(10));
		await world.settle();
		expect(whole('Abroad/home.png')).toBe(true);

		net.roaming = true;
		laptop.fs.put('Abroad/away.png', bytes(10));
		await world.settle();
		expect(phone.engine.placeholderOf('Abroad/away.png')).toEqual({ size: 10 });

		Object.assign(net, { roaming: false, roamingUnknown: true });
		laptop.fs.put('Abroad/unknown.png', bytes(10));
		await world.settle();
		expect(phone.engine.placeholderOf('Abroad/unknown.png')).toEqual({ size: 10 });
	});

	test("the hour's cap counts downloads and uploads together; what waited goes once the hour has room", async () => {
		limits.home = { ...OPEN, bytesPerHour: 6000 };
		net.mobile = true;
		laptop.fs.put('Hour/first.png', bytes(4000));
		await world.settle();
		expect(whole('Hour/first.png')).toBe(true);

		// 4000 down: 2000 left this hour, for both ways.
		phone.fs.put('Hour/mine.png', bytes(2500));
		laptop.fs.put('Hour/second.png', bytes(2500));
		await world.settle();
		expect(laptop.fs.files.has('Hour/mine.png')).toBe(false);
		expect(phone.engine.placeholderOf('Hour/second.png')).toEqual({ size: 2500 });
		// One wake-up, for when the first bytes leave the hour.
		expect(held).toHaveLength(1);
		expect(held[0].ms).toBeGreaterThan(55 * 60_000);

		shift.ms += 60 * 60_000;
		held.shift()!.fn();
		await world.settle();
		// Both fit the new hour (5000 of 6000), still on mobile data.
		expect(laptop.fs.files.has('Hour/mine.png')).toBe(true);
		expect(whole('Hour/second.png')).toBe(true);
	});

	test("a plugin's files that fit the hour one by one, but not all of them, wait together: no half of an update goes up", async () => {
		const files = { 'main.js': bytes(3000, 'm'), 'manifest.json': '{"id":"together","version":"1"}'.padEnd(1500), 'styles.css': bytes(1500, 's') };
		const at = (name: string) => `.obsidian/plugins/together/${name}`;
		limits.home = { ...OPEN, bytesPerHour: 5000 };
		net.mobile = true;
		// (An hour with nothing in it yet.)
		shift.ms += 2 * 60 * 60_000;
		for (const [name, text] of Object.entries(files)) phone.fs.put(at(name), text);
		await world.settle();
		expect([...laptop.fs.files.keys()].filter((p) => p.startsWith(at('')))).toEqual([]);
		for (const name of Object.keys(files)) expect(phone.engine.waitingForWifi().get(at(name))).toBe('hour');

		limits.home = { ...OPEN, bytesPerHour: 6000 };
		await world.settle();
		for (const [name, text] of Object.entries(files)) expect(laptop.fs.text(at(name))).toBe(text);
	});

	test("a settings or plugin file never arrives as an empty stand-in: it waits whole, and the vault's version survives", async () => {
		limits.roaming = { ...OPEN, maxFileBytes: 'never' };
		Object.assign(net, { mobile: true, roaming: true });
		const settings = { '.obsidian/bookmarks.json': '{"items":[{"type":"file","path":"Notes/trip.md"}]}', '.obsidian/plugins/tasks/data.json': '{"mine":true}' };
		for (const [path, text] of Object.entries(settings)) laptop.fs.put(path, text);
		await world.settle();
		for (const path of Object.keys(settings)) {
			// Not on the phone at all (no empty file a plugin or Obsidian would read as empty settings), nor a placeholder.
			expect(phone.fs.files.has(path)).toBe(false);
			expect(phone.engine.placeholderOf(path)).toBeNull();
			expect(phone.engine.waitingForWifi().get(path)).toBe('size');
		}
		// Named by their paths only (never by a file id) while they wait.
		expect([...phone.engine.waitingForWifi().keys()].sort()).toEqual(Object.keys(settings).sort());

		Object.assign(net, { mobile: false, roaming: false });
		phone.engine.networkChanged();
		await world.settle();
		for (const [path, text] of Object.entries(settings)) {
			expect(phone.fs.text(path)).toBe(text);
			expect(laptop.fs.text(path)).toBe(text);
		}
	});

	test('files waiting cost no request to the server while they wait, however often it syncs', async () => {
		laptop.fs.put('Quiet/kept.png', bytes(100, 'a'));
		await world.settle();
		limits.roaming = { ...OPEN, maxFileBytes: 'never' };
		Object.assign(net, { mobile: true, roaming: true });
		for (let i = 0; i < 5; i++) laptop.fs.put(`Quiet/new ${i}.png`, bytes(100));
		laptop.fs.put('Quiet/kept.png', bytes(100, 'b'));
		await world.settle();
		expect(phone.engine.placeholderOf('Quiet/new 0.png')).toEqual({ size: 100 });
		expect(phone.fs.text('Quiet/kept.png')).toBe(bytes(100, 'a'));

		// Passes, and reads of the log (each one tries the placeholders waiting to come down).
		fileRequests.length = 0;
		for (let i = 0; i < 3; i++) await phone.engine.syncNow();
		laptop.fs.put('Quiet/note.md', 'A change elsewhere: the phone reads the log again.\n');
		await world.settle();
		expect(fileRequests).toEqual([]);
		expect(phone.engine.waitingForWifi().size).toBeGreaterThanOrEqual(6);

		Object.assign(net, { mobile: false, roaming: false });
		phone.engine.networkChanged();
		await world.settle();
		expect(phone.fs.text('Quiet/kept.png')).toBe(bytes(100, 'b'));
		expect(phone.fs.text('Quiet/new 4.png')).toBe(bytes(100));
	});

	test("a server change set aside for a retry moves to the waiting list: one request, then none while it waits", async () => {
		laptop.fs.put('Retry/locked.png', bytes(100, 'a'));
		await world.settle();
		// The phone's copy can't be written once (another program holds it): the change is set aside for a retry.
		const write = phone.fs.write.bind(phone.fs);
		phone.fs.write = async (path, pieces, where) => {
			if (path === 'Retry/locked.png') throw new Error('locked');
			return write(path, pieces, where);
		};
		laptop.fs.put('Retry/locked.png', bytes(100, 'b'));
		await world.settle();
		phone.fs.write = write;
		expect(phone.fs.text('Retry/locked.png')).toBe(bytes(100, 'a'));

		limits.roaming = { ...OPEN, maxFileBytes: 'never' };
		Object.assign(net, { mobile: true, roaming: true });
		await phone.engine.syncNow();
		fileRequests.length = 0;
		for (let i = 0; i < 3; i++) await phone.engine.syncNow();
		expect(fileRequests).toEqual([]);
		expect(phone.engine.waitingForWifi().get('Retry/locked.png')).toBe('size');
		// Waiting, not failing.
		expect(phone.engine.progress.incomplete.failed).toBe(0);

		Object.assign(net, { mobile: false, roaming: false });
		phone.engine.networkChanged();
		await world.settle();
		expect(phone.fs.text('Retry/locked.png')).toBe(bytes(100, 'b'));
	});

	test("the phone's own edits and new files over the limits wait unread: no request, not even which chunks the server lacks", async () => {
		phone.fs.put('Edit/big.png', bytes(3000, 'a'));
		await world.settle();
		limits.home = { ...OPEN, maxFileBytes: 1000 };
		net.mobile = true;
		missingRequests.length = 0;
		fileRequests.length = 0;
		// An edit of a file the phone has, and two new ones (a batch): each over the size limit.
		phone.fs.put('Edit/big.png', bytes(3000, 'b'));
		phone.fs.put('Edit/new 1.png', bytes(2000));
		phone.fs.put('Edit/new 2.png', bytes(2000));
		await world.settle();
		expect(fileRequests).toEqual([]);
		expect(missingRequests).toEqual([]);
		expect(laptop.fs.text('Edit/big.png')).toBe(bytes(3000, 'a'));
		expect(laptop.fs.files.has('Edit/new 1.png')).toBe(false);

		net.mobile = false;
		phone.engine.networkChanged();
		await world.settle();
		expect(laptop.fs.text('Edit/big.png')).toBe(bytes(3000, 'b'));
		expect(laptop.fs.text('Edit/new 2.png')).toBe(bytes(2000));
	});

	test("a plugin's code changed here waits whole and unread: no request for any of its files", async () => {
		const plugin = { '.obsidian/plugins/clock/manifest.json': '{"id":"clock","version":"1.0.0"}', '.obsidian/plugins/clock/main.js': 'module.exports = 1;' };
		for (const [path, text] of Object.entries(plugin)) laptop.fs.put(path, text);
		await world.settle();
		for (const [path, text] of Object.entries(plugin)) expect(phone.fs.text(path)).toBe(text);

		limits.home = { ...OPEN, maxFileBytes: 'never' };
		net.mobile = true;
		fileRequests.length = 0;
		missingRequests.length = 0;
		// Updated here: its files go up together, in one commit, once they may.
		phone.fs.put('.obsidian/plugins/clock/manifest.json', '{"id":"clock","version":"1.0.1"}');
		phone.fs.put('.obsidian/plugins/clock/main.js', 'module.exports = 2;');
		await world.settle();
		expect(fileRequests).toEqual([]);
		expect(missingRequests).toEqual([]);
		expect(laptop.fs.text('.obsidian/plugins/clock/main.js')).toBe('module.exports = 1;');

		net.mobile = false;
		phone.engine.networkChanged();
		await world.settle();
		expect(laptop.fs.text('.obsidian/plugins/clock/main.js')).toBe('module.exports = 2;');
		expect(laptop.fs.text('.obsidian/plugins/clock/manifest.json')).toBe('{"id":"clock","version":"1.0.1"}');
	});

	/** Both of a plugin's files on the phone, as Obsidian would load them. */
	const clockCode = () => [phone.fs.text('.obsidian/plugins/clock/manifest.json'), phone.fs.text('.obsidian/plugins/clock/main.js')];
	const release = (version: string) => {
		const files = [`{"id":"clock","version":"${version}"}`, `module.exports = '${version}';`.padEnd(3000)] as const;
		laptop.fs.put('.obsidian/plugins/clock/manifest.json', files[0]);
		laptop.fs.put('.obsidian/plugins/clock/main.js', files[1]);
		return [...files];
	};

	test("a plugin's update whose main.js waits for Wi-Fi goes in whole or not at all: its small manifest.json waits with it", async () => {
		const old = release('2.0.0');
		await world.settle();
		expect(clockCode()).toEqual(old);
		limits.home = { ...OPEN, maxFileBytes: 1000 };
		net.mobile = true;
		const told: unknown[] = [];
		const off = phone.engine.on('plugin-waiting', (e) => told.push(e));
		const next = release('3.0.0');
		await world.settle();
		expect(phone.engine.waitingForWifi().get('.obsidian/plugins/clock/main.js')).toBe('size');
		expect(clockCode()).toEqual(old);
		for (let i = 0; i < 10; i++) await phone.engine.syncNow();
		expect(clockCode()).toEqual(old);
		expect(told).toEqual([{ plugin: 'clock', files: ['main.js'], reason: 'fetch' }]);
		off();

		// Obsidian closed and opened again, still on mobile data: nothing but the store says main.js is due. (A new
		// engine remembers nothing, so this one is made to forget.)
		await phone.engine.stop();
		(phone.engine as unknown as { wifiPaths: Map<string, string> }).wifiPaths = new Map();
		await phone.engine.start();
		expect(phone.engine.waitingUnder('.obsidian/plugins/clock')).toBe(true);
		await phone.engine.syncNow();
		expect(clockCode()).toEqual(old);

		net.mobile = false;
		phone.engine.networkChanged();
		await world.settle();
		expect(clockCode()).toEqual(next);
	});

	test("a plugin that changed on both sides, its new main.js waiting for Wi-Fi: this phone's stays whole until it goes in", async () => {
		release('4.0.0');
		await world.settle();
		limits.home = { ...OPEN, maxFileBytes: 1000 };
		net.mobile = true;
		const mine = ['{"id":"clock","version":"4.0.0","mine":true}', 'module.exports = "mine";'];
		phone.fs.put('.obsidian/plugins/clock/manifest.json', mine[0]);
		phone.fs.put('.obsidian/plugins/clock/main.js', mine[1]);
		const next = release('5.0.0');
		await laptop.engine.syncNow();
		await world.settle();
		expect(clockCode()).toEqual(mine);

		net.mobile = false;
		phone.engine.networkChanged();
		await world.settle();
		expect(clockCode()).toEqual(next);
		expect(phone.events.filter((e) => e.type === 'conflict')).toHaveLength(2);
		phone.events.length = 0;
	});

	test('a placeholder renamed to another kind while it waits is not fetched, nor the server asked about it', async () => {
		limits.home = { ...OPEN, maxFileBytes: 'never' };
		net.mobile = true;
		laptop.fs.put('Carry/data.bin', bytes(500));
		await world.settle();
		expect(phone.engine.placeholderOf('Carry/data.bin')).toEqual({ size: 500 });
		fileRequests.length = 0;
		// Renamed to a note: it can only move once its real content is here.
		await phone.fs.rename('Carry/data.bin', 'Carry/data.md');
		phone.engine.fileRenamed('Carry/data.bin', 'Carry/data.md');
		await phone.engine.idle();
		expect(fileRequests).toEqual([]);
		expect(phone.engine.waitingForWifi().get('Carry/data.md')).toBe('size');
	});

	test("a conflict over the limits waits before any step: no copy made, nothing lost, and it's told once it goes", async () => {
		laptop.fs.put('Clash/pic.png', bytes(100, 'a'));
		await world.settle();
		limits.home = { ...OPEN, maxFileBytes: 'never' };
		net.mobile = true;
		laptop.fs.put('Clash/pic.png', bytes(100, 'b'));
		phone.fs.put('Clash/pic.png', bytes(100, 'c'));
		await world.settle();
		// Nothing renamed or dropped while it waits.
		expect(phone.fs.text('Clash/pic.png')).toBe(bytes(100, 'c'));
		expect([...phone.fs.files.keys()].filter((p) => p.startsWith('Clash/'))).toEqual(['Clash/pic.png']);
		expect(phone.events.filter((e) => e.type === 'conflict')).toEqual([]);

		net.mobile = false;
		phone.engine.networkChanged();
		await world.settle();
		const clash = phone.events.filter((e) => e.type === 'conflict');
		expect(clash).toHaveLength(1);
		expect(phone.fs.text('Clash/pic.png')).toBe(bytes(100, 'b'));
		const copy = (clash[0].value as { copy: string }).copy;
		expect(phone.fs.text(copy)).toBe(bytes(100, 'c'));
		expect(laptop.fs.text(copy)).toBe(bytes(100, 'c'));
	});

	test("what the person asks for goes whatever the limits: opening a placeholder, restoring a version", async () => {
		limits.home = { ...OPEN, maxFileBytes: 'never' };
		net.mobile = true;
		laptop.fs.put('Own/photo.png', bytes(3000, 'a'));
		await world.settle();
		expect(phone.engine.placeholderOf('Own/photo.png')).toEqual({ size: 3000 });
		expect(await phone.engine.downloadNow('Own/photo.png')).toBe(true);
		expect(phone.fs.text('Own/photo.png')).toBe(bytes(3000, 'a'));

		// Changed elsewhere: it waits here. The person restores the first version from this phone: it comes down and goes up.
		laptop.fs.put('Own/photo.png', bytes(3000, 'b'));
		await world.settle();
		expect(phone.fs.text('Own/photo.png')).toBe(bytes(3000, 'a'));
		const id = phone.engine.fileIdOf('Own/photo.png')!;
		const first = (await phone.engine.api.versions(id)).versions.at(-1)!;
		await phone.engine.restoreVersion(id, first.version);
		await world.settle();
		expect(laptop.fs.text('Own/photo.png')).toBe(bytes(3000, 'a'));
	});
});
