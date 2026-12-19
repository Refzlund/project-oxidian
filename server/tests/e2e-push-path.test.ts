import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { realClock, type Clock, type SocketLike } from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';

/**
 * File operations between two devices of ONE person reach the other device through the server's push alone: the
 * `head` message the commit sends over the socket. No `settle()` (which runs a full pass on every device and moves
 * the server's clock past every 30-second wait), no `syncNow`, no clock skip: whatever the other device shows within
 * `PUSHED_MS` came from the push.
 *
 * → KEY: the server runs with the real `noteLogMs`, the 30-second gathering of a live note's log entries. The tests'
 *   usual 0 hides exactly the wait a new note's first text met (see "a new note's first text").
 */
let world: World;
afterEach(() => world?.stop());

/** How long a pushed change may take to show on the other device. Generous for a loaded test machine. */
const PUSHED_MS = 3_000;

/** A laptop and a phone of one person, both online, with `files` synced to both by a full pass. */
async function twoDevices(files: Record<string, string> = {}): Promise<{ laptop: TestDevice; phone: TestDevice }> {
	world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
	const laptop = await world.setup('Arthur');
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await online(laptop);
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	await world.settle();
	for (const [path, text] of Object.entries(files)) expect(phone.fs.text(path)).toBe(text);
	await until(() => laptop.engine.connected && phone.engine.connected);
	return { laptop, phone };
}

/** Waits for the phone to show `check`, through the push alone (within `limit` ms), and says how long it took. */
async function pushed(check: () => boolean, limit = PUSHED_MS): Promise<number> {
	const start = Date.now();
	await until(check, limit);
	const took = Date.now() - start;
	console.log(`pushed in ${took} ms`);
	return took;
}

describe('a file operation reaches the other device through the push alone', () => {
	test('a file deleted', async () => {
		const { laptop, phone } = await twoDevices({ 'data.csv': 'a,b\n' });
		await laptop.fs.remove('data.csv', true);
		laptop.engine.fileDeleted('data.csv');
		await pushed(() => !phone.fs.files.has('data.csv'));
	}, 30_000);

	test('a file renamed', async () => {
		const { laptop, phone } = await twoDevices({ 'data.csv': 'a,b\n' });
		await laptop.fs.rename('data.csv', 'renamed.csv');
		laptop.engine.fileRenamed('data.csv', 'renamed.csv');
		await pushed(() => phone.fs.text('renamed.csv') === 'a,b\n' && !phone.fs.files.has('data.csv'));
	}, 30_000);

	test('a note deleted', async () => {
		const { laptop, phone } = await twoDevices({ 'Notes/n.md': 'hello\n' });
		await laptop.fs.remove('Notes/n.md', true);
		laptop.engine.fileDeleted('Notes/n.md');
		await pushed(() => !phone.fs.files.has('Notes/n.md'));
	}, 30_000);

	test('a note renamed', async () => {
		const { laptop, phone } = await twoDevices({ 'Notes/n.md': 'hello\n' });
		await laptop.fs.rename('Notes/n.md', 'Notes/m.md');
		laptop.engine.fileRenamed('Notes/n.md', 'Notes/m.md');
		await pushed(() => phone.fs.text('Notes/m.md') === 'hello\n' && !phone.fs.files.has('Notes/n.md'));
	}, 30_000);

	test('a folder renamed', async () => {
		const { laptop, phone } = await twoDevices({ 'Old/a.md': 'a\n', 'Old/b.csv': 'b\n' });
		await laptop.fs.rename('Old/a.md', 'New/a.md');
		await laptop.fs.rename('Old/b.csv', 'New/b.csv');
		laptop.engine.folderRenamed('Old', 'New');
		await pushed(() => phone.fs.text('New/a.md') === 'a\n' && phone.fs.text('New/b.csv') === 'b\n' && !phone.fs.files.has('Old/a.md'));
	}, 30_000);

	test('a file created', async () => {
		const { laptop, phone } = await twoDevices();
		laptop.fs.put('new.csv', 'x\n');
		laptop.engine.fileChanged('new.csv');
		await pushed(() => phone.fs.text('new.csv') === 'x\n');
	}, 30_000);

	test('a note created with its text', async () => {
		const { laptop, phone } = await twoDevices();
		laptop.fs.put('Fresh.md', 'first words\n');
		laptop.engine.fileChanged('Fresh.md');
		await pushed(() => phone.fs.text('Fresh.md') === 'first words\n');
	}, 30_000);

	test("a new note's first text, typed after Obsidian made the note empty", async () => {
		const { laptop, phone } = await twoDevices();
		laptop.fs.put('Untitled.md', '');
		laptop.engine.fileChanged('Untitled.md');
		await pushed(() => phone.fs.text('Untitled.md') === '');
		laptop.fs.put('Untitled.md', 'first words\n');
		laptop.engine.fileChanged('Untitled.md');
		// The server logs a new note's first text `noteFirstLogMs` after its making, at most; then the usual margin.
		// Far under the 30 s (`noteLogMs`) it waited before.
		await pushed(() => phone.fs.text('Untitled.md') === 'first words\n', LIMITS.noteFirstLogMs + PUSHED_MS);
	}, 30_000);
});

/** A socket that never opens: the device is cut off from the push (a laptop's Wi-Fi gone, a phone asleep). */
function deadSocket(): SocketLike {
	const socket: SocketLike = { binaryType: '', readyState: 3, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => socket.onclose?.({ code: 1006, reason: '' }), 0);
	return socket;
}

/** Real time, with every wait the engine sets `by` times shorter (a 10-second wait takes 10 / `by` seconds). */
function fastClock(by: number): Clock {
	return { now: () => realClock.now(), after: (ms, fn) => realClock.after(ms / by, fn) };
}

describe('when the push alone cannot carry it', () => {
	test('a device whose socket is down still hears of a delete within seconds, by reading the log', async () => {
		world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
		const laptop = await world.setup('Arthur');
		laptop.fs.put('data.csv', 'a,b\n');
		await online(laptop);
		// Every wait the phone sets runs 20 times faster: its reading of the log while offline comes every half second.
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { socket: deadSocket, clock: fastClock(20) });
		await online(phone);
		await world.settle();
		expect(phone.fs.text('data.csv')).toBe('a,b\n');
		expect(phone.engine.connected).toBe(false);

		await laptop.fs.remove('data.csv', true);
		laptop.engine.fileDeleted('data.csv');
		await pushed(() => !phone.fs.files.has('data.csv'));
	}, 30_000);

	test("a delete pushed during a long scan is applied between the scan's files, not after all of them", async () => {
		world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
		const laptop = await world.setup('Arthur');
		laptop.fs.put('data.csv', 'a,b\n');
		await online(laptop);
		// The phone's uploads are slow: each chunk takes 200 ms, so its scan of 120 new files takes several seconds even
		// four at a time.
		let puts = 0;
		const slow = (async (input: string | URL | Request, init?: RequestInit) => {
			if (init?.method === 'PUT' && String(input).includes('/chunks/')) {
				puts++;
				await Bun.sleep(200);
			}
			return fetch(input, init);
		}) as typeof fetch;
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: slow });
		await online(phone);
		await world.settle();
		await until(() => phone.engine.connected);

		for (let i = 0; i < 120; i++) phone.fs.put(`Inbox/f${i}.csv`, `${i}\n`);
		const pass = phone.engine.syncNow();
		const before = puts;
		await until(() => puts > before + 4, 10_000);

		await laptop.fs.remove('data.csv', true);
		laptop.engine.fileDeleted('data.csv');
		await pushed(() => !phone.fs.files.has('data.csv'));
		// The scan was still going when the delete landed.
		expect(phone.engine.progress.scan).not.toBeNull();
		await pass;
	}, 60_000);
});

/** A network that counts requests by method and path (ids left out), and can make chunk uploads slow. */
function counting(slowPutMs = 0) {
	const seen: string[] = [];
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const rest = new URL(String(input)).pathname.replace(/^.*\/api\/vaults\/[^/]+\//, '').replace(/\/[^/]{12,}$/, '/<id>');
		seen.push(`${init?.method ?? 'GET'} ${rest}`);
		if (slowPutMs && init?.method === 'PUT') await Bun.sleep(slowPutMs);
		return fetch(input, init);
	}) as typeof fetch;
	return { fetch: fetcher, count: (kind: string) => seen.filter((k) => k === kind).length, reset: () => void (seen.length = 0) };
}

/** A socket closed by the server for good: this device was removed (4003). */
function refusedSocket(): SocketLike {
	const socket: SocketLike = { binaryType: '', readyState: 3, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => socket.onclose?.({ code: 4003, reason: 'revoked' }), 0);
	return socket;
}

describe('the poll while the socket is down', () => {
	/** A laptop, and a phone whose socket is `socket` and whose waits run 20 times faster; `data.csv` on both. */
	async function cutOff(socket: () => SocketLike, slowPutMs = 0) {
		world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
		const laptop = await world.setup('Arthur');
		laptop.fs.put('data.csv', 'a,b\n');
		await online(laptop);
		const net = counting(slowPutMs);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { socket, clock: fastClock(20), fetch: net.fetch });
		await online(phone);
		await world.settle();
		expect(phone.fs.text('data.csv')).toBe('a,b\n');
		return { laptop, phone, net };
	}

	test('a socket blocked where HTTP works (a proxy) backs off: no ticket for each read that gets through', async () => {
		const { phone, net } = await cutOff(deadSocket);
		await phone.engine.idle();
		net.reset();
		// 120 s of the phone's time: twelve reads of the log.
		await Bun.sleep(120_000 / 20);
		expect(net.count('GET changes')).toBeGreaterThanOrEqual(8);
		// Backoff alone (doubling to 30 s) asks about four times in a steady 120 s.
		expect(net.count('POST ticket')).toBeLessThan(10);
	}, 30_000);

	test('the network back after reads failed: the socket is tried once, at once, not at the end of its backoff', async () => {
		world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
		const laptop = await world.setup('Arthur');
		await online(laptop);
		// The phone's network: every request fails while `down`. Its socket never opens (so only reads can tell it
		// the network is back). Its waits run 10 times faster: a read each second, the backoff up to 3 s.
		let down = false;
		const tickets: number[] = [];
		let firstRead = 0;
		const net = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			if (down) throw new TypeError('fetch failed');
			if (url.endsWith('/ticket')) tickets.push(Date.now());
			const res = await fetch(input, init);
			if (url.includes('/changes?') && res.ok) firstRead ||= Date.now();
			return res;
		}) as typeof fetch;
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { socket: deadSocket, clock: fastClock(10), fetch: net });
		await online(phone);
		await phone.engine.idle();

		down = true;
		// Long enough for several failed reads, and for the socket's backoff to reach its 30 s (3 s here).
		await Bun.sleep(8_000);
		down = false;
		tickets.length = 0;
		firstRead = 0;
		await until(() => firstRead > 0, 5_000);
		await Bun.sleep(150);
		// The read that got through tried the socket: one ticket, within moments of it (the backoff alone waits up to 3 s).
		expect(tickets.filter((t) => t >= firstRead && t <= firstRead + 150)).toHaveLength(1);
	}, 30_000);

	test('a device removed (its socket refused for good) stops reading the log', async () => {
		const { phone, net } = await cutOff(refusedSocket);
		await phone.engine.idle();
		net.reset();
		await Bun.sleep(60_000 / 20);
		expect(net.count('GET changes')).toBe(0);
	}, 30_000);

	test("a poll's read during a long scan runs between the scan's files", async () => {
		const { laptop, phone } = await cutOff(deadSocket, 200);
		for (let i = 0; i < 120; i++) phone.fs.put(`Inbox/f${i}.csv`, `${i}\n`);
		const pass = phone.engine.syncNow();
		await until(() => (phone.engine.progress.scan?.done ?? 0) > 0 || phone.engine.progress.uploaded.bytes > 0, 10_000);
		await laptop.fs.remove('data.csv', true);
		laptop.engine.fileDeleted('data.csv');
		await pushed(() => !phone.fs.files.has('data.csv'));
		expect(phone.engine.progress.scan).not.toBeNull();
		await pass;
	}, 60_000);
});

describe('a long scan of edited files (each looked at on its own)', () => {
	test('a delete pushed meanwhile is applied between its files', async () => {
		const files: Record<string, string> = { 'data.csv': 'a,b\n' };
		for (let i = 0; i < 80; i++) files[`Docs/f${i}.csv`] = `${i}\n`;
		world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
		const laptop = await world.setup('Arthur');
		for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
		await online(laptop);
		const net = counting(200);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: net.fetch });
		await online(phone);
		await world.settle();
		await until(() => phone.engine.connected);

		// Every file edited (not new: so each goes the one-by-one way, several at once, and none in a batch).
		for (let i = 0; i < 80; i++) phone.fs.put(`Docs/f${i}.csv`, `${i} edited\n`);
		net.reset();
		const pass = phone.engine.syncNow();
		await until(() => net.count('PUT chunks/<id>') > 4, 10_000);
		await laptop.fs.remove('data.csv', true);
		laptop.engine.fileDeleted('data.csv');
		await pushed(() => !phone.fs.files.has('data.csv'));
		expect(phone.engine.progress.scan).not.toBeNull();
		await pass;
		expect(net.count('POST commit')).toBeGreaterThan(40);
	}, 60_000);
});

describe('files on demand', () => {
	/** The phone keeps `Lib` as placeholders of the laptop's files. */
	async function onDemand(): Promise<{ laptop: TestDevice; phone: TestDevice }> {
		const devices = await twoDevices({ 'Lib/a.md': '---\nk: 1\n---\nbody a\n', 'Lib/b.png': 'PNG b', 'Lib/c.md': 'plain c\n', 'Lib/d.md': '---\nk: 4\n---\nbody d\n' });
		await devices.phone.engine.setDeviceMode('Lib', 'demand');
		expect(await devices.phone.engine.evictIdle(0)).toBe(4);
		expect(devices.phone.engine.placeholderOf('Lib/b.png')).not.toBeNull();
		return devices;
	}

	test('a file deleted elsewhere takes its placeholder away at once', async () => {
		const { laptop, phone } = await onDemand();
		await laptop.fs.remove('Lib/b.png', true);
		laptop.engine.fileDeleted('Lib/b.png');
		await pushed(() => !phone.fs.files.has('Lib/b.png'));
	}, 30_000);

	test("two notes' properties changed elsewhere: both placeholders rewritten at once", async () => {
		const { laptop, phone } = await onDemand();
		laptop.fs.put('Lib/a.md', '---\nk: 10\n---\nbody a\n');
		laptop.fs.put('Lib/d.md', '---\nk: 40\n---\nbody d\n');
		laptop.engine.fileChanged('Lib/a.md');
		laptop.engine.fileChanged('Lib/d.md');
		await pushed(() => phone.fs.text('Lib/a.md') === '---\nk: 10\n---\n' && phone.fs.text('Lib/d.md') === '---\nk: 40\n---\n');
	}, 30_000);

	test('a file moved elsewhere from an on-demand folder into one kept here comes down whole at once', async () => {
		const { laptop, phone } = await onDemand();
		await laptop.fs.rename('Lib/b.png', 'Kept/b.png');
		laptop.engine.fileRenamed('Lib/b.png', 'Kept/b.png');
		await pushed(() => phone.fs.text('Kept/b.png') === 'PNG b');
		expect(phone.engine.placeholderOf('Kept/b.png')).toBeNull();
	}, 30_000);

	test('a placeholder deleted here is deleted everywhere without waiting for a scan', async () => {
		const { laptop, phone } = await onDemand();
		await phone.fs.remove('Lib/b.png', true);
		phone.engine.fileDeleted('Lib/b.png');
		await pushed(() => !laptop.fs.files.has('Lib/b.png'));
	}, 30_000);

	test('a placeholder renamed here moves everywhere at once', async () => {
		const { laptop, phone } = await onDemand();
		await phone.fs.rename('Lib/a.md', 'Lib/Sub/a.md');
		phone.engine.fileRenamed('Lib/a.md', 'Lib/Sub/a.md');
		await pushed(() => laptop.fs.text('Lib/Sub/a.md') === '---\nk: 1\n---\nbody a\n' && !laptop.fs.files.has('Lib/a.md'));
	}, 30_000);

	test('a placeholder moved outside Obsidian (seen as a delete and a create) moves, without waiting for a scan', async () => {
		const { laptop, phone } = await onDemand();
		await phone.fs.rename('Lib/a.md', 'Lib/Sub/a.md');
		phone.engine.fileDeleted('Lib/a.md');
		phone.engine.fileChanged('Lib/Sub/a.md');
		await pushed(() => laptop.fs.text('Lib/Sub/a.md') === '---\nk: 1\n---\nbody a\n' && !laptop.fs.files.has('Lib/a.md'));
		// Never the placeholder as the file's content, never a delete of the real file.
		expect(phone.engine.placeholderOf('Lib/Sub/a.md')).not.toBeNull();
	}, 30_000);
});
