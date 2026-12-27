import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { online, until, World, type TestDevice } from './harness';

/**
 * Choosing what a device keeps ("Not on this device", selective sync wave 1). The phone stops keeping a folder;
 * the laptop, Basia and the server must never see that as a deletion.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	for (const d of [phone, basia]) await online(d);
	await world.settle();
});

afterAll(() => world.stop());

const has = (d: TestDevice, path: string) => d.fs.files.has(path);
const serverPaths = async (d: TestDevice) => (await d.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => f.path);

describe('not on this device', () => {
	test("skipping a folder removes the phone's copies and nothing else, even with many files", async () => {
		for (let i = 0; i < 30; i++) laptop.fs.put(`Archive/Old ${i}.md`, `old note ${i}\n`);
		laptop.fs.put('Archive/scan.png', 'PNG archive-bytes');
		laptop.fs.put('Notes/Keep.md', 'keep me\n');
		await world.settle();
		expect(phone.fs.text('Archive/Old 3.md')).toBe('old note 3\n');
		expect(phone.engine.onDevice('Archive').files).toBe(31);

		const result = await phone.engine.setDeviceMode('Archive', 'skip');
		expect(result.removed.length).toBe(31);
		expect(result.kept).toEqual([]);
		expect([...phone.fs.files.keys()].some((p) => p.startsWith('Archive/'))).toBe(false);
		expect(phone.fs.text('Notes/Keep.md')).toBe('keep me\n');

		await world.settle();
		// Never a deletion: not paused by the brake, and everyone else still has every file.
		expect(phone.engine.progress.state).not.toBe('paused');
		expect(laptop.fs.text('Archive/Old 3.md')).toBe('old note 3\n');
		expect(basia.fs.text('Archive/scan.png')).toBe('PNG archive-bytes');
		expect((await serverPaths(laptop)).filter((p) => p.startsWith('Archive/')).length).toBe(31);
		expect(phone.engine.deviceModes()).toEqual([{ path: 'Archive', mode: 'skip' }]);
	});

	test('new files and edits there from other devices never arrive on the phone', async () => {
		laptop.fs.put('Archive/New.md', 'new in archive\n');
		basia.fs.put('Archive/Hers.md', 'basia archived\n');
		laptop.fs.put('Archive/Old 1.md', 'old note 1, edited\n');
		await world.settle();
		expect(has(phone, 'Archive/New.md')).toBe(false);
		expect(has(phone, 'Archive/Hers.md')).toBe(false);
		expect(has(phone, 'Archive/Old 1.md')).toBe(false);
		expect(laptop.fs.text('Archive/Hers.md')).toBe('basia archived\n');
	});

	test('it lasts through a restart, still without deleting anything', async () => {
		await phone.engine.stop();
		// What a fresh engine would start with: the choices must come back from the store, not from memory.
		(phone.engine as unknown as { modes: unknown[] }).modes = [];
		await phone.engine.start();
		await world.settle();
		expect(phone.engine.deviceModes()).toEqual([{ path: 'Archive', mode: 'skip' }]);
		expect(has(phone, 'Archive/Old 2.md')).toBe(false);
		expect(laptop.fs.text('Archive/Old 2.md')).toBe('old note 2\n');
		laptop.fs.put('Archive/After restart.md', 'later\n');
		await world.settle();
		expect(has(phone, 'Archive/After restart.md')).toBe(false);
	});

	test('a file the phone makes there is its own: it syncs and stays', async () => {
		phone.fs.put('Archive/From phone.md', 'made on the phone\n');
		await world.settle();
		expect(laptop.fs.text('Archive/From phone.md')).toBe('made on the phone\n');
		expect(phone.fs.text('Archive/From phone.md')).toBe('made on the phone\n');
		laptop.fs.put('Archive/From phone.md', 'made on the phone\nedited on the laptop\n');
		await world.settle();
		expect(phone.fs.text('Archive/From phone.md')).toBe('made on the phone\nedited on the laptop\n');
	});

	test('a file of the phone moved into the folder elsewhere stays on the phone', async () => {
		laptop.fs.put('Notes/Moving.md', 'moving\n');
		await world.settle();
		await laptop.fs.rename('Notes/Moving.md', 'Archive/Moving.md');
		laptop.engine.fileRenamed('Notes/Moving.md', 'Archive/Moving.md');
		await world.settle();
		expect(phone.fs.text('Archive/Moving.md')).toBe('moving\n');
		expect(has(phone, 'Notes/Moving.md')).toBe(false);
	});

	test('a change still waiting on the phone goes up before its copy goes', async () => {
		laptop.fs.put('Drafts/Last words.md', 'draft\n');
		await world.settle();
		// Edited on the phone, not yet synced, then the folder is skipped at once.
		phone.fs.put('Drafts/Last words.md', 'draft\nfinished on the phone\n');
		const result = await phone.engine.setDeviceMode('Drafts', 'skip');
		expect(result.removed).toEqual(['Drafts/Last words.md']);
		await world.settle();
		expect(laptop.fs.text('Drafts/Last words.md')).toBe('draft\nfinished on the phone\n');
		expect(has(phone, 'Drafts/Last words.md')).toBe(false);
	});

	test('a subfolder set to stay keeps its files: the nearest setting wins', async () => {
		laptop.fs.put('Archive/Pinned/Keep this.md', 'pinned\n');
		await world.settle();
		expect(has(phone, 'Archive/Pinned/Keep this.md')).toBe(false);
		const result = await phone.engine.setDeviceMode('Archive/Pinned', 'keep');
		expect(result.downloaded).toEqual(['Archive/Pinned/Keep this.md']);
		laptop.fs.put('Archive/Pinned/Another.md', 'also pinned\n');
		await world.settle();
		expect(phone.fs.text('Archive/Pinned/Keep this.md')).toBe('pinned\n');
		expect(phone.fs.text('Archive/Pinned/Another.md')).toBe('also pinned\n');
		expect(has(phone, 'Archive/Old 4.md')).toBe(false);
	});

	test('keeping the folder again brings everything there down as it is now', async () => {
		const result = await phone.engine.setDeviceMode('Archive', null);
		expect(result.downloaded).toContain('Archive/Hers.md');
		expect(result.downloaded).toContain('Archive/scan.png');
		await world.settle();
		expect(phone.fs.text('Archive/Old 1.md')).toBe('old note 1, edited\n');
		expect(phone.fs.text('Archive/Hers.md')).toBe('basia archived\n');
		expect(phone.fs.text('Archive/scan.png')).toBe('PNG archive-bytes');
		expect(phone.fs.text('Archive/After restart.md')).toBe('later\n');
		expect(phone.engine.deviceModes()).toEqual([
			{ path: 'Archive/Pinned', mode: 'keep' },
			{ path: 'Drafts', mode: 'skip' }
		]);
		expect(phone.engine.progress.state).not.toBe('paused');
	});

	test('a note open in an editor stays until it is closed, then leaves', async () => {
		laptop.fs.put('Open/Being read.md', 'reading this\n');
		await world.settle();
		const live = await phone.engine.openNote('Open/Being read.md');
		expect(live).not.toBeNull();
		const result = await phone.engine.setDeviceMode('Open', 'skip');
		expect(result.kept).toEqual([{ path: 'Open/Being read.md', reason: 'open' }]);
		expect(phone.fs.text('Open/Being read.md')).toBe('reading this\n');
		live!.close();
		await world.settle();
		expect(has(phone, 'Open/Being read.md')).toBe(false);
		expect(laptop.fs.text('Open/Being read.md')).toBe('reading this\n');
	});

	test('keeping a part again while offline downloads it once back online', async () => {
		laptop.fs.put('Later/One.md', 'one\n');
		await world.settle();
		await phone.engine.setDeviceMode('Later', 'skip');
		laptop.fs.put('Later/Two.md', 'two\n');
		await world.settle();
		const snapshot = phone.engine.api.snapshot;
		phone.engine.api.snapshot = async () => {
			throw new Error('offline');
		};
		try {
			const result = await phone.engine.setDeviceMode('Later', null);
			expect(result.downloaded).toEqual([]);
		} finally {
			phone.engine.api.snapshot = snapshot;
		}
		await world.settle();
		expect(phone.fs.text('Later/One.md')).toBe('one\n');
		expect(phone.fs.text('Later/Two.md')).toBe('two\n');
	});

	test('a removal cut short by a crash finishes on the next start, and is never a deletion', async () => {
		laptop.fs.put('Crash/Note.md', 'survives\n');
		await world.settle();
		await phone.engine.setDeviceMode('Crash', 'skip');
		// As if killed after forgetting the file but before removing it: the file is back, the journal names it.
		phone.fs.put('Crash/Note.md', 'survives\n');
		phone.store.data.set('device-removing', ['Crash/Note.md']);
		await phone.engine.stop();
		await phone.engine.start();
		await world.settle();
		expect(has(phone, 'Crash/Note.md')).toBe(false);
		expect(laptop.fs.text('Crash/Note.md')).toBe('survives\n');
		expect([...laptop.fs.files.keys()].some((p) => p.includes('conflict'))).toBe(false);
	});

	test('renaming a folder here moves the files this device skips in it, and the choice too', async () => {
		laptop.fs.put('Mixed/Here.md', 'here\n');
		laptop.fs.put('Mixed/Away/There.md', 'there\n');
		await world.settle();
		await phone.engine.setDeviceMode('Mixed/Away', 'skip');
		const inside = [...phone.fs.files.keys()].filter((p) => p.startsWith('Mixed/'));
		for (const p of inside) await phone.fs.rename(p, 'Renamed' + p.slice('Mixed'.length));
		phone.engine.folderRenamed('Mixed', 'Renamed');
		for (const p of inside) phone.engine.fileRenamed(p, 'Renamed' + p.slice('Mixed'.length));
		await world.settle();
		expect(laptop.fs.text('Renamed/Here.md')).toBe('here\n');
		expect(laptop.fs.text('Renamed/Away/There.md')).toBe('there\n');
		expect(has(laptop, 'Mixed/Away/There.md')).toBe(false);
		expect(has(phone, 'Renamed/Away/There.md')).toBe(false);
		expect(phone.engine.deviceModes()).toContainEqual({ path: 'Renamed/Away', mode: 'skip' });
	});

	test('a single file can be skipped too', async () => {
		laptop.fs.put('Videos/big.mp4', 'MP4 big-video-bytes');
		await world.settle();
		expect(phone.fs.text('Videos/big.mp4')).toBe('MP4 big-video-bytes');
		const result = await phone.engine.setDeviceMode('Videos/big.mp4', 'skip');
		expect(result.removed).toEqual(['Videos/big.mp4']);
		await world.settle();
		expect(has(phone, 'Videos/big.mp4')).toBe(false);
		expect(laptop.fs.text('Videos/big.mp4')).toBe('MP4 big-video-bytes');
	});

	test('what choosing would remove is counted only once every file here was looked at since the start', async () => {
		laptop.fs.put('Counted/a.md', 'a\n');
		await world.settle();
		expect(phone.engine.onDevice('Counted')).toEqual({ files: 1, bytes: 2, isCounted: true });
		// (Made just now, it is recorded before a choice that is made now has its turn.)
		phone.fs.put('Counted/b.md', 'b\n');
		phone.engine.fileChanged('Counted/b.md');
		expect(phone.engine.onDevice('Counted').isCounted).toBe(false);
		await world.settle();
		expect(phone.engine.onDevice('Counted')).toEqual({ files: 2, bytes: 4, isCounted: true });
		// (Told of right after another, it waits a moment for more of them, while nothing is at work.)
		phone.fs.put('Counted/c.png', 'c\n');
		for (const path of ['Counted/a.md', 'Counted/c.png']) phone.engine.fileChanged(path);
		for (; phone.engine.onDevice('Counted').files < 3; await Bun.sleep(1)) expect(phone.engine.onDevice('Counted').isCounted).toBe(false);
		await world.settle();

		// Started again out of the server's reach: it never gets to look at the files, so something added meanwhile isn't known of.
		await phone.engine.stop();
		const { changes } = phone.engine.api;
		phone.engine.api.changes = () => Promise.reject(new SyncError('network'));
		await phone.engine.start();
		await until(() => phone.engine.progress.state !== 'syncing');
		await phone.engine.idle();
		expect(phone.engine.onDevice('Counted')).toEqual({ files: 3, bytes: 6, isCounted: false });
		// (One file it knows of is just that one.)
		expect(phone.engine.onDevice('Counted/a.md')).toEqual({ files: 1, bytes: 2, isCounted: true });
		phone.engine.api.changes = changes;
		// The server's limit cuts the look short: there may be more that it hasn't got to.
		const { commit } = phone.engine.api;
		phone.engine.api.commit = () => Promise.reject(new SyncError('rate-limited'));
		phone.fs.put('Counted/c.png', 'another picture');
		await phone.engine.syncNow().catch(() => {});
		expect(phone.engine.onDevice('Counted').isCounted).toBe(false);
		phone.engine.api.commit = commit;
		await phone.engine.syncNow();
		await world.settle();
		expect(phone.engine.onDevice('Counted').isCounted).toBe(true);
	});
});
