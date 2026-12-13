import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { claimInvite, generateKeys, keysFrom, localStoreName, MemoryFs, MemoryStore, SyncEngine, type DeviceInfo, type Ports, type SocketLike } from '@oxidian/sync-client';
import { online, sentText, World, type TestDevice } from './harness';

/**
 * Onboarding in the setup program: a new person chose, before joining, what their computer keeps (a ready vault's
 * join file carries it; the plugin passes it to the engine that starts right after joining). The choices must be
 * in place before the first sync: a folder left out never comes down at all, and an "On demand" folder's files
 * arrive as placeholders, never whole.
 */
/**
 * The plugin's store is IndexedDB: writing the choices takes real time. Storing the quiet period (the first choice
 * applied) is slowed here, so a start that let its first pass run before every choice was in place would download
 * the left-out folder in the meantime.
 */
class SlowFirstStore extends MemoryStore {
	override async set(key: string, value: unknown): Promise<void> {
		if (key === 'device-demand-days') await Bun.sleep(300);
		return super.set(key, value);
	}
}

let world: World;
let laptop: TestDevice;
let basia: TestDevice;

const ARCHIVE_NOTE = 'old diary entry, never for the new computer\n';
const ARCHIVE_SCAN = 'PNG archive-scan-bytes';
const BOOK = '---\ntitle: Dune\nrating: 5\n---\nThe long review stays on the server.\n';
const BOOK_HEAD = '---\ntitle: Dune\nrating: 5\n---\n';

beforeAll(async () => {
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	laptop.fs.put('Archive/2019.md', ARCHIVE_NOTE);
	laptop.fs.put('Archive/Scans/receipt.png', ARCHIVE_SCAN);
	laptop.fs.put('Library/Dune.md', BOOK);
	laptop.fs.put('Library/cover.png', 'PNG cover-bytes');
	laptop.fs.put('Notes/Welcome.md', 'welcome\n');
	await world.settle();

	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia', {
		joinChoices: {
			quietDays: 3,
			folders: [
				{ path: 'Archive', mode: 'skip' },
				{ path: 'Library', mode: 'demand' },
				// A folder kept is the default: it needs no setting of its own.
				{ path: 'Notes', mode: 'keep' }
			]
		},
		store: new SlowFirstStore()
	});
	await online(basia);
	await world.settle();
});

afterAll(() => world.stop());

const paths = (d: TestDevice) => [...d.fs.files.keys()].sort();

describe("choices made before joining", () => {
	test('a folder left out is never downloaded: not on disk, and its contents never sent to the device', () => {
		expect(paths(basia).filter((p) => p.startsWith('Archive/'))).toEqual([]);
		const sent = sentText(world, basia);
		expect(sent).not.toContain(ARCHIVE_NOTE.trim());
		expect(sent).not.toContain('archive-scan-bytes');
		// The rest of the vault did come down, so the absence above is the choice, not a sync that never ran.
		expect(basia.fs.text('Notes/Welcome.md')).toBe('welcome\n');
	});

	test("an On demand folder's files arrive as placeholders, never whole", () => {
		expect(basia.engine.placeholderOf('Library/cover.png')).toEqual({ size: 15 });
		expect(basia.fs.text('Library/cover.png')).toBe('');
		expect(basia.engine.placeholderOf('Library/Dune.md')).not.toBeNull();
		expect(basia.fs.text('Library/Dune.md')).toBe(BOOK_HEAD);
		expect(sentText(world, basia)).not.toContain('The long review stays on the server.');
	});

	test('the choices are the device\'s own settings afterwards, as if chosen in Obsidian', () => {
		expect(basia.engine.deviceModes()).toEqual([
			{ path: 'Archive', mode: 'skip' },
			{ path: 'Library', mode: 'demand' }
		]);
		expect(basia.engine.demandDays()).toBe(3);
		// Nothing leaked the other way: the laptop keeps everything, and nothing was deleted.
		expect(laptop.fs.text('Archive/2019.md')).toBe(ARCHIVE_NOTE);
		expect(laptop.fs.text('Library/Dune.md')).toBe(BOOK);
		expect(basia.engine.progress.state).not.toBe('paused');
	});

	test('they apply once: a later change on the device survives a restart', async () => {
		await basia.engine.setDeviceMode('Archive', 'keep');
		await basia.engine.setDemandDays(14);
		await world.settle();
		expect(basia.fs.text('Archive/2019.md')).toBe(ARCHIVE_NOTE);

		await basia.engine.stop();
		await basia.engine.start();
		await world.settle();
		expect(basia.engine.deviceModeOf('Archive/2019.md')).toBe('keep');
		expect(basia.engine.demandDays()).toBe(14);
		expect(basia.fs.text('Archive/2019.md')).toBe(ARCHIVE_NOTE);
	});
});

describe('the choices hold whatever happens around the first start', () => {
	test("a subfolder's choice wins over its parent's, whichever the file lists first", async () => {
		const carl = await world.join(await laptop.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl', {
			joinChoices: {
				folders: [
					{ path: 'Archive/Scans', mode: 'keep' },
					{ path: 'Archive', mode: 'skip' }
				]
			}
		});
		await online(carl);
		await world.settle();
		expect(carl.fs.text('Archive/Scans/receipt.png')).toBe(ARCHIVE_SCAN);
		expect(carl.fs.files.has('Archive/2019.md')).toBe(false);
	});

	test('a start that fails part-way syncs nothing; the next start applies the choices before anything comes down', async () => {
		const keys = keysFrom(await generateKeys());
		const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('person'), personName: 'Dana', deviceName: "Dana's laptop" }, keys);
		const fs = new MemoryFs(undefined, true);
		const store = new FailingOnceStore();
		const joinChoices: Ports['joinChoices'] = { folders: [{ path: 'Archive', mode: 'skip' }] };
		// As the plugin does: a new engine at every start, given the choices kept with the pairing.
		const engine = () =>
			new SyncEngine({ fs, store, keys, device, fetch, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'Dana', color: '#0f0' }, joinChoices });

		const first = engine();
		await expect(first.start()).rejects.toThrow('disk full');
		await first.syncNow();
		expect([...fs.files.keys()].filter((p) => !p.startsWith('.oxidian/'))).toEqual([]);
		await first.stop();

		// The next start (a new engine, as after restarting Obsidian): the choices go in first.
		const second = engine();
		await second.start();
		for (let i = 0; i < 3; i++) {
			await second.syncNow();
			world.server.advance(31_000);
		}
		expect(fs.text('Notes/Welcome.md')).toBe('welcome\n');
		expect([...fs.files.keys()].filter((p) => p.startsWith('Archive/'))).toEqual([]);
		expect(second.deviceModes()).toEqual([{ path: 'Archive', mode: 'skip' }]);
		await second.stop();
	});

	test('a pass asked for while the engine is still loading waits for the choices', async () => {
		const keys = keysFrom(await generateKeys());
		const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('person'), personName: 'Finn', deviceName: "Finn's laptop" }, keys);
		const fs = new MemoryFs(undefined, true);
		const engine = new SyncEngine({ fs, store: new SlowChoicesStore(), keys, device, fetch, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'Finn', color: '#0ff' }, joinChoices: { folders: [{ path: 'Archive', mode: 'skip' }] } });
		// As Obsidian's rescan timer or an editor would, while `start` is still loading.
		const starting = engine.start();
		await engine.syncNow();
		await starting;
		await engine.syncNow();
		expect(fs.text('Notes/Welcome.md')).toBe('welcome\n');
		// Never downloaded and then removed: never sent at all.
		expect(sentText(world, { info: device } as TestDevice)).not.toContain(ARCHIVE_NOTE.trim());
		expect([...fs.files.keys()].filter((p) => p.startsWith('Archive/'))).toEqual([]);
		await engine.stop();
	});

	test('stopped while loading, it stays stopped: no connection, nothing comes down', async () => {
		const keys = keysFrom(await generateKeys());
		const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('person'), personName: 'Gus', deviceName: "Gus's laptop" }, keys);
		const fs = new MemoryFs(undefined, true);
		const engine = new SyncEngine({ fs, store: new SlowChoicesStore(), keys, device, fetch, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'Gus', color: '#ff0' } });
		let loaded = false;
		const starting = engine.start().then(() => (loaded = true));
		await engine.stop();
		// Stopping waits for the load, so a store closed next isn't closed under it.
		expect(loaded).toBe(true);
		await starting;
		await Bun.sleep(300);
		expect(engine.connected).toBe(false);
		expect([...fs.files.keys()].filter((p) => !p.startsWith('.oxidian/'))).toEqual([]);
	});

	test("the done-mark is this device's: a store marked for another device still gets this one's choices", async () => {
		const keys = keysFrom(await generateKeys());
		const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('person'), personName: 'Hal', deviceName: "Hal's laptop" }, keys);
		const store = new MemoryStore();
		await store.set('join-choices-applied', 'another-device');
		const engine = new SyncEngine({ fs: new MemoryFs(undefined, true), store, keys, device, fetch, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'Hal', color: '#f0f' }, joinChoices: { folders: [{ path: 'Archive', mode: 'skip' }] } });
		await engine.start();
		expect(engine.deviceModes()).toEqual([{ path: 'Archive', mode: 'skip' }]);
		await engine.stop();
	});

	test('the same engine can be started again after a failed start', async () => {
		const keys = keysFrom(await generateKeys());
		const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('person'), personName: 'Eve', deviceName: "Eve's laptop" }, keys);
		const fs = new MemoryFs(undefined, true);
		const engine = new SyncEngine({ fs, store: new FailingOnceStore(), keys, device, fetch, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'Eve', color: '#00f' }, joinChoices: { folders: [{ path: 'Archive', mode: 'skip' }] } });
		await expect(engine.start()).rejects.toThrow('disk full');
		await engine.start();
		await engine.syncNow();
		world.server.advance(31_000);
		await engine.syncNow();
		expect(fs.text('Notes/Welcome.md')).toBe('welcome\n');
		expect([...fs.files.keys()].filter((p) => p.startsWith('Archive/'))).toEqual([]);
		await engine.stop();
	});
});

/** A store whose first write of the device's choices fails, as a full disk would. */
class FailingOnceStore extends MemoryStore {
	private failed = false;
	override async set(key: string, value: unknown): Promise<void> {
		if (key === 'device-modes' && !this.failed) {
			this.failed = true;
			throw new Error('disk full');
		}
		return super.set(key, value);
	}
}

/** A store slow to read the device's choices back while loading, as IndexedDB can be. */
class SlowChoicesStore extends MemoryStore {
	override async get<T>(key: string): Promise<T | undefined> {
		if (key === 'device-modes') await Bun.sleep(300);
		return super.get<T>(key);
	}
}

describe('joining again on the same computer', () => {
	test("the same person re-installing the vault in a new folder starts from an empty store, so nothing is deleted", async () => {
		// One computer: every vault folder shares its local stores (IndexedDB is one per origin), found by name.
		const computer = new Map<string, MemoryStore>();
		const storeFor = (info: DeviceInfo) => {
			const name = localStoreName(info);
			if (!computer.has(name)) computer.set(name, new MemoryStore());
			return computer.get(name)!;
		};
		for (let i = 0; i < 5; i++) laptop.fs.put(`Shared/Note ${i}.md`, `note ${i}\n`);
		await world.settle();
		const ida = await world.join(await laptop.engine.api.invite('person'), 'Ida', "Ida's PC", 'Ida', { storeFor });
		await online(ida);
		await world.settle();
		expect(ida.fs.text('Shared/Note 3.md')).toBe('note 3\n');
		// Her folder is deleted without unpairing; she installs the vault again with a link for her own device.
		await ida.engine.stop();
		ida.online = false;
		const again = await world.join(await laptop.engine.api.invite('device', false, undefined, { personId: ida.info.personId }), 'Ida', "Ida's PC", undefined, { storeFor });
		await online(again);
		await world.settle();

		expect(again.engine.progress.state).not.toBe('paused');
		const live = (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted && f.path.startsWith('Shared/'));
		expect(live).toHaveLength(5);
		expect(laptop.fs.text('Shared/Note 3.md')).toBe('note 3\n');
		expect(again.fs.text('Shared/Note 3.md')).toBe('note 3\n');
	});
});
