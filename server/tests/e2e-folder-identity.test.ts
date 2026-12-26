import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
	claimInvite,
	FOLDER_ID_FILE,
	generateKeys,
	keysFrom,
	MemoryFs,
	MemoryStore,
	StoreOfAnotherDevice,
	SyncEngine,
	type Clock,
	type DeviceInfo,
	type SocketLike
} from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';

/**
 * A store's file list is a folder's: a missing file is a deletion only against the list of THAT folder. A vault
 * folder deleted and made again (the setup program unpacks a ready vault where the old one was, and Obsidian keeps
 * the old pairing for the same path) must delete nothing on the server, nor on any other device.
 */
let world: World;
let laptop: TestDevice;

const NOTES = Array.from({ length: 6 }, (_, i) => `Notes/Note ${i}.md`);
const BOOK_HEAD = '---\ntitle: Dune\n---\n';
const SETTINGS = '.obsidian/community-plugins.json';

/** One device of a new person, as the plugin would run it: its own fs and store, given to every engine it makes. */
async function newDevice(name: string) {
	const keys = keysFrom(await generateKeys());
	const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('person'), personName: name, deviceName: `${name}'s PC` }, keys);
	return { keys, device, store: new MemoryStore() };
}

/** A store that lists its keys by name, as IndexedDB does, or in the opposite order: nothing may hang on which it is. */
class Sorted extends MemoryStore {
	backwards = false;
	override async keys(prefix: string): Promise<string[]> {
		const keys = (await super.keys(prefix)).sort();
		return this.backwards ? keys.reverse() : keys;
	}
}

/** An engine for `device` on `fs` and `store`, with what it reported. */
function engineFor(d: { keys: ReturnType<typeof keysFrom>; device: DeviceInfo; store: MemoryStore }, fs: MemoryFs) {
	const engine = new SyncEngine({ fs, store: d.store, keys: d.keys, device: d.device, fetch, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'x', color: '#000' } });
	const resets: unknown[] = [];
	engine.on('folder-reset', (r) => resets.push(r));
	return { engine, resets };
}

/** Lets an engine (and the laptop) finish, past the server's 30-second waits. */
async function settle(engine: SyncEngine) {
	for (let i = 0; i < 4; i++) {
		await Promise.all([engine.syncNow(), laptop.engine.syncNow()]);
		world.server.advance(31_000);
		await Bun.sleep(20);
	}
}

const liveOnServer = async () => (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => f.path);

beforeAll(async () => {
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	for (const path of NOTES) laptop.fs.put(path, `${path}\n`);
	laptop.fs.put(SETTINGS, '["project-oxidian"]');
	laptop.fs.put('Library/Book.md', `${BOOK_HEAD}A long review.\n`);
	laptop.fs.put('Library/cover.png', 'PNG cover-bytes');
	await world.settle();
});
afterAll(() => world.stop());

describe("a store is its folder's", () => {
	test('a vault re-installed into the same folder, with the old pairing and store, deletes nothing', async () => {
		const d = await newDevice('Ida');
		const first = engineFor(d, new MemoryFs(undefined, true));
		await first.engine.start();
		await settle(first.engine);
		expect(first.resets).toEqual([]);
		await first.engine.setDeviceMode('Archive', 'demand');
		await first.engine.setDemandDays(30);
		await d.store.set('join-choices-applied', d.device.deviceId);
		await first.engine.stop();
		const tracked = (await d.store.keys('tree:')).length;

		// The folder is deleted; the setup program unpacks a ready vault there: Oxidian's settings, nothing else.
		const fs = new MemoryFs(undefined, true);
		fs.put(SETTINGS, '["project-oxidian"]');
		const again = engineFor(d, fs);
		await again.engine.start();
		await settle(again.engine);

		// A new folder has no id, so it isn't this list's. Only Oxidian's settings file is proven; the rest comes down again.
		expect(again.resets).toEqual([{ reason: 'other-folder', files: tracked, kept: 1 }]);
		// This device's own choices are the pairing's, not the folder's: they stay.
		expect(again.engine.deviceModes()).toEqual([{ path: 'Archive', mode: 'demand' }]);
		expect(again.engine.demandDays()).toBe(30);
		expect(await d.store.get('join-choices-applied')).toBe(d.device.deviceId);
		expect(await d.store.get('store-device')).toBe(d.device.deviceId);
		expect(await liveOnServer()).toEqual(expect.arrayContaining(NOTES));
		expect(laptop.fs.text('Notes/Note 2.md')).toBe('Notes/Note 2.md\n');
		expect(fs.text('Notes/Note 2.md')).toBe('Notes/Note 2.md\n');
		await again.engine.stop();
	});

	test("a device from before folder ids adopts its own folder: nothing forgotten, the id written", async () => {
		const d = await newDevice('Jo');
		const fs = new MemoryFs(undefined, true);
		const first = engineFor(d, fs);
		await first.engine.start();
		await settle(first.engine);
		await first.engine.stop();
		// As an older Oxidian left them: no folder id, nor any record of one.
		fs.files.delete(FOLDER_ID_FILE);
		await d.store.delete('store-folder');
		await d.store.delete('store-device');
		const tracked = (await d.store.keys('tree:')).length;

		// Its first start is cut short around the moment the folder gets its id. With the id there, the next one can't tell it from another
		// folder, and starts over: all is proven, and kept.
		for (const written of [false, true]) {
			const cut = Object.assign(new MemoryFs(undefined, true), { files: new Map(fs.files) });
			const store = Object.assign(new MemoryStore(), { data: structuredClone(d.store.data) });
			const writeText = cut.writeText.bind(cut);
			cut.writeText = async (path, text) => {
				if (written) await writeText(path, text);
				throw new Error(`cut short at ${path}`);
			};
			await expect(engineFor({ ...d, store }, cut).engine.start()).rejects.toThrow(`cut short at ${FOLDER_ID_FILE}`);
			cut.writeText = writeText;
			const again = engineFor({ ...d, store }, cut);
			await again.engine.start();
			expect(again.resets).toEqual(written ? [{ reason: 'other-folder', files: tracked, kept: tracked }] : []);
			expect(cut.text(FOLDER_ID_FILE)).toBe(await store.get<string>('store-folder'));
			await again.engine.stop();
		}

		const upgraded = engineFor(d, fs);
		await upgraded.engine.start();
		expect(upgraded.resets).toEqual([]);
		expect((await d.store.keys('tree:')).length).toBe(tracked);
		expect(fs.text(FOLDER_ID_FILE)).toBe(await d.store.get<string>('store-folder'));
		// Its list is in use: a file deleted here is deleted on the server, as before.
		fs.files.delete('Notes/Note 5.md');
		await settle(upgraded.engine);
		expect(await liveOnServer()).not.toContain('Notes/Note 5.md');
		await upgraded.engine.stop();
		laptop.fs.put('Notes/Note 5.md', 'Notes/Note 5.md\n');
		await world.settle();
	});

	test('a device from before folder ids whose folder holds few of its files starts over, deleting nothing', async () => {
		const d = await newDevice('Kai');
		const first = engineFor(d, new MemoryFs(undefined, true));
		await first.engine.start();
		await settle(first.engine);
		await first.engine.stop();
		await d.store.delete('store-folder');
		await d.store.delete('store-device');
		const tracked = (await d.store.keys('tree:')).length;

		// One listed note of six (the config folder doesn't count), among files the list never had: not its folder.
		const fs = new MemoryFs(undefined, true);
		fs.put(SETTINGS, '["project-oxidian"]');
		fs.put('Notes/Note 0.md', 'Notes/Note 0.md\n');
		for (let i = 0; i < 12; i++) fs.put(`Mine/Draft ${i}.md`, `draft ${i}\n`);
		const upgraded = engineFor(d, fs);
		await upgraded.engine.start();
		await settle(upgraded.engine);
		expect(upgraded.resets).toEqual([{ reason: 'not-here', files: tracked, kept: 2 }]);
		expect(await liveOnServer()).toEqual(expect.arrayContaining(NOTES));
		expect(fs.text('Notes/Note 1.md')).toBe('Notes/Note 1.md\n');
		await upgraded.engine.stop();
	});

	test.each([
		['two notes of the six', NOTES.slice(0, 2), false],
		['two notes of the six, the store listing backwards', NOTES.slice(0, 2), true],
		// (Nothing is left of the list then, which reads like a new device's.)
		['none of them', [], false],
		['none of them, the store listing backwards', [], true]
	])('a start over that is cut short, after any one record, goes on at the next start, and nothing is deleted: the folder has %s', async (_which, here, backwards) => {
		const d = await newDevice(`Cleo ${here.length}${backwards ? ' backwards' : ''}`);
		const whole = new MemoryFs(undefined, true);
		const first = engineFor(d, whole);
		await first.engine.start();
		await settle(first.engine);
		await first.engine.stop();
		await d.store.delete('store-folder');

		// Set up again in the same place, by an app that gives a folder no id.
		for (let after = 0, cut = true; cut; after++) {
			const fs = new MemoryFs(undefined, true);
			for (const path of here) fs.files.set(path, whole.files.get(path)!);
			const store = Object.assign(new Sorted(), { data: structuredClone(d.store.data), backwards });
			const dying = new Proxy(store, {
				get: (on, key) => {
					const value = Reflect.get(on, key) as unknown;
					if (typeof value !== 'function') return value;
					return (...args: unknown[]) => {
						if (key === 'delete' && left-- === 0) throw new Error('cut short');
						return (value as (...a: unknown[]) => unknown).apply(on, args);
					};
				}
			});
			let left = after;
			const began = engineFor({ ...d, store: dying }, fs);
			cut = await began.engine.start().then(
				() => false,
				(e: Error) => e.message === 'cut short'
			);
			await began.engine.stop();
			const next = engineFor({ ...d, store }, fs);
			await next.engine.start();
			await settle(next.engine);
			expect({ after, here: NOTES.filter((path) => fs.files.has(path)) }).toEqual({ after, here: NOTES });
			expect({ after, live: (await liveOnServer()).filter((path) => NOTES.includes(path)).sort() }).toEqual({ after, live: NOTES });
			await next.engine.stop();
		}
	}, 60_000);

	test("every listed file gone at once (the folder emptied) is never a deletion, whatever the brake says", async () => {
		const d = await newDevice('Lou');
		const fs = new MemoryFs(undefined, true);
		const { engine, resets } = engineFor(d, fs);
		await engine.start();
		await settle(engine);
		const tracked = (await d.store.keys('tree:')).length;
		for (const path of [...fs.files.keys()]) if (path !== FOLDER_ID_FILE) fs.files.delete(path);

		await settle(engine);
		expect(resets).toEqual([{ reason: 'emptied', files: tracked, kept: 0 }]);
		expect(await liveOnServer()).toEqual(expect.arrayContaining([...NOTES, SETTINGS]));
		expect(engine.progress.state).not.toBe('paused');
		expect(fs.text('Notes/Note 3.md')).toBe('Notes/Note 3.md\n');
		await engine.stop();
	});

	test("a store another device keeps its state in is refused, not read as this folder's", async () => {
		const d = await newDevice('Mo');
		await d.store.set('store-device', 'another-device');
		const { engine } = engineFor(d, new MemoryFs(undefined, true));
		await expect(engine.start()).rejects.toBeInstanceOf(StoreOfAnotherDevice);
	});

	test("the ownership mark: a store one device started on is refused to another", async () => {
		const a = await newDevice('Ned');
		const first = engineFor(a, new MemoryFs(undefined, true));
		await first.engine.start();
		await first.engine.stop();
		const b = await newDevice('Ola');
		const { engine } = engineFor({ ...b, store: a.store }, new MemoryFs(undefined, true));
		await expect(engine.start()).rejects.toBeInstanceOf(StoreOfAnotherDevice);
	});

	test('more than half but not every file gone is the brake\'s to stop, not a refill', async () => {
		const d = await newDevice('Pia');
		for (let i = 0; i < 40; i++) laptop.fs.put(`Bulk/File ${i}.md`, `bulk ${i}\n`);
		await world.settle();
		const fs = new MemoryFs(undefined, true);
		const { engine, resets } = engineFor(d, fs);
		await engine.start();
		await settle(engine);
		const tracked = (await d.store.keys('tree:')).length;
		// Over the brake's thresholds (20 files, half the vault), short of every file.
		const deleting = Math.floor(tracked / 2) + 1;
		for (let i = 0; i < deleting; i++) fs.files.delete(`Bulk/File ${i}.md`);
		await settle(engine);
		expect(engine.progress.state).toBe('paused');
		expect(resets).toEqual([]);
		expect(await liveOnServer()).toEqual(expect.arrayContaining(['Bulk/File 3.md', ...NOTES]));
		await engine.stop();
	});
});

describe('starting over keeps what the folder proves', () => {
	const conflicts = async () => (await liveOnServer()).filter((p) => /\(conflict /.test(p));

	/** A device keeping `Library` on demand, its files cleared to placeholders, with its own quiet period. */
	async function onDemandDevice(name: string) {
		const d = await newDevice(name);
		const fs = new MemoryFs(undefined, true);
		const { engine } = engineFor(d, fs);
		await engine.start();
		await settle(engine);
		await engine.setDeviceMode('Library', 'demand');
		await engine.setDemandDays(3);
		expect(await engine.evictIdle(0)).toBe(2);
		await settle(engine);
		await engine.stop();
		return { d, fs };
	}

	// What took the id may have taken more: each of those would be deleted for everyone, if the list were taken for this folder's.
	test.each([
		['nothing else', []],
		['two of its notes', NOTES.slice(0, 2)]
	])('a folder that lost its id, and %s: nothing is deleted, placeholders stay, no conflict copies, and what is missing comes back', async (_what, lost) => {
		const { d, fs } = await onDemandDevice(`Quinn ${lost.length}`);
		const id = fs.text(FOLDER_ID_FILE);
		for (const path of [FOLDER_ID_FILE, ...lost]) fs.files.delete(path);
		const tracked = (await d.store.keys('tree:')).length;

		const again = engineFor(d, fs);
		await again.engine.start();
		await settle(again.engine);
		expect(again.resets).toEqual([{ reason: 'other-folder', files: tracked, kept: tracked - lost.length }]);
		expect(fs.text(FOLDER_ID_FILE)).not.toBe(id);
		expect(fs.text(FOLDER_ID_FILE)).toBe(await d.store.get<string>('store-folder'));
		expect(NOTES.filter((path) => fs.text(path) !== laptop.fs.text(path))).toEqual([]);
		expect(await liveOnServer()).toEqual(expect.arrayContaining(NOTES));
		expect(again.engine.placeholderOf('Library/cover.png')).not.toBeNull();
		expect(fs.text('Library/Book.md')).toBe(BOOK_HEAD);
		expect(again.engine.deviceModes()).toEqual([{ path: 'Library', mode: 'demand' }]);
		expect(await conflicts()).toEqual([]);
		await again.engine.stop();
	});

	/**
	 * What a store may lose while the folder is as it was, by its keys: a phone clears all of it, a damaged database may lose any part. And
	 * whether the folder still has its id.
	 * → NOTE: with the list or part of it left, and neither with an id, they read like those from before ids: the plugin gives the folder one then.
	 */
	const LOSSES: [string, (key: string, i: number) => boolean, boolean[]][] = [
		['everything', () => true, [true, false]],
		['which folder it is for', (key) => key === 'store-folder', [true]],
		['that, and its whole list', (key) => key === 'store-folder' || /^(tree|fid):/.test(key), [true, false]],
		['that, and every other record', (key, i) => key === 'store-folder' || (/^(tree|fid):/.test(key) && i % 2 === 0), [true]],
		['that, and its place in the log', (key) => key === 'store-folder' || key === 'position', [true]],
		['that, and whose it is', (key) => key === 'store-folder' || key === 'store-device', [true]],
		['all but its place in the log', (key) => key !== 'position', [true, false]],
		['every other record, and the folder its id', (key, i) => /^(tree|fid):/.test(key) && i % 2 === 0, [false]]
	];
	test.each(LOSSES)('a store that lost %s: nothing is deleted, no conflict copies, and what is missing in the folder comes', async (_what, isLost, folders) => {
		const d = await newDevice('Vic');
		const fs = new MemoryFs(undefined, true);
		const first = engineFor(d, fs);
		await first.engine.start();
		await settle(first.engine);
		await first.engine.stop();
		// (Two notes were taken out of the folder meanwhile.)
		for (const hasId of folders) {
			const folder = Object.assign(new MemoryFs(undefined, true), { files: new Map(fs.files) });
			for (const path of [...NOTES.slice(0, 2), ...(hasId ? [] : [FOLDER_ID_FILE])]) folder.files.delete(path);
			const kept = [...d.store.data.keys()].sort().filter((key, i) => !isLost(key, i));
			// Cut short at each of its deletes too: what a start over leaves undone, the next one does.
			for (const after of [Infinity, 0, 1, 3]) {
				const here = Object.assign(new MemoryFs(undefined, true), { files: new Map(folder.files) });
				const store = Object.assign(new MemoryStore(), { data: new Map(kept.map((key) => [key, structuredClone(d.store.data.get(key))])) });
				const remove = store.delete.bind(store);
				let left = after;
				store.delete = async (key) => {
					if (left-- === 0) throw new Error('cut short');
					return remove(key);
				};
				if (after !== Infinity) {
					const cut = engineFor({ ...d, store }, here);
					// RECOVER: with less to delete than that, it wasn't cut short at all.
					await cut.engine.start().catch((e: Error) => expect(e.message).toBe('cut short'));
					await cut.engine.stop();
				}
				left = Infinity;
				const again = engineFor({ ...d, store }, here);
				await again.engine.start();
				await settle(again.engine);
				const at = { hasId, after };
				expect({ ...at, differ: NOTES.filter((path) => here.text(path) !== laptop.fs.text(path)) }).toEqual({ ...at, differ: [] });
				expect({ ...at, live: (await liveOnServer()).filter((path) => NOTES.includes(path)).sort() }).toEqual({ ...at, live: NOTES });
				expect({ ...at, copies: await conflicts() }).toEqual({ ...at, copies: [] });
				await again.engine.stop();
			}
		}
	}, 60_000);

	test('another folder with the same files (a different id): every proven record is kept, no conflict copies', async () => {
		const { d, fs } = await onDemandDevice('Rae');
		fs.put(FOLDER_ID_FILE, 'SomeOtherFolder123');
		const tracked = (await d.store.keys('tree:')).length;

		const again = engineFor(d, fs);
		await again.engine.start();
		await settle(again.engine);
		expect(again.resets).toEqual([{ reason: 'other-folder', files: tracked, kept: tracked }]);
		expect(again.engine.placeholderOf('Library/cover.png')).not.toBeNull();
		expect(fs.text('Library/Book.md')).toBe(BOOK_HEAD);
		expect(again.engine.demandDays()).toBe(3);
		// A kept note still edits as before, on both sides, with no conflict copy.
		laptop.fs.put('Notes/Note 1.md', 'Notes/Note 1.md\nedited on the laptop\n');
		await settle(again.engine);
		expect(fs.text('Notes/Note 1.md')).toBe('Notes/Note 1.md\nedited on the laptop\n');
		// Both at once: merged, as for any note.
		fs.put('Notes/Note 1.md', 'from this device\nNotes/Note 1.md\nedited on the laptop\n');
		laptop.fs.put('Notes/Note 1.md', 'Notes/Note 1.md\nedited on the laptop\nfrom the laptop\n');
		await settle(again.engine);
		expect(laptop.fs.text('Notes/Note 1.md')).toBe('from this device\nNotes/Note 1.md\nedited on the laptop\nfrom the laptop\n');
		expect(fs.text('Notes/Note 1.md')).toBe(laptop.fs.text('Notes/Note 1.md'));
		expect(await conflicts()).toEqual([]);
		await again.engine.stop();
	});

	test('a kept note edited after the start over, before its first sync: the edit merges in, no copy, no text sent twice', async () => {
		const { d, fs } = await onDemandDevice('Uma');
		fs.put(FOLDER_ID_FILE, 'YetAnotherFolder12');
		// The read of the server's log waits until the edit is made, so the note has no document here yet.
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		const holding: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			if (String(input).includes('/changes?')) await held;
			return fetch(input, init);
		}) as typeof fetch;
		const engine = new SyncEngine({ fs, store: d.store, keys: d.keys, device: d.device, fetch: holding, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'x', color: '#000' } });
		const resets: unknown[] = [];
		engine.on('folder-reset', (r) => resets.push(r));
		await engine.start();
		expect(resets).toHaveLength(1);
		const before = laptop.fs.text('Notes/Note 3.md')!;
		fs.put('Notes/Note 3.md', `${before}typed after the start over\n`);
		engine.fileChanged('Notes/Note 3.md');
		release();
		await settle(engine);
		expect(laptop.fs.text('Notes/Note 3.md')).toBe(`${before}typed after the start over\n`);
		expect(await conflicts()).toEqual([]);
		await engine.stop();
	});

	test("moving off a store shared with another device takes its choices and proven records: no conflict copies", async () => {
		const { d, fs } = await onDemandDevice('Sam');
		// The same person's other vault folder on this computer: a copy, paired as another device, on its own store.
		const keys = keysFrom(await generateKeys());
		const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('device', false, undefined, { personId: d.device.personId }), deviceName: "Sam's copy" }, keys);
		const copy = new MemoryFs(undefined, true);
		for (const [path, file] of fs.files) if (path !== FOLDER_ID_FILE) copy.files.set(path, { ...file });
		const own = new MemoryStore();
		const engine = new SyncEngine({ fs: copy, store: own, keys, device, fetch, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'x', color: '#000' }, adoptFrom: d.store });
		await engine.start();
		await settle(engine);
		expect(engine.deviceModes()).toEqual([{ path: 'Library', mode: 'demand' }]);
		expect(engine.demandDays()).toBe(3);
		expect(engine.placeholderOf('Library/cover.png')).not.toBeNull();
		expect(await conflicts()).toEqual([]);
		// The shared store is only read: still the other device's.
		expect(await d.store.get('store-device')).toBe(d.device.deviceId);
		await engine.stop();
	});
	/**
	 * A device that edited a note offline (read in and agreed here, never sent), then started over for another folder;
	 * `again` is edited into the note after the start over, before its first sync. Returns what both sides hold.
	 */
	async function resetWithUnsentEdit(name: string, again?: string, cutShort?: string) {
		const path = `Notes/${name}.md`;
		laptop.fs.put(path, 'one\ntwo\nthree\n');
		await laptop.engine.syncNow();
		world.server.advance(31_000);
		const d = await newDevice(name);
		const fs = new MemoryFs(undefined, true);
		const net = { offline: false, held: null as Promise<void> | null };
		const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
			if (net.offline) throw new TypeError('fetch failed (offline)');
			if (net.held && String(input).includes('/changes?')) await net.held;
			return fetch(input, init);
		}) as typeof fetch;
		const make = () => new SyncEngine({ fs, store: d.store, keys: d.keys, device: d.device, fetch: fetcher, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'x', color: '#000' } });
		let engine = make();
		await engine.start();
		await settle(engine);
		await engine.stop();
		expect(fs.text(path)).toBe('one\ntwo\nthree\n');

		net.offline = true;
		engine = make();
		await engine.start();
		// Whenever the edit is agreed, it's already listed as not sent: a crash between the two can't lose it.
		const unlisted: string[] = [];
		const set = d.store.set.bind(d.store);
		d.store.set = async (key, value) => {
			const fileId = key.startsWith('text:') ? key.slice(5) : null;
			const listed = ((d.store.data.get('edited-notes') as [string, number][] | undefined) ?? []).some(([id]) => id === fileId);
			if (fileId && String(value).includes('EDIT1') && !listed) unlisted.push(fileId);
			return set(key, value);
		};
		fs.put(path, 'one\nEDIT1\ntwo\nthree\n');
		engine.fileChanged(path);
		await engine.idle();
		await engine.stop();
		d.store.set = set;
		expect(unlisted).toEqual([]);
		// The edit is in the store as agreed, and listed as not sent.
		expect(await d.store.get(`text:${(await d.store.get<{ fileId: string }>(`tree:${path}`))!.fileId}`)).toBe('one\nEDIT1\ntwo\nthree\n');
		expect(laptop.fs.text(path)).toBe('one\ntwo\nthree\n');

		fs.put(FOLDER_ID_FILE, `Other${name}Folder1234`);
		if (cutShort) await startCutShort(d.store, make, cutShort);
		net.offline = false;
		let release = () => {};
		if (again) net.held = new Promise((resolve) => (release = resolve));
		engine = make();
		await engine.start();
		if (again) {
			fs.put(path, again);
			engine.fileChanged(path);
			net.held = null;
			release();
		}
		await settle(engine);
		await engine.stop();
		const everywhere = (texts: (string | undefined)[]) => texts.filter((t): t is string => t !== undefined).join('\n----\n');
		const copies = [...fs.files.keys()].filter((p) => p.startsWith(`Notes/${name} (conflict`));
		return {
			path,
			here: everywhere([fs.text(path), ...copies.map((c) => fs.text(c))]),
			server: everywhere([...laptop.fs.files.keys()].filter((p) => p.startsWith(`Notes/${name}`)).map((p) => laptop.fs.text(p))),
			copies
		};
	}

	/** A start over that ends as it is about to delete the first of the store's keys that begin with `at`. Keys go by name (IndexedDB). */
	async function startCutShort(store: MemoryStore, make: () => SyncEngine, at: string): Promise<void> {
		const [keys, remove] = [store.keys.bind(store), store.delete.bind(store)];
		store.keys = async (prefix) => (await keys(prefix)).sort();
		store.delete = async (key) => {
			if (key.startsWith(at)) throw new Error('cut short');
			await remove(key);
		};
		await expect(make().start()).rejects.toThrow('cut short');
		Object.assign(store, { keys, delete: remove });
	}

	test.each([
		['the files’ ids', 'Ulf', 'fid:'],
		['the notes’ agreed texts', 'Una', 'text:'],
		['the files’ records', 'Ute', 'tree:']
	])('nor when that start over was cut short, before %s', async (_what, name, at) => {
		const { path, here, server } = await resetWithUnsentEdit(name, undefined, at);
		for (const side of [here, server]) expect(side).toContain('EDIT1');
		expect(laptop.fs.text(path)).toBe('one\ntwo\nthree\n');
	});

	test('an edit not sent before a start over is never lost: kept as a copy beside the server\'s text', async () => {
		const { path, here, server, copies } = await resetWithUnsentEdit('Ann');
		expect(copies).toHaveLength(1);
		for (const side of [here, server]) expect(side).toContain('EDIT1');
		expect(laptop.fs.text(path)).toBe('one\ntwo\nthree\n');
	});

	test('an engine stopped with an edit not sent sends nothing after: the start over keeps the edit once, as its copy', async () => {
		const path = 'Notes/Eve.md';
		laptop.fs.put(path, 'one\ntwo\nthree\n');
		await laptop.engine.syncNow();
		world.server.advance(31_000);
		const d = await newDevice('Eve');
		const fs = new MemoryFs(undefined, true);
		const net = { offline: false };
		const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
			if (net.offline) throw new TypeError('fetch failed (offline)');
			return fetch(input, init);
		}) as typeof fetch;
		// The engine that goes offline: its requests once stopped, and its timers, which fire only when the test says,
		// so their moment is fixed rather than a race with the next engine.
		const afterStop: string[] = [];
		let stopped = false;
		const watched = ((input: string | URL | Request, init?: RequestInit) => {
			if (stopped) afterStop.push(`${init?.method ?? 'GET'} ${String(input).replace(world.server.url, '')}`);
			return fetcher(input, init);
		}) as typeof fetch;
		const armed = new Set<() => void>();
		const heldClock: Clock = {
			now: () => Date.now(),
			after(_ms, fn) {
				armed.add(fn);
				return () => armed.delete(fn);
			}
		};
		const make = (held = false) =>
			new SyncEngine({
				fs,
				store: d.store,
				keys: d.keys,
				device: d.device,
				fetch: held ? watched : fetcher,
				clock: held ? heldClock : undefined,
				socket: (url) => new WebSocket(url) as unknown as SocketLike,
				presence: { name: 'x', color: '#000' }
			});
		const first = make();
		await first.start();
		await settle(first);
		await first.stop();

		net.offline = true;
		const offline = make(true);
		await offline.start();
		fs.put(path, 'one\nEDIT1\ntwo\nthree\n');
		offline.fileChanged(path);
		await offline.idle();
		await offline.stop();
		stopped = true;
		expect([...armed]).toEqual([]);

		// The folder starts over, online, while the stopped engine's timers (had it any) come due.
		fs.put(FOLDER_ID_FILE, 'OtherEveFolder1234');
		net.offline = false;
		const next = make();
		await next.start();
		await settle(next);
		for (const fire of [...armed]) fire();
		await offline.idle();
		await settle(next);
		await next.stop();

		expect(afterStop).toEqual([]);
		expect(laptop.fs.text(path)).toBe('one\ntwo\nthree\n');
		const copies = [...laptop.fs.files.keys()].filter((p) => p.startsWith('Notes/Eve (conflict'));
		expect(copies.map((p) => laptop.fs.text(p))).toEqual(['one\nEDIT1\ntwo\nthree\n']);
	});

	test('nor when the note is edited again after the start over: both edits are kept', async () => {
		const { here, server } = await resetWithUnsentEdit('Ben', 'one\nEDIT1\ntwo\nthree\nEDIT2\n');
		for (const side of [here, server]) {
			expect(side).toContain('EDIT1');
			expect(side).toContain('EDIT2');
		}
	});

	test('a kept note the server changed meanwhile, edited here after the start over, merges both', async () => {
		const path = 'Notes/Cid.md';
		laptop.fs.put(path, 'one\ntwo\nthree\nfour\n');
		await laptop.engine.syncNow();
		world.server.advance(31_000);
		const d = await newDevice('Cid');
		const fs = new MemoryFs(undefined, true);
		let held: Promise<void> | null = null;
		const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
			if (held && String(input).includes('/changes?')) await held;
			return fetch(input, init);
		}) as typeof fetch;
		const make = () => new SyncEngine({ fs, store: d.store, keys: d.keys, device: d.device, fetch: fetcher, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'x', color: '#000' } });
		let engine = make();
		await engine.start();
		await settle(engine);
		await engine.stop();
		laptop.fs.put(path, 'one\ntwo\nthree\nfour\nfrom the laptop\n');
		await settle(laptop.engine);
		fs.put(FOLDER_ID_FILE, 'CidsOtherFolder1234');
		let release = () => {};
		held = new Promise((resolve) => (release = resolve));
		engine = make();
		await engine.start();
		fs.put(path, 'from here\none\ntwo\nthree\nfour\n');
		engine.fileChanged(path);
		held = null;
		release();
		await settle(engine);
		await engine.stop();
		expect(laptop.fs.text(path)).toBe('from here\none\ntwo\nthree\nfour\nfrom the laptop\n');
		expect(fs.text(path)).toBe(laptop.fs.text(path));
		expect([...fs.files.keys()].filter((p) => p.startsWith('Notes/Cid (conflict'))).toEqual([]);
	});

	test("moving off a shared store never takes a note with an edit not sent: it's kept as a copy", async () => {
		const path = 'Notes/Dee.md';
		laptop.fs.put(path, 'one\ntwo\nthree\n');
		await laptop.engine.syncNow();
		world.server.advance(31_000);
		const d = await newDevice('Dee');
		const fs = new MemoryFs(undefined, true);
		const net = { offline: false };
		const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
			if (net.offline) throw new TypeError('fetch failed (offline)');
			return fetch(input, init);
		}) as typeof fetch;
		const make = () => new SyncEngine({ fs, store: d.store, keys: d.keys, device: d.device, fetch: fetcher, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'x', color: '#000' } });
		let engine = make();
		await engine.start();
		await settle(engine);
		await engine.stop();
		net.offline = true;
		engine = make();
		await engine.start();
		fs.put(path, 'one\nEDIT1\ntwo\nthree\n');
		engine.fileChanged(path);
		await engine.idle();
		await engine.stop();

		// The same person's copy of the folder, paired as another device, moving off the store it shared.
		const keys = keysFrom(await generateKeys());
		const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('device', false, undefined, { personId: d.device.personId }), deviceName: "Dee's copy" }, keys);
		const copy = new MemoryFs(undefined, true);
		for (const [p, file] of fs.files) if (p !== FOLDER_ID_FILE) copy.files.set(p, { ...file });
		const moved = new SyncEngine({ fs: copy, store: new MemoryStore(), keys, device, fetch, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'x', color: '#000' }, adoptFrom: d.store });
		await moved.start();
		await settle(moved);
		await moved.stop();
		expect(laptop.fs.text(path)).toBe('one\ntwo\nthree\n');
		const kept = [...laptop.fs.files.keys()].filter((p) => p.startsWith('Notes/Dee (conflict'));
		expect(kept.map((p) => laptop.fs.text(p))).toEqual(['one\nEDIT1\ntwo\nthree\n']);
	});

	test('an edit the server took (its mark sent over HTTP, with no socket) is no longer listed as not sent', async () => {
		const path = 'Notes/Eve.md';
		laptop.fs.put(path, 'one\n');
		await laptop.engine.syncNow();
		world.server.advance(31_000);
		const d = await newDevice('Eve');
		const fs = new MemoryFs(undefined, true);
		// The socket's ticket never comes: everything goes over HTTP, and no welcome ever counts the edits.
		const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
			if (String(input).includes('/ticket')) await new Promise(() => {});
			return fetch(input, init);
		}) as typeof fetch;
		const engine = new SyncEngine({ fs, store: d.store, keys: d.keys, device: d.device, fetch: fetcher, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'x', color: '#000' } });
		await engine.start();
		await engine.syncNow();
		const fileId = (await d.store.get<{ fileId: string }>(`tree:${path}`))!.fileId;
		fs.put(path, 'one\ntwo\n');
		engine.fileChanged(path);
		await engine.idle();
		await until(() => laptop.engine.syncNow().then(() => laptop.fs.text(path) === 'one\ntwo\n'), 5000);
		const listed = async () => ((await d.store.get<[string, number][]>('edited-notes')) ?? []).map(([id]) => id);
		await until(async () => !(await listed()).includes(fileId), 5000);
		await engine.stop();
	});
});
