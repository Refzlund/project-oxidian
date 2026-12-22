import { expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { Api } from './api';
import { Connection } from './connection';
import type { Clock, SessionSource, SocketLike } from './ports';

/** How an agent's machine keeps signed in, and how seldom it tries a socket that never gets through. */

const device = { server: 'https://s', vault: 'v', personId: 'p', deviceId: 'd' };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** An `Api` with a workspace key: `good` decides which tokens the server takes, `signIn` what the key answers. */
function agentApi(options: { good: (token: string) => boolean; signIn: () => Promise<string> }) {
	const seen = { signIns: 0, requests: [] as string[], out: [] as string[] };
	const source: SessionSource = {
		async signIn() {
			seen.signIns++;
			return { token: await options.signIn(), expires: Date.now() + 600_000 };
		}
	};
	const api = new Api(
		async (_url, init) => {
			const token = new Headers(init?.headers).get('authorization')!.replace('Bearer ', '');
			seen.requests.push(token);
			return options.good(token) ? answer(200, { files: [], head: 1 }) : answer(401, { error: 'unauthorized' });
		},
		device,
		source
	);
	api.onSignedOut = (code) => seen.out.push(code);
	return { api, seen };
}

test('several requests at once sign in once, so a machine the server had dropped joins again once', async () => {
	const { api, seen } = agentApi({ good: () => true, signIn: async () => (await Bun.sleep(5), 't') });
	await Promise.all([api.snapshot(), api.snapshot(), api.snapshot()]);
	expect(seen.signIns).toBe(1);
});

test('a session refused before its time is made again with the key, and the request repeated once', async () => {
	let n = 0;
	const { api, seen } = agentApi({ good: (t) => t === 't2', signIn: async () => `t${++n}` });
	expect((await api.snapshot()).head).toBe(1);
	expect(seen.requests).toEqual(['t1', 't2']);
	expect(seen.out).toEqual([]);
});

test('a key that is no use is told once, and nothing is asked again until the next start', async () => {
	const { api, seen } = agentApi({ good: () => true, signIn: () => Promise.reject(new SyncError('agent-ended')) });
	for (let i = 0; i < 3; i++) expect(await api.snapshot().catch((e: SyncError) => e.code)).toBe('agent-ended');
	expect([seen.signIns, seen.requests, seen.out]).toEqual([1, [], ['agent-ended']]);
	api.tryKeyAgain();
	await api.snapshot().catch(() => {});
	expect(seen.signIns).toBe(2);
});

test('a sign-in the network failed is no verdict on the key', async () => {
	let down = true;
	const { api, seen } = agentApi({ good: () => true, signIn: () => (down ? Promise.reject(new SyncError('network', 0)) : Promise.resolve('t')) });
	expect(await api.snapshot().catch((e: SyncError) => e.code)).toBe('network');
	down = false;
	expect((await api.snapshot()).head).toBe(1);
	expect(seen.out).toEqual([]);
});

/** A connection whose waits run by hand, counting the tickets it asks for. */
function connection(giveUp: boolean) {
	let now = 0;
	let timers: { at: number; fn: () => void }[] = [];
	const clock: Clock = {
		now: () => now,
		after(ms, fn) {
			const t = { at: now + ms, fn };
			timers.push(t);
			return () => void (timers = timers.filter((x) => x !== t));
		}
	};
	const made: SocketLike[] = [];
	const seen = { tickets: 0 };
	const api = { ticket: async () => (seen.tickets++, 't'), socketUrl: () => 'ws://x' } as unknown as Api;
	const open = () => {
		const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
		made.push(s);
		return s;
	};
	const conn = new Connection(api, open, clock, { message() {}, frame() {}, state() {} }, giveUp);
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
	return {
		conn,
		made,
		seen,
		settle,
		/** Runs every wait due in the next `ms`. */
		async pass(ms: number) {
			const end = now + ms;
			for (;;) {
				const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
				if (!next) break;
				now = next.at;
				timers = timers.filter((t) => t !== next);
				next.fn();
				await settle();
			}
			now = end;
		},
		refuse: () => made.at(-1)!.onclose?.({ code: 1006, reason: '' }),
		welcome: () => made.at(-1)!.onmessage?.({ data: '{"t":"welcome","head":0}' })
	};
}

async function refuseFor(c: ReturnType<typeof connection>, ms: number, step: number): Promise<void> {
	for (let t = 0; t < ms; t += step) {
		c.refuse();
		await c.pass(step);
	}
}

test('a socket a proxy never lets through is tried once an hour, not every half minute', async () => {
	const c = connection(true);
	c.conn.start();
	await c.settle();
	await refuseFor(c, 60_000, 1_000);
	expect(c.conn.blocked).toBe(true);
	expect(c.seen.tickets).toBe(5);
	// HTTP coming back says nothing about the socket.
	c.conn.nudge(false);
	await c.settle();
	expect(c.seen.tickets).toBe(5);
	await refuseFor(c, 3 * 3_600_000, 60_000);
	expect(c.seen.tickets).toBe(8);
	// The network itself changed: tried anew.
	c.refuse();
	c.conn.nudge();
	await c.settle();
	expect(c.seen.tickets).toBe(9);
	c.conn.stop();
});

test('a socket that worked once keeps being tried as ever, and so does everyone’s without that choice', async () => {
	for (const [giveUp, welcomed] of [
		[true, true],
		[false, false]
	]) {
		const c = connection(giveUp);
		c.conn.start();
		await c.settle();
		if (welcomed) c.welcome();
		await refuseFor(c, 10 * 60_000, 1_000);
		expect(c.conn.blocked).toBe(false);
		expect(c.seen.tickets).toBeGreaterThan(20);
		c.conn.stop();
	}
});

test('a socket that neither opens nor closes counts as one that didn’t get through', async () => {
	const c = connection(true);
	c.conn.start();
	await c.settle();
	await c.pass(10 * 60_000);
	expect(c.conn.blocked).toBe(true);
	c.conn.stop();
});
