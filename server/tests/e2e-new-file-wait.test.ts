import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { SocketLike } from '@oxidian/sync-client';
import { pairingOf, startFrom, stateOf, type Run, type RunOptions } from './kill-at-every-step';
import { online, randomBytes, until, World, type TestDevice } from './harness';

/*
	──────────────────────────────
	  A new picture, as its device stops and starts
	──────────────────────────────
	Ada's phone sends a new picture, and Obsidian ends there before it says that its edits are in too, or the phone only sleeps. With real
	devices; what the server makes of it is in new-file-wait.test.ts.
*/
setDefaultTimeout(60_000);

const PICTURE = 'Pics/boat.png';
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let ben: TestDevice;
/** The phone as it's started again. */
let next: Run | undefined;
/** Nothing gets from the phone to the server any more, nor back. */
let isGone: boolean;
/** The server takes no file and no note of it for now: it has had too many. */
let isStuck: boolean;
/** The marks that went to the server from the phone's last start. */
let marks: { n: number; run?: string; caughtUp?: true }[];

/** The phone's line. `socket`: false: none can be had. */
const line = (socket = true): NonNullable<RunOptions['ports']> => ({
	fetch: (async (input: string, init?: RequestInit) => {
		if (isGone) throw new TypeError('Failed to fetch');
		if (isStuck && init?.method === 'POST' && /\/(commit|notes\/.*)$/.test(input)) return Response.json({ error: 'rate-limited' }, { status: 429 });
		if (input.endsWith('/mark')) marks.push(JSON.parse(init!.body as string));
		const answer = await fetch(input, init);
		if (isGone) throw new TypeError('Failed to fetch');
		return answer;
	}) as typeof fetch,
	socket: (url) => {
		const ws = new WebSocket(socket ? url : 'ws://127.0.0.1:1/none');
		const send = ws.send.bind(ws);
		ws.send = (data) => {
			if (isGone) return;
			if (typeof data === 'string' && data.startsWith('{"t":"mark"')) marks.push(JSON.parse(data));
			send(data as string);
		};
		return ws as unknown as SocketLike;
	}
});

beforeEach(async () => {
	[isGone, isStuck, next, marks] = [false, false, undefined, []];
	world = new World();
	laptop = await world.setup('Ada');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Ada', "Ada's phone", undefined, line() as never);
	await online(phone);
	ben = await world.join(await laptop.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
	await online(ben);
	save('Trip.md', 'A trip\n');
	await world.settle();
	await until(() => phone.engine.connected);
});
afterEach(async () => {
	await next?.engine.stop();
	await world.stop();
});

const save = (path: string, content: string | Uint8Array, d: Pick<TestDevice, 'fs' | 'engine'> = phone) => {
	d.fs.put(path, content);
	d.engine.fileChanged(path);
};
const waiting = () => world.server.core(world.vault)['sql'].all('SELECT path FROM files WHERE wait_device IS NOT NULL AND deleted = 0').map((f) => f.path);
/** The phone sends the picture, and is cut off as the server has it. */
async function sends(path = PICTURE) {
	const { api } = phone.engine;
	const { commit } = api;
	api.commit = async (ops, marker) => {
		const results = await commit(ops, marker);
		if (ops.some((op) => op.op === 'put')) isGone = true;
		return results;
	};
	save(path, randomBytes(9000, 7));
	await until(() => isGone, 8000);
	api.commit = commit;
	expect(waiting()).toEqual([path]);
}
/** Obsidian ends on the phone, and is opened again. `there`: what it had saved before it ended. */
async function endsAndStarts(there: Record<string, string> = {}, socket = true) {
	for (const [path, text] of Object.entries(there)) phone.fs.put(path, text);
	const state = stateOf(phone);
	const pairing = pairingOf(phone);
	phone.online = false;
	await phone.engine.stop();
	[isGone, marks] = [false, []];
	next = startFrom(state, pairing, { ports: line(socket) });
	await next.engine.start();
	await next.engine.syncNow();
	await next.engine.idle();
	if (socket) await until(() => next!.engine.connected);
	await Bun.sleep(400);
}
const benHas = async (path = PICTURE) => {
	await world.settle();
	return ben.fs.files.has(path);
};
const list = async () => (await laptop.engine.api.heldFiles()).map(({ path, unclear }) => [path, unclear]);
/** How often Ada is told on her laptop that something waits for her. */
const told = () => {
	let n = 0;
	laptop.engine.on('waits-to-be-shared', () => void n++);
	return () => n;
};

for (const [how, socket] of [
	['', true],
	[', with no socket', false]
] as const) {
	test(`Obsidian ended after the note was saved: the picture goes by itself at the next start${how}`, async () => {
		const news = told();
		await sends();
		await endsAndStarts({ 'Trip.md': 'A trip\n![[boat.png]]\n' }, socket);
		expect(await benHas()).toBe(true);
		expect(ben.fs.text('Trip.md')).toBe('A trip\n![[boat.png]]\n');
		expect([await list(), news()]).toEqual([[], 0]);
	});

	test(`it ended before the note was: the picture waits for its owner, who is told once, and goes once a note shows it${how}`, async () => {
		const news = told();
		// (An edit is counted, so that a device with no socket has something to say.)
		const live = (await phone.engine.openNote('Trip.md'))!;
		live.text.insert(0, 'My ');
		await until(() => laptop.fs.text('Trip.md') === 'My A trip\n');
		live.close();
		await sends();
		await endsAndStarts({}, socket);
		expect([await benHas(), await list(), news()]).toEqual([false, [[PICTURE, true]], 1]);
		save('Trip.md', 'A trip\n![[boat.png]]\n', next);
		await next!.engine.syncNow();
		expect([await benHas(), await list(), news()]).toEqual([true, [], 1]);
	});
}

test('the note that shows the picture can not go up yet: nothing is decided until it can', async () => {
	const news = told();
	await sends();
	isStuck = true;
	// (Its look at the folder stops at what comes first, and has not come to the note.)
	const others = Array.from({ length: 30 }, (_, i) => [`Day ${i}.md`, `Day ${i}\n`]);
	await endsAndStarts({ ...Object.fromEntries(others), 'Trip.md': 'A trip\n![[boat.png]]\n' });
	expect([await benHas(), await list(), marks]).toEqual([false, [[PICTURE, undefined]], []]);
	isStuck = false;
	await next!.engine.syncNow();
	await next!.engine.idle();
	expect([await benHas(), await list(), news()]).toEqual([true, [], 0]);
});

test('the phone only slept: it is the same start, and the picture goes as if nothing had been', async () => {
	await sends();
	const { conn } = phone.engine as unknown as { conn: { socket: { close(): void } | null } };
	conn.socket?.close();
	await until(() => !phone.engine.connected);
	marks = [];
	isGone = false;
	await until(() => phone.engine.connected, 20_000);
	await until(() => waiting().length === 0, 8000);
	expect([await benHas(), await list()]).toEqual([true, []]);
	expect(new Set(marks.map((mark) => mark.run))).toEqual(new Set([phone.engine.api.run]));
});

test('nothing waits: the next start sends no mark for it, and one more goes for what does', async () => {
	await endsAndStarts();
	expect(marks).toEqual([]);
	await next!.engine.stop();
	await online(phone);
	await until(() => phone.engine.connected);
	await sends();
	await endsAndStarts();
	expect(marks).toEqual([{ t: 'mark', n: expect.any(Number), run: next!.engine.api.run, caughtUp: true } as never]);
});
