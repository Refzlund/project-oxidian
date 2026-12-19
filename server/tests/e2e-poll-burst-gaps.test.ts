import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { realClock, type Clock, type SocketLike } from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';

/**
 * The engine's reading of the log while its socket is down, its `nudge`, and its gathering of vault events into
 * bursts: the parts a mutation run found ungraded (`mut-out/file-sync.md`, gaps 7 and 10 to 13). As in
 * `e2e-push-path`, no `settle()` after the change under test: what the other device shows came from the path the
 * test is about.
 */
let world: World;
afterEach(() => world?.stop());

/** How long a change may take to show on the other device. Generous for a loaded test machine. */
const PUSHED_MS = 3_000;

/** A socket that never opens: the device is cut off from the push (a laptop's Wi-Fi gone, a proxy blocking it). */
function deadSocket(): SocketLike {
	const socket: SocketLike = { binaryType: '', readyState: 3, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => socket.onclose?.({ code: 1006, reason: '' }), 0);
	return socket;
}

/** A real WebSocket to the server, as the engine's default makes one. */
function realSocket(url: string): SocketLike {
	return new WebSocket(url) as unknown as SocketLike;
}

/** Real time, with every wait the engine sets `by` times shorter (a 10-second wait takes 10 / `by` seconds). */
function fastClock(by: number): Clock {
	return { now: () => realClock.now(), after: (ms, fn) => realClock.after(ms / by, fn) };
}

/** A laptop with `files`, and a phone joined with `options`, both online and synced by a full pass. */
async function twoDevices(files: Record<string, string>, options: Parameters<World['join']>[4] = {}): Promise<{ laptop: TestDevice; phone: TestDevice }> {
	world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
	const laptop = await world.setup('Arthur');
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await online(laptop);
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, options);
	await online(phone);
	await world.settle();
	for (const [path, text] of Object.entries(files)) expect(phone.fs.text(path)).toBe(text);
	return { laptop, phone };
}

describe('the poll while the socket is down', () => {
	// M11: every other poll test uses a socket that never connects; the common case is one that drops while running.
	test('a socket that drops after it was connected: the log is read by the poll, not left until it is back', async () => {
		// The phone's first sockets are real; once `cut`, every new one fails (the Wi-Fi changed behind a proxy).
		let cut = false;
		let live: SocketLike | null = null;
		const socket = (url: string): SocketLike => {
			if (cut) return deadSocket();
			live = realSocket(url);
			return live;
		};
		// Every wait the phone sets runs 20 times faster: its poll comes every half second.
		const { laptop, phone } = await twoDevices({ 'data.csv': 'a,b\n' }, { socket, clock: fastClock(20) });
		await until(() => phone.engine.connected);

		// The socket drops as a dead network drops it (1006), not closed by either end.
		cut = true;
		const dropped = live as unknown as SocketLike;
		const onclose = dropped.onclose;
		dropped.onclose = null;
		dropped.close();
		onclose?.({ code: 1006, reason: '' });
		await until(() => !phone.engine.connected);

		await laptop.fs.remove('data.csv', true);
		laptop.engine.fileDeleted('data.csv');
		await until(() => !phone.fs.files.has('data.csv'), PUSHED_MS);
		expect(phone.engine.connected).toBe(false);
	}, 30_000);

	// M23: a read that cannot reach the server while offline is expected, so it is no error.
	test('reads that fail while offline report nothing: no error, no last error', async () => {
		let down = false;
		const net = (async (input: string | URL | Request, init?: RequestInit) => {
			if (down) throw new TypeError('fetch failed');
			return fetch(input, init);
		}) as typeof fetch;
		let polls = 0;
		const { phone } = await twoDevices(
			{ 'data.csv': 'a,b\n' },
			{ socket: deadSocket, clock: fastClock(20), fetch: net, trace: (event) => void (event === 'poll' && polls++) }
		);
		await phone.engine.idle();
		expect(phone.engine.progress.lastError).toBeNull();
		const before = phone.events.length;

		down = true;
		const from = polls;
		// Five polls' worth of failed reads (one each half second here).
		await until(() => polls >= from + 5, 10_000);
		await phone.engine.idle();
		down = false;

		expect(phone.events.slice(before).filter((e) => e.type === 'error')).toEqual([]);
		expect(phone.engine.progress.lastError).toBeNull();
	}, 30_000);
});

describe("the engine's nudge (the network back, the app in front again)", () => {
	// M16: the nudge's own read of the log, graded where only it can bring the change (the socket stays down).
	test('reads the log at once, not at the next poll', async () => {
		const polls: number[] = [];
		const { laptop, phone } = await twoDevices(
			{ 'data.csv': 'a,b\n' },
			{ socket: deadSocket, trace: (event) => void (event === 'poll' && polls.push(Date.now())) }
		);
		// Right after a poll (real time: every 10 s), so the next one is far off.
		const seen = polls.length;
		await until(() => polls.length > seen, 15_000);

		await laptop.fs.remove('data.csv', true);
		laptop.engine.fileDeleted('data.csv');
		await laptop.engine.idle();
		phone.engine.nudge();
		await until(() => !phone.fs.files.has('data.csv'), PUSHED_MS);
		expect(Date.now() - polls[polls.length - 1]).toBeLessThan(LIMITS.offlinePollMs);
	}, 40_000);

	// M15: the nudge's reconnect, graded where the socket's grown backoff would otherwise wait seconds.
	test('reconnects the socket at once, not at the end of its grown backoff', async () => {
		let blocked = true;
		const tickets: number[] = [];
		const net = (async (input: string | URL | Request, init?: RequestInit) => {
			if (String(input).endsWith('/ticket')) tickets.push(Date.now());
			return fetch(input, init);
		}) as typeof fetch;
		// Waits 10 times faster: the backoff reaches its 30 s (3 s here) within about 3 s.
		const socket = (url: string): SocketLike => (blocked ? deadSocket() : realSocket(url));
		const { phone } = await twoDevices({ 'data.csv': 'a,b\n' }, { socket, clock: fastClock(10), fetch: net });
		await Bun.sleep(5_000);
		expect(phone.engine.connected).toBe(false);

		// Just after a retry asked for its ticket (its socket failed at once): the next retry is the full backoff off.
		const seen = tickets.length;
		await until(() => tickets.length > seen, 5_000);
		await Bun.sleep(50);
		blocked = false;
		const nudged = Date.now();
		phone.engine.nudge();
		await until(() => phone.engine.connected, 1_000);
		expect(tickets.filter((t) => t >= nudged)).toHaveLength(1);
	}, 30_000);
});

describe('bursts of vault events', () => {
	// M25: without the cap, events closer than `BURST_MS` keep the burst gathering for as long as they come.
	test('a file rewritten without pause holds nothing else back: a burst goes after at most BURST_MAX_MS', async () => {
		// The phone's waits run 4 times slower: a burst ends after 200 ms of quiet, so a loaded machine's late timer
		// cannot end the stream's burst by itself. Its cap (500 ms, by the clock's time) is unchanged.
		const slow: Clock = { now: () => realClock.now(), after: (ms, fn) => realClock.after(ms * 4, fn) };
		const { laptop, phone } = await twoDevices({ 'log.txt': '0\n', 'a.csv': 'a\n' }, { clock: slow });
		await phone.engine.idle();

		// A tool rewrites `log.txt` every 30 ms for 6 s.
		let streaming = true;
		const stream = (async () => {
			for (let i = 1; streaming; i++) {
				phone.fs.put('log.txt', `${i}\n`);
				phone.engine.fileChanged('log.txt');
				await Bun.sleep(30);
			}
		})();
		const stop = setTimeout(() => (streaming = false), 6_000);
		try {
			await Bun.sleep(300);
			phone.fs.put('a.csv', 'a changed\n');
			phone.engine.fileChanged('a.csv');
			const changed = Date.now();
			await until(() => laptop.fs.text('a.csv') === 'a changed\n', 4_000);
			console.log(`a.csv went up ${Date.now() - changed} ms after its change, the stream still going`);
			expect(streaming).toBe(true);
		} finally {
			streaming = false;
			clearTimeout(stop);
			await stream;
		}
	}, 30_000);

	// M26: work queued after gathered events must not overtake them. Graded through the timing of a slow download
	// queued after the events, because a move, a restore or a pass looks at its own files again, so their end states
	// cannot tell the two orders apart (measured: a gathered edit or delete against a read bringing an edit, a delete
	// or a rename ends the same either way). Not a read of the log: a burst reads the pushed log before its files on
	// purpose (`pullWanted`), so a read overtakes it either way.
	test('an edit gathered in a burst goes up before a slow download asked for after it', async () => {
		// Once `slow`, each chunk the phone downloads takes 4 s.
		let slow = false;
		const net = (async (input: string | URL | Request, init?: RequestInit) => {
			if (slow && (init?.method ?? 'GET') === 'GET' && String(input).includes('/chunks/')) await Bun.sleep(4_000);
			return fetch(input, init);
		}) as typeof fetch;
		const { laptop, phone } = await twoDevices({ 'a.csv': 'a\n', 'x.csv': 'old\n', 'Lib/b.png': 'PNG b' }, { fetch: net });
		await until(() => laptop.engine.connected && phone.engine.connected);
		// `Lib/b.png` is a placeholder on the phone, to be downloaded slowly.
		await phone.engine.setDeviceMode('Lib', 'demand');
		expect(await phone.engine.evictIdle(0)).toBe(1);
		await phone.engine.idle();
		slow = true;

		// The first event goes at once and starts a burst; the edit to `x.csv` gathers behind it; then the download.
		phone.fs.put('a.csv', 'a2\n');
		phone.engine.fileChanged('a.csv');
		phone.fs.put('x.csv', 'new\n');
		phone.engine.fileChanged('x.csv');
		const download = phone.engine.downloadNow('Lib/b.png');

		await until(() => laptop.fs.text('x.csv') === 'new\n', 2_500);
		// The download was still under way: the edit went before it, not after.
		expect(phone.engine.placeholderOf('Lib/b.png')).not.toBeNull();
		expect(await download).toBe(true);
		expect(phone.fs.text('Lib/b.png')).toBe('PNG b');
	}, 30_000);
});
