import { expect, test } from 'bun:test';
import { PING } from '@oxidian/protocol';
import type { Api } from './api';
import { Connection } from './connection';
import type { Clock, SocketLike } from './ports';

/** A clock whose waits run only when the test says (`fire`), soonest first. */
function manualClock() {
	let now = 0;
	const timers: { at: number; fn: () => void; live: boolean }[] = [];
	const clock: Clock = {
		now: () => now,
		after(ms, fn) {
			const t = { at: now + ms, fn, live: true };
			timers.push(t);
			return () => void (t.live = false);
		}
	};
	return {
		clock,
		/** The waits set and not cancelled or run, in ms from now. */
		pending: () => timers.filter((t) => t.live).map((t) => t.at - now),
		/** Moves the clock to the next wait and runs it. */
		fire() {
			const next = timers.filter((t) => t.live).sort((a, b) => a.at - b.at)[0];
			if (!next) throw new Error('nothing waits');
			now = next.at;
			next.live = false;
			next.fn();
		}
	};
}

/** Sockets the test opens, welcomes and closes by hand; `sent` is what each was sent. */
function sockets() {
	const made: (SocketLike & { sent: unknown[] })[] = [];
	const open = () => {
		const s = { binaryType: '', readyState: 0, sent: [] as unknown[], send: (d: unknown) => void s.sent.push(d), close() {}, onopen: null, onmessage: null, onclose: null, onerror: null } as SocketLike & {
			sent: unknown[];
		};
		made.push(s);
		return s;
	};
	return { made, open };
}

const api = { ticket: async () => 't', socketUrl: () => 'ws://x' } as unknown as Api;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const welcome = (s: SocketLike) => s.onmessage?.({ data: JSON.stringify({ t: 'welcome', head: 0 }) });

test('a nudge reconnects at once, however long the backoff had grown while the network was gone', async () => {
	const time = manualClock();
	const net = sockets();
	const conn = new Connection(api, net.open, time.clock, { message() {}, frame() {}, state() {} });
	conn.start();
	await settle();
	expect(net.made.length).toBe(1);

	// The network is gone: each try fails, and the wait before the next doubles up to 30 s.
	for (let i = 0; i < 8; i++) {
		net.made.at(-1)!.onclose?.({ code: 1006, reason: '' });
		time.fire();
		await settle();
	}
	net.made.at(-1)!.onclose?.({ code: 1006, reason: '' });
	expect(time.pending()).toEqual([30_000]);
	const tries = net.made.length;

	conn.nudge();
	await settle();
	expect(net.made.length).toBe(tries + 1);
	// The 30-second retry is gone, and the next failure starts the backoff over.
	expect(time.pending()).toEqual([]);
	net.made.at(-1)!.onclose?.({ code: 1006, reason: '' });
	expect(time.pending()).toEqual([500]);
	conn.stop();
});

test('a nudge while connecting starts no second socket', async () => {
	const time = manualClock();
	const net = sockets();
	const conn = new Connection(api, net.open, time.clock, { message() {}, frame() {}, state() {} });
	conn.start();
	conn.nudge();
	await settle();
	conn.nudge();
	await settle();
	expect(net.made.length).toBe(1);
	conn.stop();
});

test('a nudge on a socket that looks open pings it, and one that doesn\'t answer in 10 s is dropped', async () => {
	const time = manualClock();
	const net = sockets();
	const states: boolean[] = [];
	const conn = new Connection(api, net.open, time.clock, { message() {}, frame() {}, state: (s) => states.push(s) });
	conn.start();
	await settle();
	welcome(net.made[0]);
	expect(conn.connected).toBe(true);

	conn.nudge();
	expect(net.made[0].sent).toEqual([PING]);
	// The next wait due is the pong's 10 s, not the regular 25-second ping.
	expect(Math.min(...time.pending())).toBe(10_000);
	time.fire();
	expect(conn.connected).toBe(false);
	expect(states).toEqual([true, false]);
	conn.stop();
});

test('a nudge that keeps the backoff (the network carries HTTP, the socket may still be blocked) tries once, then backs off further', async () => {
	const time = manualClock();
	const net = sockets();
	const conn = new Connection(api, net.open, time.clock, { message() {}, frame() {}, state() {} });
	conn.start();
	await settle();
	for (let i = 0; i < 4; i++) {
		net.made.at(-1)!.onclose?.({ code: 1006, reason: '' });
		time.fire();
		await settle();
	}
	net.made.at(-1)!.onclose?.({ code: 1006, reason: '' });
	expect(time.pending()).toEqual([8_000]);
	const tries = net.made.length;

	conn.nudge(false);
	await settle();
	expect(net.made.length).toBe(tries + 1);
	net.made.at(-1)!.onclose?.({ code: 1006, reason: '' });
	expect(time.pending()).toEqual([16_000]);
	conn.stop();
});

test('a connection the server closed for good says it has stopped', async () => {
	const time = manualClock();
	const net = sockets();
	const conn = new Connection(api, net.open, time.clock, { message() {}, frame() {}, state() {} });
	expect(conn.stopped).toBe(true);
	conn.start();
	await settle();
	expect(conn.stopped).toBe(false);
	net.made[0].onclose?.({ code: 4003, reason: 'revoked' });
	expect(conn.stopped).toBe(true);
	expect(time.pending()).toEqual([]);
});
