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
	type DeviceInfo,
	type SocketLike
} from '@oxidian/sync-client';
import { online, World, type TestDevice } from './harness';

/**
 * A store's file list is a folder's: a missing file is a deletion only against the list of THAT folder. A vault
 * folder deleted and made again (the setup program unpacks a ready vault where the old one was, and Obsidian keeps
 * the old pairing for the same path) must delete nothing on the server, nor on any other device.
 */
let world: World;
let laptop: TestDevice;

const NOTES = Array.from({ length: 6 }, (_, i) => `Notes/Note ${i}.md`);
const SETTINGS = '.obsidian/community-plugins.json';

/** One device of a new person, as the plugin would run it: its own fs and store, given to every engine it makes. */
async function newDevice(name: string) {
	const keys = keysFrom(await generateKeys());
	const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('person'), personName: name, deviceName: `${name}'s PC` }, keys);
	return { keys, device, store: new MemoryStore() };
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
		await first.engine.stop();

		// The folder is deleted; the setup program unpacks a ready vault there: Oxidian's settings, nothing else.
		const fs = new MemoryFs(undefined, true);
		fs.put(SETTINGS, '["project-oxidian"]');
		const again = engineFor(d, fs);
		await again.engine.start();
		await settle(again.engine);

		expect(again.resets).toEqual([{ reason: 'other-folder', files: NOTES.length + 1 }]);
		// This device's own choices are the pairing's, not the folder's: they stay.
		expect(again.engine.deviceModes()).toEqual([{ path: 'Archive', mode: 'demand' }]);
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

		// One listed file of seven: not this list's folder.
		const fs = new MemoryFs(undefined, true);
		fs.put(SETTINGS, '["project-oxidian"]');
		const upgraded = engineFor(d, fs);
		await upgraded.engine.start();
		await settle(upgraded.engine);
		expect(upgraded.resets).toEqual([{ reason: 'not-here', files: NOTES.length + 1 }]);
		expect(await liveOnServer()).toEqual(expect.arrayContaining(NOTES));
		expect(fs.text('Notes/Note 1.md')).toBe('Notes/Note 1.md\n');
		await upgraded.engine.stop();
	});

	test("every listed file gone at once (the folder emptied) is never a deletion, whatever the brake says", async () => {
		const d = await newDevice('Lou');
		const fs = new MemoryFs(undefined, true);
		const { engine, resets } = engineFor(d, fs);
		await engine.start();
		await settle(engine);
		for (const path of [...fs.files.keys()]) if (path !== FOLDER_ID_FILE) fs.files.delete(path);

		await settle(engine);
		expect(resets).toEqual([{ reason: 'emptied', files: NOTES.length + 1 }]);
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
});
