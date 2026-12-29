import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { SyncEngine, type AskedAlong, type AtServer, type Ports, type SocketLike } from '@oxidian/sync-client';
import { online, offline, randomBytes, until, World, type TestDevice } from './harness';

/**
 * `SyncEngine.atServer`: whether the server has exactly what a file on this disk holds. Every yes is checked against what the
 * laptop, another device, then has; and each reason is brought about, not set. The second half are the ways in which the PC
 * could believe the server has something it hasn't: each was a wrong yes while its own records counted.
 */
let world: World;
let pc: TestDevice;
let laptop: TestDevice;
/** Plays the server's answers to the PC: a status for requests this says yes to. */
let refuse: (url: string, method: string) => number | null = () => null;
/** The PC's socket takes everything and passes nothing on, though it looks open: a laptop that slept, a Wi-Fi that's gone. */
let dead = false;

beforeEach(async () => {
	refuse = () => null;
	dead = false;
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	const net = (async (input: string | URL | Request, init?: RequestInit) => {
		const status = refuse(String(input), init?.method ?? 'GET');
		if (status === 0) throw new TypeError('no network');
		return status ? Response.json(status === 413 ? { error: 'too-large' } : status === 404 ? { error: 'not-found' } : {}, { status }) : fetch(input, init);
	}) as typeof fetch;
	const socket = (url: string) => {
		const ws = new WebSocket(url);
		const send = ws.send.bind(ws);
		ws.send = ((data: string) => void (dead || send(data))) as typeof ws.send;
		let heard: ((e: MessageEvent) => void) | null = null;
		Object.defineProperty(ws, 'onmessage', { set: (fn) => (heard = fn), get: () => heard });
		ws.addEventListener('message', (e) => void (dead || heard?.(e)));
		return ws as unknown as SocketLike;
	};
	pc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'PC', undefined, { fetch: net, socket });
	await online(pc);
	await world.settle();
});
afterEach(() => world.stop());

const sha256 = (content: string | Uint8Array) => createHash('sha256').update(content).digest('hex');
async function ask(path: string, device = pc) {
	const answers = await device.engine.atServer([path], () => {
		const hash = createHash('sha256');
		return { update: (bytes) => hash.update(bytes), digest: () => hash.digest('hex') };
	});
	return answers.get(path)!;
}
/** As the plugin does for somebody who asks: a whole look, then the answer. */
async function looked(path: string) {
	await pc.engine.flush({ waitMs: 0 });
	return ask(path);
}

test('files of every kind: waiting until they have gone, then synced with the hash of their bytes', async () => {
	const files: Record<string, string | Uint8Array> = {
		'Plan.md': 'a plan\r\nwith Windows line ends\n',
		'.scratch/run/out.json': '{"a":1}',
		'.scratch/run/notes.md': 'hidden notes',
		// More than one chunk.
		'film.mp4': randomBytes(300_000, 7),
		'empty.txt': '',
		'empty.md': ''
	};
	for (const [path, content] of Object.entries(files)) pc.fs.put(path, content);
	for (const path in files) expect(await ask(path)).toEqual({ state: 'waiting' });

	await pc.engine.flush({ waitMs: 0 });
	for (const [path, content] of Object.entries(files)) expect(await ask(path)).toEqual({ state: 'synced', hash: sha256(content) });
	await world.settle();
	for (const [path, content] of Object.entries(files)) expect(sha256(laptop.fs.files.get(path)!.bytes)).toBe(sha256(content));
});

test('what is written into a synced file is waiting again, also with its old time and size', async () => {
	for (const path of ['Plan.md', '.scratch/out.json']) {
		pc.fs.put(path, 'one');
		await until(async () => (await looked(path)).state === 'synced');
		const { mtime } = pc.fs.files.get(path)!;
		pc.fs.put(path, 'two');
		pc.fs.files.get(path)!.mtime = mtime;
		expect(await ask(path)).toEqual({ state: 'waiting' });
	}
});

test("a note open in an editor: synced only once the server has what was typed and the file holds it", async () => {
	pc.fs.put('Plan.md', 'one');
	await looked('Plan.md');
	const note = (await pc.engine.openNote('Plan.md'))!;
	note.text.insert(3, ' two');
	// Typed, and not saved yet.
	expect((await ask('Plan.md')).state).toBe('waiting');
	pc.fs.put('Plan.md', 'one two');
	expect(await looked('Plan.md')).toEqual({ state: 'synced', hash: sha256('one two') });
	await world.settle();
	expect(laptop.fs.text('Plan.md')).toBe('one two');
	note.release();
});

test('an edit of a note that is not sent yet is no yes, though the file and the record agree', async () => {
	pc.fs.put('Plan.md', 'one');
	await looked('Plan.md');
	// The server takes nothing of it for now.
	refuse = (url, method) => (method === 'POST' && url.includes('/notes/') ? 500 : null);
	pc.fs.put('Plan.md', 'one two');
	expect((await looked('Plan.md')).state).not.toBe('synced');
	refuse = () => null;
	expect(await looked('Plan.md')).toEqual({ state: 'synced', hash: sha256('one two') });
});

test('a note whose bytes are not plain text: the server never has exactly those', async () => {
	pc.fs.put('Marked.md', '\uFEFFwith a mark');
	expect(await looked('Marked.md')).toEqual({ state: 'refused', reason: 'not-exact' });
	// A file kept whole has them.
	pc.fs.put('marked.csv', '\uFEFFa;b');
	expect(await looked('marked.csv')).toEqual({ state: 'synced', hash: sha256('\uFEFFa;b') });
});

test('what never leaves this device, with a file there and without', async () => {
	pc.fs.put('Code/.git/config', 'x');
	pc.fs.put('Code/main.ts', 'x');
	pc.fs.put('Code2/node_modules/a.js', 'x');
	for (const path of ['Code/main.ts', 'Code2/node_modules/a.js', '.oxidian/paired.json', '.obsidian/workspace.json']) expect(await looked(path)).toEqual({ state: 'refused', reason: 'not-synced' });
});

test('missing, deleted, kept off this device, and on demand', async () => {
	expect(await looked('Nothing.md')).toEqual({ state: 'missing' });
	for (const path of ['Gone.txt', 'Off/a.txt', 'Demand/a.txt']) pc.fs.put(path, 'text');
	await looked('Gone.txt');

	await pc.fs.remove('Gone.txt', false);
	expect(await ask('Gone.txt')).toEqual({ state: 'waiting' });
	expect(await looked('Gone.txt')).toEqual({ state: 'missing' });

	await pc.engine.setDeviceMode('Off', 'skip');
	expect(await looked('Off/a.txt')).toEqual({ state: 'refused', reason: 'kept-off' });

	pc.fs.files.get('Demand/a.txt')!.mtime -= 60_000;
	await looked('Demand/a.txt');
	await pc.engine.setDeviceMode('Demand', 'demand');
	await pc.engine.evictIdle(0);
	expect(pc.engine.placeholders()).toContain('Demand/a.txt');
	expect(await looked('Demand/a.txt')).toEqual({ state: 'refused', reason: 'placeholder' });
});

test('something newer on its way: no yes for the old content, and nothing is called missing', async () => {
	pc.fs.put('table.csv', 'old');
	expect((await looked('table.csv')).state).toBe('synced');
	await world.settle();
	// The PC can ask, and can't fetch.
	refuse = (url) => (url.includes('/changes') ? 500 : null);
	laptop.fs.put('table.csv', 'newer');
	laptop.fs.put('new.csv', 'made there');
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	expect(await ask('table.csv')).toEqual({ state: 'waiting' });
	expect(await ask('new.csv')).toEqual({ state: 'waiting' });
	refuse = () => null;
	expect(await looked('table.csv')).toEqual({ state: 'synced', hash: sha256('newer') });
	expect(await looked('new.csv')).toEqual({ state: 'synced', hash: sha256('made there') });
});

test("the server's limits: too large, over its requests for the day, and out of reach", async () => {
	pc.fs.put('there.txt', 'sent before');
	expect((await looked('there.txt')).state).toBe('synced');

	refuse = (url, method) => (method !== 'GET' && url.includes('/chunks/') ? 413 : null);
	pc.fs.put('film.mp4', randomBytes(300_000, 3));
	expect(await looked('film.mp4')).toEqual({ state: 'refused', reason: 'too-large' });

	refuse = (url, method) => (method !== 'GET' && url.includes('/chunks/') ? 429 : null);
	expect(await looked('film.mp4')).toEqual({ state: 'refused', reason: 'server-limit' });
	expect((await ask('there.txt')).state).toBe('synced');

	refuse = () => null;
	expect((await looked('film.mp4')).state).toBe('synced');
});

test('offline nothing can be told, also of what was sent; nor once sync has stopped', async () => {
	pc.fs.put('there.txt', 'sent before');
	expect((await looked('there.txt')).state).toBe('synced');
	refuse = () => 0;
	(pc.engine as unknown as { conn: { socket: { close(): void } } }).conn.socket.close();
	await until(() => !pc.engine.connected);
	for (const path of ['there.txt', 'Nothing.md']) expect(await looked(path)).toEqual({ state: 'unknown', reason: 'offline' });
	refuse = () => null;
	await offline(pc);
	expect(await ask('there.txt')).toEqual({ state: 'unknown', reason: 'sync-off' });
});

test('a file this person may only read stays here, and says so', async () => {
	const reader = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(reader);
	await world.settle();
	reader.fs.put('.obsidian/plugins/tasks/main.js', 'code');
	await reader.engine.flush({ waitMs: 0 });
	expect(await ask('.obsidian/plugins/tasks/main.js', reader)).toEqual({ state: 'refused', reason: 'read-only' });
});

test('many deletes at once wait for the person, and say so', async () => {
	const paths = Array.from({ length: 30 }, (_, i) => `n/${i}.txt`);
	for (const path of [...paths, 'stays.txt']) pc.fs.put(path, path);
	await looked('stays.txt');
	// (Its own uploads read back from the log first: one missing by then is deleted by that, with no pass to count it.)
	await world.settle();
	for (const path of paths) await pc.fs.remove(path, false);
	expect(await looked(paths[0])).toEqual({ state: 'refused', reason: 'deletes-paused' });
	expect((await ask('stays.txt')).state).toBe('synced');
});

// ── What the PC believes counts for nothing ──

/** Another device of the same person changes the vault, and the server has it. */
async function laptopDoes(change: () => unknown): Promise<void> {
	await change();
	await laptop.engine.syncNow();
	world.server.advance(31_000);
}

test('a socket that is dead and still looks open: neither what went into it nor what never came out of it', async () => {
	pc.fs.put('Plan.md', 'one');
	pc.fs.put('x.csv', 'old');
	await looked('x.csv');
	await world.settle();
	const note = (await pc.engine.openNote('Plan.md'))!;
	await Bun.sleep(300);
	dead = true;
	await laptopDoes(() => laptop.fs.put('x.csv', 'newer'));
	expect(pc.engine.connected).toBe(true);
	expect(await ask('x.csv')).toEqual({ state: 'waiting' });

	refuse = (url) => (url.includes('/files/at') ? null : 0);
	note.text.insert(3, ' two');
	pc.fs.put('Plan.md', 'one two');
	await Bun.sleep(500);
	expect((await ask('Plan.md')).state).not.toBe('synced');
	expect((await looked('Plan.md')).state).not.toBe('synced');
	// Nor when nothing gets through at all.
	refuse = () => 0;
	expect(await looked('Plan.md')).toEqual({ state: 'unknown', reason: 'offline' });
	refuse = () => null;
	expect(await looked('Plan.md')).toEqual({ state: 'synced', hash: sha256('one two') });
	expect(await looked('x.csv')).toEqual({ state: 'synced', hash: sha256('newer') });
	note.release();
});

test('over the daily limit and cut off, nothing is said of what was heard of nothing', async () => {
	pc.fs.put('t.csv', 'old');
	await looked('t.csv');
	await world.settle();
	refuse = () => 429;
	(pc.engine as unknown as { conn: { socket: { close(): void } } }).conn.socket.close();
	await until(() => !pc.engine.connected);
	await laptopDoes(() => laptop.fs.put('t.csv', 'newer'));
	expect(await looked('t.csv')).toEqual({ state: 'refused', reason: 'server-limit' });
	refuse = () => null;
	expect(await looked('t.csv')).toEqual({ state: 'synced', hash: sha256('newer') });
});

test("moved and changed elsewhere, and the move can't be done here", async () => {
	pc.fs.put('a.csv', 'old');
	await looked('a.csv');
	await world.settle();
	const rename = pc.fs.rename.bind(pc.fs);
	pc.fs.rename = async (from, to) => {
		if (from === 'a.csv') throw new Error('EBUSY');
		return rename(from, to);
	};
	await laptopDoes(async () => {
		await laptop.fs.rename('a.csv', 'b.csv');
		laptop.engine.fileRenamed('a.csv', 'b.csv');
		await laptop.engine.syncNow();
		laptop.fs.put('b.csv', 'newer');
	});
	await world.settle();
	expect(pc.fs.text('a.csv')).toBe('old');
	expect(await looked('a.csv')).toEqual({ state: 'waiting' });
	expect(await ask('b.csv')).toEqual({ state: 'waiting' });
});

test('touched here just as the newer one was to come, and its fetch fails', async () => {
	pc.fs.put('t.csv', 'old');
	await looked('t.csv');
	await world.settle();
	const stat = pc.fs.stat.bind(pc.fs);
	let looks = 0;
	pc.fs.stat = async (path) => {
		if (path === 't.csv' && ++looks === 2) {
			pc.fs.put('t.csv', 'old');
			refuse = (url) => (/\/files\/(?!at$)/.test(url) ? 500 : null);
		}
		return stat(path);
	};
	await laptopDoes(() => laptop.fs.put('t.csv', 'newer'));
	await until(() => looks > 2);
	for (let i = 0; i < 3; i++) expect((await looked('t.csv')).state).toBe(pc.fs.text('t.csv') === 'old' ? 'waiting' : 'synced');
	refuse = () => null;
	expect(await looked('t.csv')).toEqual({ state: 'synced', hash: sha256('newer') });
});

test('a note closed while sync is busy: its file is older than what was typed', async () => {
	pc.fs.put('Plan.md', 'one');
	await looked('Plan.md');
	await world.settle();
	const note = (await pc.engine.openNote('Plan.md'))!;
	await Bun.sleep(200);
	note.text.insert(3, ' two');
	await Bun.sleep(400);
	await pc.engine.idle();
	let go!: () => void;
	const busy = new Promise<void>((resolve) => (go = resolve));
	(pc.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
	note.release();
	await Bun.sleep(300);
	expect(pc.fs.text('Plan.md')).toBe('one');
	expect(await ask('Plan.md')).toEqual({ state: 'waiting' });
	go();
	await pc.engine.idle();
	await until(async () => (await looked('Plan.md')).state === 'synced');
	expect(pc.fs.text('Plan.md')).toBe('one two');
});

test("a plugin's new files that can't all be put in place", async () => {
	const folder = '.obsidian/plugins/tasks';
	await laptopDoes(() => {
		laptop.fs.put(`${folder}/main.js`, 'v1');
		laptop.fs.put(`${folder}/manifest.json`, '{"version":"1.0.0"}');
	});
	await world.settle();
	expect(await looked(`${folder}/main.js`)).toEqual({ state: 'synced', hash: sha256('v1') });
	const write = pc.fs.write.bind(pc.fs);
	pc.fs.write = async (path, ...rest) => {
		if (path.endsWith('manifest.json')) throw new Error('EBUSY');
		return write(path, ...rest);
	};
	await laptopDoes(() => {
		laptop.fs.put(`${folder}/main.js`, 'v2 now');
		laptop.fs.put(`${folder}/manifest.json`, '{"version":"2.0.0"}');
	});
	await world.settle();
	expect(pc.fs.text(`${folder}/main.js`)).toBe('v1');
	expect(await looked(`${folder}/main.js`)).toEqual({ state: 'waiting' });
});

test('changed elsewhere while it was excluded here: sync never fetches that, and it is not called synced', async () => {
	pc.fs.put('Big/x.csv', 'old');
	pc.fs.files.get('Big/x.csv')!.mtime -= 60_000;
	await looked('Big/x.csv');
	await world.settle();
	const again = async (exclusions: string[]) => {
		await pc.engine.stop();
		pc.engine = new SyncEngine({ ...(pc.engine as unknown as { ports: Ports }).ports, exclusions });
		await pc.engine.start();
	};
	await again(['Big']);
	expect(await looked('Big/x.csv')).toEqual({ state: 'refused', reason: 'not-synced' });
	await laptopDoes(() => laptop.fs.put('Big/x.csv', 'newer'));
	await world.settle();
	await again([]);
	const said = await looked('Big/x.csv');
	expect(said).toEqual(pc.fs.text('Big/x.csv') === 'old' ? { state: 'waiting' } : { state: 'synced', hash: sha256('newer') });
});

test('a note that cannot be read once more, to say why it is not there, takes nothing from the others', async () => {
	for (const path of ['Locked.md', 'Plan.md']) pc.fs.put(path, 'one');
	await looked('Plan.md');
	expect((await ask('Locked.md')).state).toBe('synced');
	pc.fs.put('Locked.md', 'two');
	const read = pc.fs.readText.bind(pc.fs);
	pc.fs.readText = (path) => (path === 'Locked.md' ? Promise.reject(new Error('EBUSY')) : read(path));
	const answers = await pc.engine.atServer(['Locked.md', 'Plan.md', 'Nothing.md'], () => {
		const hash = createHash('sha256');
		return { update: (bytes) => hash.update(bytes), digest: () => hash.digest('hex') };
	});
	expect(Object.fromEntries(answers)).toEqual({ 'Locked.md': { state: 'unknown', reason: 'unreadable' }, 'Plan.md': { state: 'synced', hash: sha256('one') }, 'Nothing.md': { state: 'missing' } });
});

test('a server from before the question, and an answer that is none', async () => {
	pc.fs.put('t.csv', 'text');
	await looked('t.csv');
	refuse = (url) => (url.includes('/files/at') ? 404 : null);
	expect(await ask('t.csv')).toEqual({ state: 'unknown', reason: 'old-server' });
	refuse = () => null;
	const filesAt = pc.engine.api.filesAt;
	pc.engine.api.filesAt = async () => new Uint8Array() as never;
	expect(await ask('t.csv')).toEqual({ state: 'unknown', reason: 'offline' });
	// It left a path out: neither synced nor missing.
	pc.engine.api.filesAt = async () => ({ files: {}, none: [], later: [] });
	expect([await ask('t.csv'), await ask('Nothing.md')]).toEqual([{ state: 'waiting' }, { state: 'waiting' }]);
	pc.engine.api.filesAt = filesAt;
});

// ── The server's own answer ──

test('files/at: as the caller sees them, in any letter case, and long notes in several goes', async () => {
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await laptop.engine.api.setPathSetting('folder', 'Journal', 'hidden');
	for (const path of ['Journal/a.md', 'Work/a.md', '.scratch/a.json']) laptop.fs.put(path, 'mine');
	const long = 'x'.repeat(1_800_000);
	for (const n of [1, 2, 3, 4]) laptop.fs.put(`Long ${n}.md`, long);
	laptop.fs.put('Longest.md', 'y'.repeat(2_200_000));
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	const paths = ['Journal/a.md', 'Work/a.md', 'work/A.md', '.scratch/a.json', 'Nothing.md'];
	expect((await laptop.engine.api.filesAt(paths)).none).toEqual(['Nothing.md']);
	expect(await basia.engine.api.filesAt(paths)).toEqual({ files: { 'Work/a.md': { kind: 'note', hash: sha256('mine'), changed: expect.any(Number) }, 'work/A.md': { kind: 'note', hash: sha256('mine'), changed: expect.any(Number) } }, none: ['Journal/a.md', '.scratch/a.json', 'Nothing.md'], later: [] });

	const longs = [1, 2, 3, 4].map((n) => `Long ${n}.md`);
	const first = await laptop.engine.api.filesAt(longs);
	expect([Object.keys(first.files), first.later]).toEqual([longs.slice(0, 3), longs.slice(3)]);
	const answers = await laptop.engine.atServer([...longs, 'Longest.md'], () => {
		const hash = createHash('sha256');
		return { update: (bytes) => hash.update(bytes), digest: () => hash.digest('hex') };
	});
	for (const path of longs) expect(answers.get(path)).toEqual({ state: 'synced', hash: sha256(long) });
	expect(answers.get('Longest.md')).toEqual({ state: 'unknown', reason: 'large-note' });
});

/** For `atServer`: signs that a test sets, how often files were read, and what was told before the end. */
function along(sign: (path: string) => string | null, more: Partial<AskedAlong> = {}) {
	const told: ReadonlyMap<string, AtServer>[] = [];
	const read: string[] = [];
	const asked: AskedAlong = { reads: new Map(), sign: async (path) => sign(path), goOn: async () => true, isDue: () => false, soFar: (answers) => void told.push(answers), ...more };
	const find = (...paths: string[]) =>
		pc.engine.atServer(
			paths,
			(path) => {
				read.push(path);
				const hash = createHash('sha256');
				return { update: (bytes) => hash.update(bytes), digest: () => hash.digest('hex') };
			},
			asked
		);
	return { asked, told, read, find };
}

test('a file that is as it was is not read again, and the server is asked about it all the same', async () => {
	const signs: Record<string, string | null> = { 'Plan.md': 'a', 'out.json': 'a', 'New.md': null };
	for (const path in signs) pc.fs.put(path, `one ${path}`);
	const paths = Object.keys(signs);
	await until(async () => (await Promise.all(paths.map(looked))).every((is) => is.state === 'synced'));
	const { find, read } = along((path) => signs[path]);
	const synced = new Map(paths.map((path) => [path, { state: 'synced', hash: sha256(`one ${path}`) } as AtServer]));
	expect(await find(...paths)).toEqual(synced);
	expect(await find(...paths)).toEqual(synced);
	// (Of the third nothing is known but by reading it.)
	expect(read).toEqual([...paths, 'New.md']);

	// Out of reach: what was read says nothing of the server.
	refuse = (url) => (url.endsWith('/files/at') ? 0 : null);
	expect([...(await find(...paths)).values()].map((is) => is.state)).toEqual(['unknown', 'unknown', 'unknown']);
	refuse = () => null;

	// Written again: read again, and not yet there.
	for (const path of paths) pc.fs.put(path, `two ${path}`);
	signs['Plan.md'] = signs['out.json'] = 'b';
	read.length = 0;
	expect([...(await find(...paths)).values()]).toEqual([{ state: 'waiting' }, { state: 'waiting' }, { state: 'waiting' }]);
	expect(read).toEqual(paths);
});

test('changed elsewhere: a file that is as it was here is not called synced', async () => {
	pc.fs.put('out.json', 'one');
	await until(async () => (await looked('out.json')).state === 'synced');
	await world.settle();
	const { find } = along(() => 'a');
	expect((await find('out.json')).get('out.json')!.state).toBe('synced');
	// It never comes here.
	refuse = (url) => (/\/files\/(?!at$)|\/changes|\/chunks/.test(url) ? 500 : null);
	dead = true;
	laptop.fs.put('out.json', 'two');
	await laptop.engine.flush({ waitMs: 0 });
	expect((await ask('out.json', laptop)).state).toBe('synced');
	expect((await find('out.json')).get('out.json')!.state).toBe('waiting');
	dead = false;
});

test('written while it was read: that reading is kept for nobody', async () => {
	pc.fs.put('out.json', 'one');
	await until(async () => (await looked('out.json')).state === 'synced');
	let times = 0;
	const { asked, find, read } = along(() => String(times++));
	await find('out.json');
	expect(asked.reads.size).toBe(0);
	await find('out.json');
	expect(read.length).toBe(2);
	// Nor is an earlier one, once the file is no longer as it was.
	asked.reads.set('out.json', { sign: 'x', content: 'x', bytes: 'x' });
	await find('out.json');
	expect(asked.reads.size).toBe(0);
});

test('written while it was read: what was read of it is no content it had', async () => {
	const [one, two] = [randomBytes(300_000, 1), randomBytes(300_000, 2)];
	pc.fs.put('film.mp4', one);
	await until(async () => (await looked('film.mp4')).state === 'synced');
	pc.fs.files.get('film.mp4')!.mtime -= 5000;
	let pieces = 0;
	const answers = await pc.engine.atServer(['film.mp4'], () => ({ update: () => void (pieces++ === 0 && pc.fs.put('film.mp4', two)), digest: () => '' }));
	expect(answers.get('film.mp4')).toEqual({ state: 'waiting' });
});

test('a large file is not read on while others have their turn, nor for nobody', async () => {
	pc.fs.put('film.mp4', randomBytes(300_000, 7));
	await until(async () => (await looked('film.mp4')).state === 'synced');
	let turns = 0;
	let pieces = 0;
	const { asked } = along(() => null, { goOn: async () => (await Bun.sleep(5), ++turns < 4) });
	const answers = await pc.engine.atServer(['film.mp4'], () => ({ update: () => pieces++, digest: () => '' }), asked);
	expect([pieces, answers.size]).toEqual([3, 1]);
	expect(answers.get('film.mp4')!.state).toBe('unknown');
});

test('what was found so far is told when it is due, but not over and over while the server cannot be reached; and nothing is read for nobody', async () => {
	const paths = ['a.json', 'b.json', 'c.json', 'd.json'];
	for (const path of paths) pc.fs.put(path, path);
	await until(async () => (await Promise.all(paths.map(looked))).every((is) => is.state === 'synced'));
	let requests = 0;
	refuse = (url) => (url.endsWith('/files/at') && requests++, null);
	const { told, find } = along(() => null, { isDue: () => true });
	expect((await find(...paths)).size).toBe(4);
	expect(told.flatMap((answers) => [...answers.keys()])).toEqual(paths.slice(0, 3));
	expect(told.flatMap((answers) => [...answers.values()].map((is) => is.state))).toEqual(['synced', 'synced', 'synced']);
	const before = requests;
	refuse = (url) => (url.endsWith('/files/at') ? (requests++, 0) : null);
	expect([...(await find(...paths)).values()].map((is) => is.state)).toEqual(['unknown', 'unknown', 'unknown', 'unknown']);
	expect(requests - before).toBeLessThanOrEqual(2);
	refuse = () => null;

	let wanted = 2;
	const left = along(() => null, { goOn: async () => wanted-- > 0 });
	await left.find(...paths);
	expect(left.read.length).toBeLessThanOrEqual(1);
});
