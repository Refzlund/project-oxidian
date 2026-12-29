import { afterEach, expect, test } from 'bun:test';
import type { CommitOp } from '@oxidian/protocol';
import { claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { offline, online, World, type TestDevice } from './harness';

/** Each move goes to the server with how far its device had read the log when the file was moved, however late it's sent. */
const line = { down: false, noCommits: false, slow: 0, sockets: new Set<WebSocket>() };
/** What the phone told of its moves, by the new path. */
const told = new Map<string, number | undefined>();
const ports = {
	fetch: (async (url: string, init?: RequestInit) => {
		if (line.down || (line.noCommits && String(url).endsWith('/commit'))) throw new TypeError('offline');
		if (line.slow && String(url).includes('/chunks/')) await Bun.sleep(line.slow);
		if (String(url).endsWith('/commit')) for (const op of (JSON.parse(init!.body as string) as { ops: CommitOp[] }).ops) if (op.op === 'rename' || op.op === 'folder') told.set(op.to, op.read);
		return fetch(url, init);
	}) as typeof fetch,
	socket: (url: string) => {
		if (line.down) throw new TypeError('offline');
		const real = new WebSocket(url);
		line.sockets.add(real);
		return real as never;
	}
};
let world: World;
afterEach(() => world.stop());

async function begin() {
	Object.assign(line, { down: false, noCommits: false, slow: 0 });
	line.sockets.clear();
	told.clear();
	world = new World();
	const laptop = await world.setup('Ada');
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('device'), deviceName: "Ada's phone" }, keys);
	const phone = await world.joined('Ada', info, keys, ports);
	for (const d of [laptop, phone]) await online(d);
	for (const name of ['a', 'b', 'c']) laptop.fs.put(`Notes/${name}.md`, `${name}\n`);
	laptop.fs.put('Kept/d.md', 'd\n');
	laptop.fs.put('Kept/e.md', 'e\n');
	await world.settle();
	await phone.engine.setDeviceMode('Notes', 'demand');
	await world.settle(2);
	await phone.engine.evictIdle(0);
	await world.settle(2);
	expect(phone.engine.placeholderOf('Notes/a.md')).not.toBeNull();
	/** The phone's Oxidian anew, with the vault and the store as they are. */
	const again = async () => {
		world.devices.splice(world.devices.indexOf(phone), 1);
		return world.joined('Ada', info, keys, { ...ports, fs: phone.fs, store: phone.store });
	};
	return { laptop, phone, again };
}
/** The phone's line is down from now on, while something else comes to the log. Returns how far it had read. */
async function cut(laptop: TestDevice, phone: TestDevice, elsewhere = 'Other/new.md') {
	line.down = true;
	for (const socket of line.sockets) socket.close();
	phone.online = false;
	const then = readBy(phone);
	laptop.fs.put(elsewhere, 'new\n');
	await world.settle(2);
	return then;
}
async function back(phone: TestDevice) {
	// (Each move has had its turn, and waits for the line.)
	await phone.engine.idle();
	Object.assign(line, { down: false, noCommits: false });
	await online(phone);
	await world.settle(6);
}
const readBy = (d: TestDevice) => (d.engine as unknown as { position: number }).position;
/** As Obsidian does: on the disk, then told. */
async function move(d: TestDevice, from: string, to: string) {
	await d.fs.rename(from, to);
	d.engine.fileRenamed(from, to);
}

test('moves made while the line is down', async () => {
	const { laptop, phone } = await begin();
	const then = await cut(laptop, phone);
	await move(phone, 'Notes/a.md', 'Moved/a.md');
	await move(phone, 'Kept/d.md', 'Moved/d.md');
	await phone.fs.rename('Kept/e.md', 'Folder/e.md');
	phone.engine.folderRenamed('Kept', 'Folder');
	await Bun.sleep(50);
	await back(phone);
	expect(readBy(phone)).toBeGreaterThan(then);
	expect(Object.fromEntries(told)).toEqual({ 'Moved/a.md': then, 'Moved/d.md': then, Folder: then, 'Folder/e.md': then });
	expect([...laptop.fs.files.keys()].filter((path) => /^(Moved|Folder)/.test(path)).sort()).toEqual(['Folder/e.md', 'Moved/a.md', 'Moved/d.md']);
});

test('a move with the line up, and one made before the log was read on', async () => {
	const { laptop, phone } = await begin();
	const first = readBy(phone);
	await move(phone, 'Kept/d.md', 'Moved/d.md');
	await world.settle(3);
	expect(told.get('Moved/d.md')).toBe(first);
	const second = readBy(phone);
	await phone.fs.rename('Kept/e.md', 'Folder/e.md');
	phone.engine.folderRenamed('Kept', 'Folder');
	await world.settle(3);
	expect([told.get('Folder'), told.get('Folder/e.md')]).toEqual([second, second]);

	line.slow = 40;
	const then = readBy(phone);
	for (let i = 0; i < 20; i++) laptop.fs.put(`Pictures/${i}.png`, crypto.getRandomValues(new Uint8Array(900)));
	const reading = world.settle(1);
	for (let i = 0; i < 400 && !phone.fs.files.has('Pictures/2.png'); i++) await Bun.sleep(5);
	// In the middle of it: some are here, the others aren't, and the log isn't read to there yet.
	const here = [...phone.fs.files.keys()].filter((path) => path.startsWith('Pictures/')).length;
	expect(here).toBeGreaterThan(0);
	expect(here).toBeLessThan(20);
	const at = readBy(phone);
	await move(phone, 'Folder/e.md', 'Moved/e.md');
	await move(phone, 'Notes/b.md', 'Moved/b.md');
	await reading;
	line.slow = 0;
	await world.settle(5);
	expect(at).toBe(then);
	expect([told.get('Moved/e.md'), told.get('Moved/b.md')]).toEqual([at, at]);
	expect(readBy(phone)).toBeGreaterThan(at);
});

test('one by a device that knew of the folder’s mark is taken at its word', async () => {
	const { laptop, phone } = await begin();
	const ben = await world.join(await laptop.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
	await online(ben);
	await laptop.engine.api.setPathSetting('folder', 'Kept', 'hidden');
	await world.settle(3);
	await move(laptop, 'Kept/d.md', 'Moved/d.md');
	await move(phone, 'Kept/e.md', 'Moved/e.md');
	await world.settle(6);
	expect([...ben.fs.files.keys()].filter((path) => /^(Moved|Kept)/.test(path)).sort()).toEqual(['Moved/d.md', 'Moved/e.md']);
	expect((await laptop.engine.api.held()).files).toEqual([]);
});

test('a move to a name that another file has there by now', async () => {
	const { laptop, phone } = await begin();
	const then = await cut(laptop, phone, 'Moved/d.md');
	await move(phone, 'Kept/d.md', 'Moved/d.md');
	await back(phone);
	expect([...told.values()]).toEqual([then, then]);
	expect([...told.keys()][0]).toBe('Moved/d.md');
});

/** A file is moved while the log is being read, and that move waits as the log is read to its end. Returns how far it was read before and after. */
async function moveInAReading(laptop: TestDevice, phone: TestDevice, from: string, to: string) {
	line.slow = 40;
	const first = readBy(phone);
	for (let i = 0; i < 20; i++) laptop.fs.put(`Pictures/${i}.png`, crypto.getRandomValues(new Uint8Array(900)));
	const reading = world.settle(1);
	for (let i = 0; i < 400 && !phone.fs.files.has('Pictures/2.png'); i++) await Bun.sleep(5);
	line.noCommits = true;
	await move(phone, from, to);
	await reading.catch(() => {});
	await phone.engine.idle();
	line.slow = 0;
	const second = readBy(phone);
	expect(second).toBeGreaterThan(first);
	expect(told.size).toBe(0);
	return { first, second };
}

test('a file that is moved twice goes by its first move, whatever has the name between by then', async () => {
	const { laptop, phone } = await begin();
	const { first, second } = await moveInAReading(laptop, phone, 'Kept/e.md', 'Moved/x.md');
	await move(phone, 'Moved/x.md', 'Moved/y.md');
	await move(phone, 'Notes/a.md', 'Moved/x.md');
	await back(phone);
	expect(Object.fromEntries(told)).toEqual({ 'Moved/x.md': second, 'Moved/y.md': first });
});

test('a file that goes along as another one gets the name it had goes by its own move', async () => {
	const { laptop, phone } = await begin();
	const { first, second } = await moveInAReading(laptop, phone, 'Kept/e.md', 'Moved/x.md');
	await move(phone, 'Notes/a.md', 'Kept/e.md');
	await back(phone);
	expect(Object.fromEntries(told)).toEqual({ 'Moved/x.md': first, 'Kept/e.md': second });
});

test('a file that was deleted and is put back where a move had brought it goes by that move', async () => {
	const { laptop, phone } = await begin();
	const { first } = await moveInAReading(laptop, phone, 'Kept/e.md', 'Moved/x.md');
	const text = phone.fs.text('Moved/x.md')!;
	await phone.fs.remove('Moved/x.md', false);
	phone.engine.fileDeleted('Moved/x.md');
	await phone.engine.idle();
	await move(phone, 'Kept/d.md', 'Moved/x.md');
	await move(phone, 'Moved/x.md', 'Moved/z.md');
	phone.fs.put('Moved/x.md', text);
	await back(phone);
	expect(told.get('Moved/x.md')).toBe(first);
});

test('moves whose turn hadn’t come when Obsidian ended', async () => {
	const { laptop, phone, again } = await begin();
	const coming = new Map<string, unknown>();
	const set = phone.store.set.bind(phone.store);
	phone.store.set = async (key: string, value: unknown) => {
		if (key.startsWith('move-coming:')) coming.set(key, structuredClone(value));
		return set(key, value);
	};
	const then = await cut(laptop, phone);
	const names = ['tree:Kept/d.md', 'tree:Notes/a.md'];
	const before = await Promise.all(names.map((key) => phone.store.get(key)));
	await move(phone, 'Kept/d.md', 'Moved/d.md');
	await move(phone, 'Notes/a.md', 'Moved/a.md');
	await offline(phone);
	// As if it had ended before either had its turn.
	phone.store.set = set;
	expect(coming.size).toBe(2);
	for (const key of ['folder-moves', 'placeholder-moves', 'tree:Moved/a.md']) await phone.store.delete(key);
	for (const [i, key] of names.entries()) await set(key, before[i]);
	for (const [key, value] of coming) await set(key, value);
	line.down = false;
	const anew = await again();
	await online(anew);
	await world.settle(6);
	expect(Object.fromEntries(told)).toEqual({ 'Moved/a.md': then, 'Moved/d.md': then });
	expect([...laptop.fs.files.keys()].filter((path) => path.startsWith('Moved/')).sort()).toEqual(['Moved/a.md', 'Moved/d.md']);
});

test('moves that wait and were written down without it, as by an older version: as if nothing had been read', async () => {
	const { laptop, phone, again } = await begin();
	await cut(laptop, phone);
	await move(phone, 'Kept/d.md', 'Moved/d.md');
	await move(phone, 'Notes/a.md', 'Moved/a.md');
	await phone.engine.idle();
	await offline(phone);
	for (const key of ['folder-moves', 'placeholder-moves']) {
		const moves = (await phone.store.get<{ read?: number }[]>(key))!;
		expect(moves.map((m) => typeof m.read)).toEqual(['number']);
		await phone.store.set(key, moves.map(({ read: _, ...move }) => move));
	}
	line.down = false;
	const anew = await again();
	await online(anew);
	await world.settle(6);
	expect(Object.fromEntries(told)).toEqual({ 'Moved/a.md': 0, 'Moved/d.md': 0 });
});

test('a file that changed elsewhere meanwhile is sent again by the same word', async () => {
	const { laptop, phone } = await begin();
	laptop.fs.put('Kept/p.png', crypto.getRandomValues(new Uint8Array(900)));
	await world.settle(3);
	const then = await cut(laptop, phone);
	laptop.fs.put('Kept/p.png', crypto.getRandomValues(new Uint8Array(901)));
	await world.settle(2);
	await move(phone, 'Kept/p.png', 'Moved/p.png');
	const reads: (number | undefined)[] = [];
	const set = told.set.bind(told);
	told.set = (to, read) => (reads.push(read), set(to, read));
	await back(phone);
	told.set = set;
	expect(reads.length).toBeGreaterThan(1);
	expect(new Set(reads)).toEqual(new Set([then]));
	expect(laptop.fs.files.has('Moved/p.png')).toBe(true);
});

test('moves made as Oxidian starts', async () => {
	const { laptop, phone, again } = await begin();
	const then = await cut(laptop, phone);
	await offline(phone);
	line.down = false;
	// It moves while the place in the log is still to be read from the store.
	const [asked, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
	const get = phone.store.get.bind(phone.store);
	phone.store.get = (async (key: string) => {
		if (key === 'position') {
			asked.resolve();
			await go.promise;
		}
		return get(key);
	}) as typeof phone.store.get;
	const anew = await again();
	const started = online(anew);
	await asked.promise;
	await move(anew, 'Kept/d.md', 'Moved/d.md');
	go.resolve();
	await started;
	await world.settle(6);
	expect(Object.fromEntries(told)).toEqual({ 'Moved/d.md': then });
});
