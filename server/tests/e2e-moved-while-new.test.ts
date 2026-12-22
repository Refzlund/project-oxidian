import { afterEach, describe, expect, test } from 'bun:test';
import { offline, online, randomBytes, World, type TestDevice } from './harness';
import { copies, holding, sharing, WatchedNet } from './saved-meanwhile';

/**
 * Files new to a device, still coming down when their folder is renamed there. The device has no record of them yet, so
 * nothing but the download itself knows they are owed: one dropped because its name is moving never came again, and the
 * device said it was up to date.
 */
let world: World;
afterEach(() => world?.stop());

const files = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => p.endsWith('.png') || p.endsWith('.md')).sort();
/** How many files on the server hold each picture (a note has no content hash there). */
async function onServer(d: TestDevice): Promise<number[]> {
	const counts = new Map<string, number>();
	for (const f of (await d.engine.api.snapshot()).files) if (!f.deleted && f.kind === 'blob') counts.set(f.hash, (counts.get(f.hash) ?? 0) + 1);
	return [...counts.values()];
}

/** Renames a folder in the vault, as Obsidian tells of it: the folder, then each file in it. Returns what it moved. */
async function renameFolder(d: TestDevice, from: string, to: string): Promise<string[]> {
	const here = [...d.fs.files.keys()].filter((p) => p.startsWith(from + '/'));
	for (const p of here) await d.fs.rename(p, to + p.slice(from.length));
	d.engine.folderRenamed(from, to);
	for (const p of here) d.engine.fileRenamed(p, to + p.slice(from.length));
	return here;
}

describe('a folder renamed on a device while files new to it are still coming into it', () => {
	/** Arthur's vault, and a second device of his whose first sync brings it, on which `Pics` is renamed after `after` files. */
	async function firstSync(pictures: number, elsewhere: number, after: number): Promise<{ arthur: TestDevice; laptop: TestDevice }> {
		world = new World();
		const arthur = await world.setup('Arthur');
		await online(arthur);
		for (let i = 0; i < pictures; i++) arthur.fs.put(`Pics/${i}.png`, randomBytes(40_000, 100 + i));
		for (let i = 0; i < elsewhere; i++) arthur.fs.put(`Other/${i}.png`, randomBytes(300, 900 + i));
		for (let i = 0; i < 5; i++) arthur.fs.put(`Pics/Note ${i}.md`, `Note ${i}.\n`);
		await world.settle(3);
		const net = new WatchedNet();
		const laptop = await world.join(await arthur.engine.api.invite('device'), 'Arthur', "Arthur's new laptop", undefined, { fetch: net.fetch });
		let moved: string[] | null = null;
		net.watch(async () => {
			if (moved || files(laptop).filter((p) => p.startsWith('Pics/')).length < after) return;
			moved = [];
			moved = await renameFolder(laptop, 'Pics', 'Album');
		});
		await online(laptop);
		await world.settle(6);
		// (Premise: the folder was renamed with some of it there and some still to come.)
		expect(moved).not.toBeNull();
		expect(moved!.length).toBeGreaterThanOrEqual(after);
		expect(moved!.length).toBeLessThan(pictures + 5);
		return { arthur, laptop };
	}

	for (const [pictures, elsewhere] of [[40, 0], [40, 60]] as const)
		test(`its first sync, with ${elsewhere || 'nothing'} elsewhere: every file arrives, once, on both devices and the server`, async () => {
			const { arthur, laptop } = await firstSync(pictures, elsewhere, 8);
			expect(files(laptop)).toHaveLength(pictures + elsewhere + 5);
			expect(files(arthur)).toEqual(files(laptop));
			expect(await onServer(arthur)).toEqual(Array(pictures + elsewhere).fill(1));
			expect(copies(laptop)).toEqual([]);
			await offline(laptop);
			await online(laptop);
			await world.settle(3);
			expect(files(laptop)).toHaveLength(pictures + elsewhere + 5);
		}, 60_000);

	test('files he adds to a folder both have: they arrive', async () => {
		const shared = await sharing('Pics/first.png', randomBytes(200, 1));
		({ world } = shared);
		const { arthur, basia, net } = shared;
		let moved = false;
		net.watch(async () => {
			if (moved) return;
			moved = true;
			await renameFolder(basia, 'Pics', 'Album');
		});
		for (let i = 0; i < 12; i++) arthur.fs.put(`Pics/${i}.png`, randomBytes(40_000, 100 + i));
		await world.settle(6);
		expect(moved).toBe(true);
		for (let i = 0; i < 12; i++) for (const d of [arthur, basia]) expect(holding(d, randomBytes(40_000, 100 + i))).toHaveLength(1);
		expect(files(arthur)).toEqual(files(basia));
	}, 30_000);

	test('a new file he puts at a name whose old file she is renaming: both are there, on both devices', async () => {
		const NEW = randomBytes(200_000, 2);
		const shared = await sharing('Pics/plan.png', randomBytes(400_000, 1));
		({ world } = shared);
		const { arthur, basia, net } = shared;
		await offline(basia);
		arthur.fs.put('Big.png', randomBytes(900_000, 7));
		await arthur.engine.syncNow();
		// Deleted and made anew, so it is another file to sync, not a new version of hers.
		await arthur.fs.remove('Pics/plan.png', true);
		await arthur.engine.syncNow();
		arthur.fs.put('Pics/plan.png', NEW);
		await world.settle();
		let moved = false;
		net.watch(async (n) => {
			if (moved || n < 2) return;
			moved = true;
			await basia.fs.rename('Pics/plan.png', 'Pics/old plan.png');
			basia.engine.fileRenamed('Pics/plan.png', 'Pics/old plan.png');
		});
		await online(basia);
		await world.settle(6);
		expect(moved).toBe(true);
		for (const d of [arthur, basia]) expect(holding(d, NEW)).toHaveLength(1);
		expect(files(arthur)).toEqual(files(basia));
	}, 30_000);
});
