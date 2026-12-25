import { afterEach, beforeEach, expect, test } from 'bun:test';
import { realClock, SyncEngine, type Ports, type SyncProgress } from '@oxidian/sync-client';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * Another program empties a folder while Obsidian is open, and Oxidian knows that it wasn't done in Obsidian: he is asked, as after a
 * restart. What is deleted in Obsidian goes as ever.
 */
let world: World;
let pc: TestDevice;
let laptop: TestDevice;
/** What the person on the PC was asked, each time. */
let asked: SyncProgress['missing'][] = [];
/** What was deleted in Obsidian there, and what is being deleted in it. Whatever else is gone, another program deleted (`Ports.deletedBy`). */
const inObsidian = new Map<string, 'here' | 'under way'>();
/** The engine waits so long before another program's deletes are over (`ANOTHER_QUIET_MS`): shorter here. */
const QUIET = 10_000;
const HERE = 1_500;

beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	pc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'PC');
	await reopen();
});
afterEach(() => world.stop());

/** Obsidian is opened on the PC, after it was closed. */
async function reopen(meanwhile: () => unknown = () => {}, more: Partial<Ports> = {}): Promise<void> {
	if (pc.online) await offline(pc);
	await meanwhile();
	asked = [];
	inObsidian.clear();
	const { ports } = pc.engine as unknown as { ports: Ports };
	pc.engine = new SyncEngine({
		...ports,
		clock: { now: realClock.now, after: (ms, fn) => realClock.after(ms === QUIET ? HERE : ms, fn) },
		deletedBy: (path) => inObsidian.get(path) ?? 'another',
		...more
	});
	pc.engine.on('paused', () => asked.push(pc.engine.progress.missing));
	await online(pc);
	await world.settle();
}

const has = (d: TestDevice, paths: string[]) => paths.filter((path) => d.fs.files.has(path)).length;
const state = () => pc.engine.progress.state;
const inFolder = (folder: string, n: number) => Array.from({ length: n }, (_, i) => `${folder}/${i}.${i % 3 ? 'md' : 'csv'}`);
const textOf = (path: string) => `text of ${path}`;

/** A vault of these files and 48 others, of which the PC has seen all. */
async function vault(paths: string[], others = 48): Promise<string[]> {
	const all = [...paths, ...Array.from({ length: others }, (_, i) => `${['', 'Projects/', 'Daily/'][i % 3]}${i}.md`)];
	for (const path of all) pc.fs.put(path, textOf(path));
	await world.settle();
	await pc.engine.syncNow();
	expect(has(laptop, all)).toBe(all.length);
	return all;
}

/** Files are gone from the disk, and Obsidian tells of each. */
function gone(paths: string[], by: 'another program' | 'Obsidian'): void {
	for (const path of paths) pc.fs.files.delete(path);
	if (by === 'Obsidian') for (const path of paths) inObsidian.set(path, 'here');
	for (const path of paths) pc.engine.fileDeleted(path);
}

/** Another program deletes them one after the other, so long apart. */
async function slowly(paths: string[], apart: number, between: (i: number) => unknown = () => {}): Promise<void> {
	for (const [i, path] of paths.entries()) {
		gone([path], 'another program');
		await between(i);
		await Bun.sleep(apart);
	}
}

/** Somebody writes files on the laptop, and the PC hears of it. */
async function theirs(paths: string[], text = 'theirs'): Promise<void> {
	for (const path of paths) laptop.fs.put(path, text);
	for (const path of paths) laptop.engine.fileChanged(path);
	await laptop.engine.syncNow();
	await pc.engine.syncNow();
}

/** What was deleted until now has been counted, and had the time to be written anew. */
const waited = async () => {
	await pc.engine.idle();
	await Bun.sleep(HERE + 200);
	await world.settle();
};

for (const answer of ['delete', 'bring back'] as const)
	test(`a folder of 12 in a vault of 60 is emptied by another program: nothing leaves, he is asked a while later; then: ${answer}`, async () => {
		const recipes = inFolder('Recipes', 12);
		const all = await vault(recipes);
		gone(recipes, 'another program');
		await pc.engine.idle();
		await pc.engine.syncNow();
		expect([asked, state(), has(laptop, all)]).toEqual([[], 'syncing', 60]);
		await waited();
		expect([asked[0], state(), has(laptop, all), has(pc, recipes)]).toEqual([{ files: 12, folder: 'Recipes' }, 'paused', 60, 0]);
		if (answer === 'delete') pc.engine.confirmDeletes();
		else await pc.engine.bringBack();
		await world.settle();
		asked = [];
		await waited();
		for (const d of [pc, laptop]) expect([asked, state(), has(d, all)]).toEqual([[], 'idle', answer === 'delete' ? 48 : 60]);
	}, 60_000);

for (const [n, left, by, asks] of [
	[12, 0, 'Obsidian', false],
	[12, 1, 'another program', true],
	[12, 2, 'another program', false],
	[5, 0, 'another program', true],
	[4, 0, 'another program', false]
] as const)
	test(`${n - left} of a folder of ${n} are deleted by ${by}: ${asks ? 'he is asked' : 'they go, and nothing is asked'}`, async () => {
		const folder = inFolder('Work/Old', n);
		const all = await vault(folder);
		gone(folder.slice(left), by);
		await pc.engine.idle();
		await waited();
		if (asks) expect([asked[0], state(), has(laptop, all)]).toEqual([{ files: n - left, folder: 'Work/Old' }, 'paused', all.length]);
		else expect([asked, state(), has(laptop, all)]).toEqual([[], 'idle', all.length - n + left]);
	}, 60_000);

test('a folder is deleted in Obsidian as another program empties the one beside it: the first goes, and he is asked about the second alone', async () => {
	const [hers, theirs] = [inFolder('Work/Hers', 8), inFolder('Work/Theirs', 8)];
	const all = await vault([...hers, ...theirs]);
	for (const path of [...hers, ...theirs]) pc.fs.files.delete(path);
	for (const [i, path] of hers.entries()) {
		inObsidian.set(path, 'here');
		pc.engine.fileDeleted(path);
		pc.engine.fileDeleted(theirs[i]);
	}
	await pc.engine.idle();
	await waited();
	expect([asked[0], state(), has(laptop, hers), has(laptop, all)]).toEqual([{ files: 8, folder: 'Work/Theirs' }, 'paused', 0, all.length - 8]);
}, 60_000);

test('a folder is just being deleted in Obsidian, which tells of it only once all is gone, as another program deletes one file: nothing is asked', async () => {
	const hers = inFolder('Hers', 8);
	const all = await vault([...hers, 'Else/one.md']);
	for (const path of hers) inObsidian.set(path, 'under way');
	for (const path of hers) pc.fs.files.delete(path);
	gone(['Else/one.md'], 'another program');
	await Bun.sleep(400);
	for (const path of hers) pc.engine.fileDeleted(path);
	for (const path of hers) inObsidian.set(path, 'here');
	await pc.engine.idle();
	await waited();
	expect([asked, state(), has(laptop, all)]).toEqual([[], 'idle', 48]);
}, 60_000);

test('a program deletes a folder and writes it anew within moments, some of it changed: no question, no file is deleted, and the changes are edits', async () => {
	const site = inFolder('Site', 12);
	const all = await vault(site);
	const ids = site.map((path) => laptop.engine.fileIdOf(path));
	gone(site, 'another program');
	await Bun.sleep(700);
	expect(has(laptop, site)).toBe(12);
	for (const [i, path] of site.entries()) {
		pc.fs.put(path, i % 2 ? 'built anew' : textOf(path));
		pc.engine.fileCreated(path, pc.fs.files.get(path)!.bytes.length);
		await Bun.sleep(20);
	}
	await pc.engine.idle();
	await world.settle();
	expect(state()).toBe('idle');
	await waited();
	expect([asked, state(), has(laptop, all), site.map((path) => laptop.engine.fileIdOf(path))]).toEqual([[], 'idle', 60, ids]);
	expect(site.map((path) => laptop.fs.text(path))).toEqual(site.map((path, i) => (i % 2 ? 'built anew' : textOf(path))));
}, 60_000);

test('a program is just writing a folder anew as its deletes are counted, and has half of it: the other half doesn’t leave the vault meanwhile', async () => {
	const site = inFolder('Site', 12);
	const all = await vault(site);
	const ids = site.map((path) => laptop.engine.fileIdOf(path));
	gone(site, 'another program');
	const write = (paths: string[]) => {
		for (const path of paths) pc.fs.put(path, 'built anew');
		for (const path of paths) pc.engine.fileCreated(path, 10);
	};
	write(site.slice(0, 6));
	await Bun.sleep(700);
	expect(has(laptop, site)).toBe(12);
	write(site.slice(6));
	await waited();
	expect([asked, state(), has(laptop, all), site.map((path) => laptop.engine.fileIdOf(path))]).toEqual([[], 'idle', 60, ids]);
}, 60_000);

test('another program deletes most of the vault, and writes it anew: no question; and when it doesn’t, he is asked about all of it', async () => {
	const site = inFolder('Site', 40);
	const all = await vault(site, 20);
	gone(site, 'another program');
	await Bun.sleep(700);
	for (const path of site) pc.fs.put(path, textOf(path));
	for (const path of site) pc.engine.fileCreated(path, textOf(path).length);
	await waited();
	expect([asked, state(), has(laptop, all)]).toEqual([[], 'idle', 60]);
	gone(site, 'another program');
	await waited();
	expect([asked[0], state(), has(laptop, all)]).toEqual([{ files: 40, folder: 'Site' }, 'paused', 60]);
}, 60_000);

test('a program writes a folder anew without two of its files: those two go, and nothing is asked', async () => {
	const site = inFolder('Site', 12);
	const all = await vault(site);
	gone(site, 'another program');
	await Bun.sleep(700);
	for (const path of site.slice(2)) {
		pc.fs.put(path, 'built anew');
		pc.engine.fileCreated(path, 10);
	}
	await pc.engine.idle();
	expect([has(laptop, site), state()]).toEqual([12, 'syncing']);
	await waited();
	expect([asked, state(), has(laptop, site), has(laptop, all)]).toEqual([[], 'idle', 10, 58]);
}, 60_000);

test('the files are back while he is asked: the question is over at once, not at the next look at everything', async () => {
	const recipes = inFolder('Recipes', 12);
	const all = await vault(recipes);
	gone(recipes, 'another program');
	await waited();
	expect(state()).toBe('paused');
	for (const path of recipes) {
		pc.fs.put(path, textOf(path));
		pc.engine.fileCreated(path, textOf(path).length);
	}
	await pc.engine.idle();
	expect([state(), has(laptop, all)]).toEqual(['idle', 60]);
}, 60_000);

test('in a large vault, and Obsidian tells of three of them first and of the others a second later: he is asked about all', async () => {
	const recipes = inFolder('Recipes', 12);
	const all = await vault(recipes, 240);
	for (const path of recipes) pc.fs.files.delete(path);
	for (const path of recipes.slice(0, 3)) pc.engine.fileDeleted(path);
	await Bun.sleep(1_000);
	for (const path of recipes.slice(3)) pc.engine.fileDeleted(path);
	await waited();
	expect([asked[0], state(), has(laptop, all)]).toEqual([{ files: 12, folder: 'Recipes' }, 'paused', 252]);
}, 60_000);

test('a second folder is emptied while he is asked about the first: it is one question about both', async () => {
	const [one, two] = [inFolder('Work/One', 7), inFolder('Work/Two', 6)];
	const all = await vault([...one, ...two]);
	gone(one, 'another program');
	await waited();
	gone(two, 'another program');
	await pc.engine.idle();
	expect([asked.at(-1), has(laptop, all)]).toEqual([{ files: 13, folder: 'Work' }, all.length]);
}, 60_000);

for (const told of ['deleted first', 'new first'] as const)
	test(`another program moves a folder of 12, told of as ${told}: never a question, and all of it is there`, async () => {
		const trips = inFolder('Trips', 12);
		await vault(trips);
		const to = trips.map((path) => path.replace('Trips', 'Journeys/2026'));
		for (const [i, path] of trips.entries()) await pc.fs.rename(path, to[i]);
		if (told === 'deleted first') for (const path of trips) pc.engine.fileDeleted(path);
		for (const path of to) pc.engine.fileCreated(path, pc.fs.files.get(path)!.bytes.length);
		if (told === 'new first') for (const path of trips) pc.engine.fileDeleted(path);
		await pc.engine.idle();
		await waited();
		for (const d of [pc, laptop]) expect([asked, state(), has(d, to), has(d, trips)]).toEqual([[], 'idle', 12, 0]);
	}, 60_000);

test('another program takes a folder away, and puts it somewhere else only a moment later: nothing is asked, and all of it is there', async () => {
	const trips = inFolder('Trips', 12);
	await vault(trips);
	const files = trips.map((path) => pc.fs.files.get(path)!);
	const to = trips.map((path) => path.replace('Trips', 'Journeys'));
	gone(trips, 'another program');
	await Bun.sleep(700);
	expect(has(laptop, trips)).toBe(12);
	for (const [i, path] of to.entries()) pc.fs.files.set(path, files[i]);
	for (const [i, path] of to.entries()) pc.engine.fileCreated(path, files[i].bytes.length);
	await waited();
	for (const d of [pc, laptop]) expect([asked, state(), has(d, to), has(d, trips)]).toEqual([[], 'idle', 12, 0]);
}, 60_000);

test('Obsidian is closed before he is asked: nothing was deleted, and he is asked at the next start', async () => {
	const recipes = inFolder('Recipes', 12);
	const all = await vault(recipes);
	gone(recipes, 'another program');
	await Bun.sleep(600);
	await reopen();
	expect([asked[0], state(), has(laptop, all)]).toEqual([{ files: 12, folder: 'Recipes' }, 'paused', 60]);
}, 60_000);

test('a folder is deleted, and another moved, on his other device: sync takes them away here, and asks nothing', async () => {
	const [old, trips] = [inFolder('Old', 9), inFolder('Trips', 9)];
	await vault([...old, ...trips]);
	const remove = pc.fs.remove.bind(pc.fs);
	// (Obsidian tells of what sync removes too, as something done in it.)
	pc.fs.remove = async (path, trash) => {
		inObsidian.set(path, 'under way');
		await remove(path, trash);
		pc.engine.fileDeleted(path);
		inObsidian.set(path, 'here');
	};
	for (const path of old) await laptop.fs.remove(path, false);
	for (const path of old) laptop.engine.fileDeleted(path);
	for (const path of trips) await laptop.fs.rename(path, path.replace('Trips', 'Journeys'));
	laptop.engine.folderRenamed('Trips', 'Journeys');
	await laptop.engine.idle();
	await world.settle();
	await waited();
	for (const d of [pc, laptop]) expect([asked, state(), has(d, old), has(d, trips), has(d, trips.map((path) => path.replace('Trips', 'Journeys')))]).toEqual([[], 'idle', 0, 0, 9]);
}, 60_000);
for (const [came, what] of [['new', 'a new note of hers comes into it'], ['edit', 'she writes in one of its files, which comes back'], ['edit that is back', 'she writes in one of them, and Obsidian tells of that here too']] as const)
	test(`a folder of 8 is emptied by another program, and before he is asked ${what}: he is asked all the same`, async () => {
		const recipes = inFolder('Recipes', 8);
		const all = await vault(recipes);
		gone(recipes, 'another program');
		await Bun.sleep(500);
		await theirs([came === 'new' ? 'Recipes/New.md' : recipes[4]]);
		if (came === 'edit that is back') pc.engine.fileCreated(recipes[4], 6);
		await waited();
		const n = came === 'new' ? 8 : 7;
		expect([asked[0], state(), has(laptop, all), has(pc, recipes)]).toEqual([{ files: n, folder: 'Recipes' }, 'paused', 56, 8 - n]);
		pc.engine.confirmDeletes();
		await world.settle();
		expect([state(), has(laptop, recipes), laptop.fs.text(came === 'new' ? 'Recipes/New.md' : recipes[4])]).toEqual(['idle', 8 - n, 'theirs']);
	}, 60_000);

test('a folder is emptied by another program, and a new note comes into it before Obsidian tells of that: he is asked', async () => {
	const recipes = inFolder('Recipes', 8);
	const all = await vault(recipes);
	for (const path of recipes) pc.fs.files.delete(path);
	laptop.fs.put('Recipes/New.md', 'theirs');
	laptop.engine.fileChanged('Recipes/New.md');
	await until(() => pc.fs.files.has('Recipes/New.md'));
	for (const path of recipes) pc.engine.fileDeleted(path);
	await waited();
	expect([asked[0], state(), has(laptop, all), pc.fs.text('Recipes/New.md')]).toEqual([{ files: 8, folder: 'Recipes' }, 'paused', 56, 'theirs']);
}, 60_000);

test('no longer than Obsidian takes to close: the folder that another program is emptying stays in the vault, and what he deleted in Obsidian goes', async () => {
	const recipes = inFolder('Recipes', 8);
	const all = await vault(['Else/his.md', ...recipes]);
	gone(recipes.slice(0, 6), 'another program');
	gone(['Else/his.md'], 'Obsidian');
	// (A look at everything is under way as he closes it.)
	void pc.engine.syncNow();
	await offline(pc);
	await world.settle();
	expect([has(laptop, recipes), has(laptop, ['Else/his.md']), has(laptop, all)]).toEqual([8, 0, 56]);
}, 60_000);

for (const [n, others, why] of [[12, 48, 'the folder is empty in the end'], [45, 15, 'it is most of the vault in the end']] as const)
	test(`another program deletes ${n} files of a vault of ${n + others}, one after the other: none of them goes before the last, and he is asked, as ${why}`, async () => {
		const old = inFolder('Old', n);
		const all = await vault(old, others);
		const seen = new Set<number>();
		// (The look at everything in between finds one that Obsidian hasn't told of.)
		await slowly(old, n === 12 ? 400 : 80, async (i) => {
			if (i === 4) {
				pc.fs.files.delete(old[8]);
				await pc.engine.syncNow();
			}
			seen.add(has(laptop, all));
		});
		await waited();
		expect([[...seen], asked.at(-1), state(), has(laptop, all)]).toEqual([[n + others], { files: n, folder: 'Old' }, 'paused', n + others]);
		await pc.engine.bringBack();
		await world.settle();
		for (const d of [pc, laptop]) expect([state(), has(d, all)]).toEqual(['idle', n + others]);
	}, 60_000);

test('another program empties a folder slowly, and a new note comes into it meanwhile: he is asked', async () => {
	const recipes = inFolder('Recipes', 8);
	const all = await vault(recipes);
	await slowly(recipes, 300, (i) => i === 2 && theirs(['Recipes/New.md', 'Recipes/Other.md']));
	await waited();
	expect([asked.at(-1), state(), has(laptop, all), has(laptop, ['Recipes/New.md', 'Recipes/Other.md'])]).toEqual([{ files: 8, folder: 'Recipes' }, 'paused', 56, 2]);
}, 60_000);

test('a file that another program deletes, and one that he deletes in Obsidian meanwhile: his goes at once, the other a while later', async () => {
	const all = await vault(['Else/one.md', 'Else/two.md']);
	gone(['Else/one.md'], 'another program');
	await Bun.sleep(400);
	gone(['Else/two.md'], 'Obsidian');
	await pc.engine.idle();
	await laptop.engine.syncNow();
	expect([has(laptop, ['Else/one.md']), has(laptop, ['Else/two.md']), state()]).toEqual([1, 0, 'syncing']);
	await waited();
	expect([asked, state(), has(laptop, all)]).toEqual([[], 'idle', 48]);
}, 60_000);

test('a large folder is deleted in Obsidian file by file, and a look at everything falls into it: nothing is asked, and all of it goes', async () => {
	const hers = inFolder('Hers', 20);
	const all = await vault(hers);
	for (const path of hers) inObsidian.set(path, 'under way');
	for (const [i, path] of hers.entries()) {
		pc.fs.files.delete(path);
		// (Obsidian tells of each a while later.)
		if (i >= 8) pc.engine.fileDeleted(hers[i - 8]);
		if (i === 12) void pc.engine.syncNow();
		await Bun.sleep(100);
	}
	expect([asked, has(laptop, hers)]).toEqual([[], 20]);
	for (const path of hers.slice(-8)) pc.engine.fileDeleted(path);
	for (const path of hers) inObsidian.set(path, 'here');
	await world.settle();
	await waited();
	expect([asked, state(), has(laptop, hers), has(laptop, all)]).toEqual([[], 'idle', 0, 48]);
}, 60_000);

test('a folder is renamed in Obsidian while the deletes that another program made in it wait: those files go, the others are the same files under the new name', async () => {
	const recipes = inFolder('Recipes', 8);
	const all = await vault(recipes);
	const [lost, left] = [recipes.slice(0, 5), recipes.slice(5)];
	const ids = left.map((path) => laptop.engine.fileIdOf(path));
	const to = (path: string) => path.replace('Recipes', 'Food');
	gone(lost, 'another program');
	await Bun.sleep(500);
	for (const path of left) await pc.fs.rename(path, to(path));
	pc.engine.folderRenamed('Recipes', 'Food');
	await pc.engine.idle();
	await waited();
	expect([asked, state(), has(laptop, recipes), has(laptop, recipes.map(to)), has(laptop, all)]).toEqual([[], 'idle', 0, 3, 48]);
	expect(left.map((path) => laptop.engine.fileIdOf(to(path)))).toEqual(ids);
}, 60_000);

test('a program that saves one file by deleting it and making it anew, again and again: each time an edit, and what else it deleted goes', async () => {
	const all = await vault(['Else/log.md', 'Else/old.md']);
	const id = laptop.engine.fileIdOf('Else/log.md');
	gone(['Else/old.md'], 'another program');
	for (let i = 0; i < 6; i++) {
		gone(['Else/log.md'], 'another program');
		await Bun.sleep(100);
		pc.fs.put('Else/log.md', `saved ${i}`);
		pc.engine.fileCreated('Else/log.md', 7);
		await Bun.sleep(500);
	}
	await waited();
	expect([asked, state(), has(laptop, all), laptop.fs.text('Else/log.md'), laptop.engine.fileIdOf('Else/log.md')]).toEqual([[], 'idle', 49, 'saved 5', id]);
}, 60_000);

test('a program writes half of a folder anew and stops: he is asked about the other half', async () => {
	const site = inFolder('Site', 12);
	const all = await vault(site);
	gone(site, 'another program');
	await Bun.sleep(500);
	for (const path of site.slice(6)) {
		pc.fs.put(path, 'built anew');
		pc.engine.fileCreated(path, 10);
	}
	await waited();
	expect([asked[0], state(), has(laptop, all)]).toEqual([{ files: 6, folder: 'Site' }, 'paused', 60]);
}, 60_000);

for (const came of [false, true])
	test(`Obsidian is closed while another program deletes a folder slowly, which it finishes then${came ? ', and new notes come into it' : ''}: he is asked about all of it at the next start`, async () => {
		const recipes = inFolder('Recipes', 8);
		const all = await vault(recipes);
		await slowly(recipes.slice(0, 3), 200, (i) => came && i === 1 && theirs(['Recipes/New.md']));
		await reopen(async () => {
			for (const path of recipes) pc.fs.files.delete(path);
			if (!came) return;
			laptop.fs.put('Recipes/Other.md', 'theirs');
			await laptop.engine.syncNow();
		});
		await waited();
		expect([asked.at(-1), state(), has(laptop, all)]).toEqual([{ files: 8, folder: 'Recipes' }, 'paused', 56]);
	}, 60_000);
