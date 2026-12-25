import { afterEach, beforeEach, expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { OLD, PART, SyncEngine, type Ports, type SyncProgress } from '@oxidian/sync-client';
import { offline, online, World, type TestDevice } from './harness';

/**
 * Files vanish while Obsidian is open, which tells of each. A few go in the vault too; many, or all of a small vault, are asked about.
 */
let world: World;
let pc: TestDevice;
let laptop: TestDevice;

/** The settings folder of a vault with a few plugins: it stays where it is whatever becomes of the notes. */
const settings = [
	...['app', 'appearance', 'community-plugins', 'core-plugins', 'types'].map((name) => `.obsidian/${name}.json`),
	...Array.from({ length: 12 }, (_, i) => ['main.js', 'manifest.json', 'styles.css', 'data.json'].map((name) => `.obsidian/plugins/p${i}/${name}`)).flat()
];

/** A vault of that many files in two folders, and its settings, of which the PC has seen all. */
async function vault(count: number, by = pc): Promise<string[]> {
	for (const path of settings) pc.fs.put(path, path.endsWith('.json') ? '{}' : path);
	const paths = Array.from({ length: count }, (_, i) => `${i % 4 ? 'Big' : 'Kept'}/${i}.${i % 3 ? 'md' : 'csv'}`);
	for (const path of paths) by.fs.put(path, `text of ${path}`);
	await world.settle();
	await pc.engine.syncNow();
	return paths;
}

beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	pc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'PC');
	await online(pc);
});
afterEach(() => world.stop());

const has = (d: TestDevice, paths: string[]) => paths.filter((path) => d.fs.files.has(path)).length;
const state = () => pc.engine.progress.state;

/** They're gone from the disk at once, and Obsidian tells of them one by one. */
async function vanish(paths: string[], slowly = false): Promise<void> {
	for (const path of paths) pc.fs.files.delete(path);
	for (const [i, path] of paths.entries()) {
		pc.engine.fileDeleted(path);
		if (slowly && i % 10 === 9) await Bun.sleep(30);
	}
	await pc.engine.idle();
	await world.settle();
}

for (const [count, lost] of [[3, 3], [60, 60], [60, 40], [300, 300]] as const)
	for (const answer of ['delete', 'bring back'] as const)
		test(`${lost} of ${count} files vanish at once: asked about, nothing of it is seen elsewhere, all else goes on; then: ${answer}`, async () => {
			const paths = await vault(count);
			const gone = count === lost ? paths : paths.filter((path) => path.startsWith('Big/')).slice(0, lost);
			let told = 0;
			pc.engine.on('paused', ({ deletes }) => (told = deletes));
			await vanish(gone, count === 300);
			expect([state(), told, has(laptop, paths), has(pc, gone)]).toEqual(['paused', gone.length, count, 0]);
			pc.fs.put('New.md', 'mine');
			pc.engine.fileChanged('New.md');
			laptop.fs.put('Theirs.md', 'theirs');
			await world.settle();
			expect([state(), laptop.fs.text('New.md'), pc.fs.text('Theirs.md'), has(laptop, paths)]).toEqual(['paused', 'mine', 'theirs', count]);
			if (answer === 'delete') pc.engine.confirmDeletes();
			else await pc.engine.bringBack();
			await world.settle();
			for (const d of [pc, laptop]) expect([state(), has(d, gone), has(d, ['New.md', 'Theirs.md'])]).toEqual(['idle', answer === 'delete' ? 0 : gone.length, 2]);
		}, 60_000);

test('the question is still there after Obsidian was closed, and nothing comes back by itself', async () => {
	const paths = await vault(3);
	await vanish(paths);
	await offline(pc);
	pc.engine = new SyncEngine((pc.engine as unknown as { ports: Ports }).ports);
	await online(pc);
	await world.settle();
	expect([state(), has(laptop, paths), has(pc, paths)]).toEqual(['paused', 3, 0]);
}, 30_000);

test('a few deletes go at once, and one by one as many as he likes of a large vault', async () => {
	const paths = await vault(60);
	await vanish(paths.slice(0, 1));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 59]);
	await vanish(paths.slice(1, 15));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 45]);
}, 30_000);

test('files that vanish in several goes are counted together', async () => {
	const paths = await vault(60);
	for (const from of [0, 15]) await vanish(paths.slice(from, from + 15));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 30]);
	await vanish(paths.slice(30, 45));
	expect([state(), has(laptop, paths)]).toEqual(['paused', 30]);
}, 30_000);

test('one of two notes, and the only one there is, go without a question', async () => {
	const paths = await vault(2);
	await vanish(paths.slice(0, 1));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 1]);
	await vanish(paths.slice(1));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 0]);
}, 30_000);

for (const count of [3, 60])
	for (const how of ['in Obsidian', 'outside, told as deleted and new', 'outside, told as new and deleted'] as const)
		test(`all ${count} files are moved to another folder, ${how}: never a question, and all of them are there`, async () => {
			const paths = await vault(count);
			const to = (path: string) => `Moved/${path}`;
			for (const path of paths) await pc.fs.rename(path, to(path));
			if (how === 'in Obsidian') for (const path of paths) pc.engine.fileRenamed(path, to(path));
			else if (how === 'outside, told as deleted and new') {
				for (const path of paths) pc.engine.fileDeleted(path);
				for (const path of paths) pc.engine.fileChanged(to(path));
			} else {
				for (const path of paths) pc.engine.fileChanged(to(path));
				for (const path of paths) pc.engine.fileDeleted(path);
			}
			let asked = false;
			pc.engine.on('paused', () => (asked = true));
			await pc.engine.idle();
			await world.settle();
			for (const d of [pc, laptop]) expect([asked, state(), has(d, paths.map(to)), has(d, paths)]).toEqual([false, 'idle', count, 0]);
		}, 60_000);

test('a pass that runs while Obsidian is still telling of them sends none of them', async () => {
	const paths = await vault(60);
	for (const path of paths) pc.fs.files.delete(path);
	for (const [i, path] of paths.entries()) {
		pc.engine.fileDeleted(path);
		if (i === 25) void pc.engine.syncNow();
		if (i % 5 === 4) await Bun.sleep(20);
	}
	await world.settle();
	expect([state(), has(laptop, paths)]).toEqual(['paused', 60]);
}, 30_000);

/** Obsidian is opened again on the PC, after it was closed or ended. */
async function reopen(meanwhile: () => unknown = () => {}): Promise<void> {
	if (pc.online) await offline(pc);
	await meanwhile();
	pc.engine = new SyncEngine((pc.engine as unknown as { ports: Ports }).ports);
	await online(pc);
	await world.settle();
}

const big = (paths: string[]) => paths.filter((path) => path.startsWith('Big/'));

/** The PC's requests get no answer from now on. @returns what ends that */
async function cutOff(): Promise<() => void> {
	let cut = false;
	const { ports } = pc.engine as unknown as { ports: Ports };
	await offline(pc);
	pc.engine = new SyncEngine({ ...ports, fetch: ((url: string, init?: RequestInit) => (cut ? Promise.reject(new TypeError('no network')) : ports.fetch(url, init))) as typeof fetch });
	await online(pc);
	await world.settle();
	cut = true;
	return () => void (cut = false);
}

for (const [n, then] of [[45, 'he is asked about them, by their new names'], [8, 'they go, and are no question']] as const)
	test(`a folder of ${n} is renamed without a network, and its files vanish, told of by their new names: ${then}`, async () => {
		await vault(20);
		const old = Array.from({ length: n }, (_, i) => `Trips/${i}.md`);
		for (const path of old) pc.fs.put(path, `text of ${path}`);
		await world.settle();
		const ids = old.map((path) => pc.engine.fileIdOf(path));
		const back = await cutOff();
		const asked: SyncProgress['missing'][] = [];
		pc.engine.on('paused', () => asked.push(pc.engine.progress.missing));
		const renamed = old.map((path) => path.replace('Trips', 'Journeys'));
		for (const [i, path] of old.entries()) await pc.fs.rename(path, renamed[i]);
		pc.engine.folderRenamed('Trips', 'Journeys');
		await pc.engine.idle();
		for (const path of renamed) pc.fs.files.delete(path);
		for (const path of renamed) pc.engine.fileDeleted(path);
		await pc.engine.idle();
		expect([has(laptop, old), asked]).toEqual([n, []]);
		back();
		await world.settle();
		await world.settle();
		if (n === 8) {
			expect([asked, state(), has(laptop, old), has(laptop, renamed), has(pc, renamed)]).toEqual([[], 'idle', 0, 0, 0]);
			return;
		}
		expect([state(), asked.at(-1), has(laptop, old), has(laptop, renamed)]).toEqual(['paused', { files: n, folder: 'Journeys' }, 0, n]);
		await pc.engine.bringBack();
		await world.settle();
		for (const d of [pc, laptop]) expect([state(), has(d, old), has(d, renamed), renamed.map((path) => d.engine.fileIdOf(path))]).toEqual(['idle', 0, n, ids]);
	}, 60_000);

test('one of the files that vanish lies beside its place, where a write that was cut short left it: it is put back, and he is asked about the others', async () => {
	const paths = await vault(60);
	const lost = big(paths);
	const mine = lost.find((path) => path.endsWith('.csv'))!;
	for (const path of lost) pc.fs.files.delete(path);
	pc.fs.put(mine + OLD, 'mine');
	pc.fs.put(mine + PART, 'half');
	for (const path of lost) pc.engine.fileDeleted(path);
	await world.settle();
	expect([state(), pc.engine.progress.missing, has(laptop, paths), laptop.fs.text(mine), pc.fs.text(mine)]).toEqual(['paused', { files: 44, folder: 'Big' }, 60, 'mine', 'mine']);
}, 30_000);

test('one of many alike by size and time was moved and renamed as the others vanish: none of them goes unasked, as nothing says which one it was', async () => {
	await vault(20);
	const alike = Array.from({ length: 40 }, (_, i) => `Unpacked/${i}.csv`);
	for (const [i, path] of alike.entries()) pc.fs.put(path, String(i).padStart(9));
	for (const path of alike) pc.fs.files.get(path)!.mtime = pc.fs.files.get(alike[0])!.mtime;
	await world.settle();
	pc.fs.files.set('Else/other name.csv', { ...pc.fs.files.get(alike[7])! });
	pc.engine.fileChanged('Else/other name.csv');
	await vanish(alike);
	expect([state(), has(laptop, alike), laptop.fs.text('Else/other name.csv')]).toEqual(['paused', 40, '        7']);
}, 30_000);

test('he is asked about one folder and then the rest vanishes too: it is one question about all of them, and nothing comes back by itself', async () => {
	const paths = await vault(60);
	const asked: SyncProgress['missing'][] = [];
	pc.engine.on('paused', () => asked.push(pc.engine.progress.missing));
	await vanish(big(paths));
	expect(asked.at(-1)).toEqual({ files: 45, folder: 'Big' });
	await vanish(paths.filter((path) => !path.startsWith('Big/')));
	expect([asked.at(-1), state(), has(pc, paths), has(laptop, paths)]).toEqual([{ files: 60, folder: null }, 'paused', 0, 60]);
	await pc.engine.bringBack();
	await world.settle();
	expect([state(), has(pc, paths), has(laptop, paths), pc.engine.progress.missing]).toEqual(['idle', 60, 60, undefined]);
}, 30_000);

for (const told of [true, false])
	test(`a yes to one folder is none to the rest, when all the rest went missing just before it, ${told ? 'told of: he is asked about that' : 'with nothing told of it: that comes down again'}`, async () => {
		const paths = await vault(60);
		await vanish(big(paths));
		const rest = paths.filter((path) => !path.startsWith('Big/'));
		for (const path of rest) pc.fs.files.delete(path);
		if (told) for (const path of rest) pc.engine.fileDeleted(path);
		pc.engine.confirmDeletes();
		await world.settle();
		expect([state(), has(laptop, big(paths)), has(laptop, rest), has(pc, rest)]).toEqual([told ? 'paused' : 'idle', 0, 15, told ? 0 : 15]);
	}, 30_000);

for (const [what, count, gone] of [['a folder of 8 in a vault of many', 60, 8], ['all of a vault', 60, 60]] as const)
	for (const wait of [0, 150])
		test(`${what} is deleted in Obsidian, and a pass begins ${wait ? 'before Obsidian tells of it' : 'just then'}: ${gone < count ? 'it goes, and is no question' : 'he is asked'}`, async () => {
			const paths = await vault(count);
			const trips = Array.from({ length: 8 }, (_, i) => `Trips/${i}.md`);
			for (const path of trips) pc.fs.put(path, 'trip');
			await world.settle();
			let asked = false;
			pc.engine.on('paused', () => (asked = true));
			const lost = gone < count ? trips : [...paths, ...trips];
			for (const path of lost) pc.fs.files.delete(path);
			if (!wait) for (const path of lost) pc.engine.fileDeleted(path);
			const pass = pc.engine.syncNow();
			await Bun.sleep(wait);
			if (wait) for (const path of lost) pc.engine.fileDeleted(path);
			await pass;
			await world.settle();
			expect([asked, has(laptop, lost), has(pc, lost), has(laptop, paths)]).toEqual(gone < count ? [false, 0, 0, 60] : [true, 68, 0, 60]);
		}, 30_000);

test('a vault that is emptied, and told of, as something from elsewhere arrives in it: he is asked about all that is gone', async () => {
	const paths = await vault(8);
	for (const path of paths) pc.fs.files.delete(path);
	for (const path of paths) pc.engine.fileDeleted(path);
	laptop.fs.put('Big/new.md', 'theirs');
	laptop.engine.fileChanged('Big/new.md');
	await laptop.engine.idle();
	await world.settle();
	expect([state(), pc.engine.progress.missing?.files, has(laptop, paths), pc.fs.text('Big/new.md')]).toEqual(['paused', 8, 8, 'theirs']);
}, 30_000);

test('a small vault is emptied, and told of, and today’s note is made anew at once: he is asked about the others, and it replaces nobody’s text', async () => {
	const paths = await vault(8);
	for (const path of paths) pc.fs.files.delete(path);
	for (const path of paths) pc.engine.fileDeleted(path);
	pc.fs.put(paths[1], '# Today');
	pc.engine.fileCreated(paths[1], 7);
	await world.settle();
	const others = paths.filter((path) => path !== paths[1]);
	expect([state(), pc.engine.progress.missing?.files, has(laptop, others)]).toEqual(['paused', 7, 7]);
	for (const d of [laptop, pc]) expect([d.fs.text(paths[1]), [...d.fs.files.keys()].filter((path) => d.fs.text(path) === '# Today').length]).toEqual([`text of ${paths[1]}`, 1]);
}, 30_000);

test('a file that another program saves by deleting it and making it anew: an edit like any', async () => {
	const paths = await vault(8);
	pc.fs.files.delete(paths[1]);
	pc.engine.fileDeleted(paths[1]);
	pc.fs.put(paths[1], 'saved');
	pc.engine.fileChanged(paths[1]);
	await world.settle();
	expect([state(), laptop.fs.text(paths[1]), has(laptop, paths)]).toEqual(['idle', 'saved', 8]);
}, 30_000);

test('a drive that is taken out while Obsidian is open, which tells of all in it as deleted: none of it is deleted, nor asked about', async () => {
	const paths = await vault(60);
	const { fs } = pc;
	const { list, stat } = fs;
	const out = (path: string) => path.startsWith('Big/');
	Object.assign(fs, {
		list: async () => (await list.call(fs)).filter((e) => !out(e.path)),
		stat: (path: string) => (out(path) ? Promise.reject(new Error('not there now')) : stat.call(fs, path)),
		unseen: () => [{ path: 'Big', why: 'not there now' }]
	});
	for (const path of big(paths)) pc.engine.fileDeleted(path);
	await world.settle();
	expect([state(), has(laptop, paths)]).toEqual(['incomplete', 60]);
	Object.assign(fs, { list, stat, unseen: undefined });
	await world.settle();
	expect([state(), has(laptop, paths), has(pc, paths)]).toEqual(['idle', 60, 60]);
}, 30_000);

test('files that were just made say nothing against an ordinary delete of two of them', async () => {
	const paths = Array.from({ length: 8 }, (_, i) => `New/${i}.md`);
	for (const path of paths) pc.fs.put(path, `text of ${path}`);
	for (const path of paths) pc.engine.fileChanged(path);
	await world.settle();
	await vanish(paths.slice(0, 2));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 6]);
}, 30_000);

test('a note deleted on purpose, and one moved, a while after he was asked: they go, and the question stays about the same files', async () => {
	const paths = await vault(60);
	await vanish(big(paths));
	// (More than a minute later.)
	(pc.engine as unknown as { goneLately: Map<string, number> }).goneLately.clear();
	const [note, other] = paths.filter((path) => !path.startsWith('Big/'));
	await vanish([note]);
	pc.fs.files.set('Else/4.md', pc.fs.files.get(other)!);
	pc.engine.fileChanged('Else/4.md');
	await vanish([other]);
	expect([state(), pc.engine.progress.missing, has(laptop, paths), has(laptop, ['Else/4.md'])]).toEqual(['paused', { files: 45, folder: 'Big' }, 58, 1]);
}, 30_000);

test('after a yes, a single delete is no question again', async () => {
	const paths = await vault(60);
	await vanish(paths.slice(0, 25));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 35]);
	await vanish(paths.slice(25, 40));
	expect([state(), has(laptop, paths)]).toEqual(['paused', 35]);
	pc.engine.confirmDeletes();
	await world.settle();
	await vanish(paths.slice(40, 41));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 19]);
}, 30_000);

test('a program writes into the files before it deletes them: they are counted all the same', async () => {
	const paths = await vault(60);
	for (const path of paths) pc.fs.files.delete(path);
	for (const path of paths) pc.engine.fileChanged(path);
	await Bun.sleep(100);
	for (const path of paths) pc.engine.fileDeleted(path);
	await world.settle();
	expect([state(), has(laptop, paths)]).toEqual(['paused', 60]);
}, 30_000);

test('all files of a small vault vanish, and at first only one of them is told of', async () => {
	const paths = await vault(8);
	for (const path of paths) pc.fs.files.delete(path);
	pc.engine.fileDeleted(paths[0]);
	await world.settle();
	expect([state(), has(laptop, paths)]).toEqual(['paused', 8]);
}, 30_000);

test('all files of a small vault vanish but one, which is somewhere else now: he is asked about the others', async () => {
	const paths = await vault(8);
	await pc.fs.rename(paths[0], 'Elsewhere/0.csv');
	pc.engine.fileChanged('Elsewhere/0.csv');
	await vanish(paths);
	expect([state(), has(laptop, paths.slice(1)), has(laptop, ['Elsewhere/0.csv', paths[0]])]).toEqual(['paused', 7, 1]);
}, 30_000);

test('a whole folder is deleted into the vault’s own trash: that is no move, and he is asked', async () => {
	const paths = await vault(60);
	const lost = big(paths);
	for (const path of lost) await pc.fs.rename(path, `.trash/${path}`);
	for (const path of lost) pc.engine.fileDeleted(path);
	await world.settle();
	expect([state(), pc.engine.progress.missing, has(laptop, paths)]).toEqual(['paused', { files: 45, folder: 'Big' }, 60]);
}, 30_000);

test('what passes find missing by themselves is counted with what is told of', async () => {
	const paths = await vault(60);
	for (const path of paths.slice(0, 15)) pc.fs.files.delete(path);
	await world.settle();
	await vanish(paths.slice(15, 30));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 30]);
	for (const path of paths.slice(30, 45)) pc.fs.files.delete(path);
	await world.settle();
	expect([state(), has(laptop, paths)]).toEqual(['paused', 30]);
}, 30_000);

test('Obsidian tells of them for seconds on end: he is asked meanwhile, and everything else goes on', async () => {
	const paths = await vault(60);
	for (const path of paths) pc.fs.files.delete(path);
	laptop.fs.put('Theirs.md', 'theirs');
	void laptop.engine.syncNow();
	for (const path of paths.slice(0, 50)) {
		pc.engine.fileDeleted(path);
		await Bun.sleep(100);
	}
	expect([state(), pc.fs.text('Theirs.md'), has(laptop, paths)]).toEqual(['paused', 'theirs', 60]);
}, 30_000);

for (const [count, gone, then] of [[60, 1, 'gone'], [60, 4, 'gone'], [1, 1, 'gone'], [3, 3, 'asked'], [60, 60, 'asked']] as const)
	for (const ends of ['is closed', 'ends without a word'] as const)
		test(`${gone} of ${count} files are deleted and Obsidian ${ends} at once: ${then}, once and for all`, async () => {
			const paths = await vault(count);
			for (const path of paths.slice(0, gone)) {
				pc.fs.files.delete(path);
				pc.engine.fileDeleted(path);
			}
			if (ends === 'ends without a word') {
				// Nothing of it runs any more, and its store has what was written until then.
				await Bun.sleep(20);
				const store = pc.store as unknown as { data: Map<string, unknown> };
				const was = structuredClone([...store.data]);
				const api = pc.engine.api as unknown as { commit(): Promise<unknown> };
				api.commit = () => Promise.reject(new Error('ended'));
				await offline(pc);
				store.data.clear();
				for (const [key, value] of was) store.data.set(key, value);
				pc.engine = new SyncEngine((pc.engine as unknown as { ports: Ports }).ports);
			}
			for (let i = 0; i < 2; i++) {
				await reopen();
				const left = then === 'gone' ? count - gone : count;
				expect([i, state(), has(laptop, paths), has(pc, paths)]).toEqual([i, then === 'gone' ? 'idle' : 'paused', left, count - gone]);
			}
		}, 30_000);

for (const ended of [false, true])
	test(`the only two notes are deleted one by one with no connection${ended ? ', and Obsidian is closed after the first' : ''}: he is asked about them, and they do not come back by themselves`, async () => {
		const paths = await vault(2);
		const api = pc.engine.api as unknown as Record<string, unknown>;
		const real = api.commit;
		api.commit = () => Promise.reject(new SyncError('network'));
		for (const path of paths) {
			pc.fs.files.delete(path);
			pc.engine.fileDeleted(path);
			await Bun.sleep(500);
			if (ended) break;
		}
		if (ended) await reopen(() => pc.fs.files.delete(paths[1]));
		api.commit = real;
		await world.settle();
		expect([state(), has(laptop, paths), has(pc, paths)]).toEqual(['paused', 2, 0]);
	}, 30_000);

test('notes that are made another kind of file in Obsidian, all there are: never a question', async () => {
	const paths = await vault(3);
	const notes = paths.filter((path) => path.endsWith('.md'));
	const to = (path: string) => path.replace('.md', '.txt');
	let asked = false;
	pc.engine.on('paused', () => (asked = true));
	for (const path of notes) {
		await pc.fs.rename(path, to(path));
		pc.engine.fileRenamed(path, to(path));
	}
	await world.settle();
	for (const d of [pc, laptop]) expect([asked, has(d, notes), has(d, notes.map(to))]).toEqual([false, 0, notes.length]);
}, 30_000);

test('files kept in the cloud: a few that are deleted go, and all of them are asked about', async () => {
	for (const folder of ['Big', 'Kept']) await pc.engine.setDeviceMode(folder, 'demand');
	const paths = await vault(60, laptop);
	expect(pc.engine.placeholders().length).toBe(60);
	await vanish(paths.slice(0, 3));
	expect([state(), has(laptop, paths)]).toEqual(['idle', 57]);
	await vanish(paths.slice(3));
	expect([state(), has(laptop, paths)]).toEqual(['paused', 57]);
}, 30_000);
/** They go from the disk one after the other, and Obsidian tells of each as it goes. */
async function goSlowly(paths: string[], together: number, apart: number): Promise<void> {
	for (let i = 0; i < paths.length; i += together) {
		for (const path of paths.slice(i, i + together)) {
			pc.fs.files.delete(path);
			pc.engine.fileDeleted(path);
		}
		await Bun.sleep(apart);
	}
}

for (const [count, together, apart, gone] of [[60, 1, 120, 0], [220, 4, 360, 4]] as const)
	test(`most of ${count} files go one after the other, for seconds: he is asked about ${gone ? 'all but the first four, which nothing tells from an ordinary delete' : 'all of them'}`, async () => {
		const paths = await vault(count);
		const lost = big(paths);
		await goSlowly(lost, together, apart);
		await world.settle();
		expect([state(), pc.engine.progress.missing, has(laptop, paths)]).toEqual(['paused', { files: lost.length - gone, folder: 'Big' }, count - gone]);
		await pc.engine.bringBack();
		await world.settle();
		for (const d of [pc, laptop]) expect([state(), has(d, paths)]).toEqual(['idle', count - gone]);
	}, 60_000);

test('all of a large vault is gone at once, and Obsidian tells of three of them half a second before the others: he is asked about all', async () => {
	const paths = await vault(240);
	for (const path of paths) pc.fs.files.delete(path);
	for (const [i, path] of paths.entries()) {
		pc.engine.fileDeleted(path);
		if (i === 2) await Bun.sleep(450);
	}
	await world.settle();
	expect([state(), pc.engine.progress.missing, has(laptop, paths)]).toEqual(['paused', { files: 240, folder: null }, 240]);
}, 60_000);

for (const network of ['without a connection', 'before he was asked anew'] as const)
	test(`he is asked about 45 files, 55 others vanish ${network}, and he says yes: only the 45 go, and he is asked about the others`, async () => {
		const paths = Array.from({ length: 100 }, (_, i) => `${i < 45 ? 'Big' : 'Kept'}/${i}.${i % 3 ? 'md' : 'csv'}`);
		for (const path of settings) pc.fs.put(path, '{}');
		for (const path of paths) pc.fs.put(path, `text of ${path}`);
		await world.settle();
		const [first, rest] = [paths.slice(0, 45), paths.slice(45)];
		await reopen(() => first.forEach((path) => pc.fs.files.delete(path)));
		expect([state(), pc.engine.progress.missing]).toEqual(['paused', { files: 45, folder: 'Big' }]);
		const api = pc.engine.api as unknown as Record<'changes' | 'commit', () => Promise<unknown>>;
		const { changes, commit } = api;
		let answer = () => {};
		if (network === 'without a connection') for (const call of ['changes', 'commit'] as const) api[call] = () => Promise.reject(new SyncError('network'));
		else {
			// The pass reads the log for a while, before its scan tells of more.
			const held = new Promise<void>((go) => (answer = go));
			api.changes = (...args: unknown[]) => held.then(() => (changes as (...given: unknown[]) => Promise<unknown>).apply(api, args));
		}
		for (const path of rest) pc.fs.files.delete(path);
		for (const path of rest) pc.engine.fileDeleted(path);
		await Bun.sleep(1_000);
		expect(pc.engine.progress.missing).toEqual({ files: 45, folder: 'Big' });
		pc.engine.confirmDeletes();
		await Bun.sleep(200);
		answer();
		Object.assign(api, { changes, commit });
		await world.settle();
		expect([has(laptop, first), has(laptop, rest), state(), pc.engine.progress.missing]).toEqual([0, 55, 'paused', { files: 55, folder: 'Kept' }]);
		await pc.engine.bringBack();
		await world.settle();
		for (const d of [pc, laptop]) expect([state(), has(d, rest), has(d, first)]).toEqual(['idle', 55, 0]);
	}, 60_000);

test('most of the vault is missing, and an older backup of it lies beside: those are other files, so he is asked, and the newest stay', async () => {
	const paths = await vault(40);
	const lost = big(paths);
	const backup = (path: string) => path.replace('Big/', 'From my backup/');
	await reopen(() => {
		for (const path of lost) {
			pc.fs.files.delete(path);
			pc.fs.put(backup(path), `older than ${path}`);
		}
	});
	expect([state(), pc.engine.progress.missing, has(laptop, lost), has(laptop, lost.map(backup))]).toEqual(['paused', { files: 30, folder: 'Big' }, 30, 30]);
	expect(laptop.fs.text(lost[0])).toBe(`text of ${lost[0]}`);
}, 60_000);

test('a folder with most of the vault is moved by a program that keeps no times, while Obsidian is open: never a question', async () => {
	const paths = await vault(40);
	const lost = big(paths);
	const to = (path: string) => path.replace('Big/', 'Moved/');
	let asked = false;
	pc.engine.on('paused', () => (asked = true));
	for (const path of lost) {
		pc.fs.put(to(path), pc.fs.text(path)!);
		pc.fs.files.delete(path);
	}
	for (const path of lost) pc.engine.fileDeleted(path);
	for (const path of lost) pc.engine.fileChanged(to(path));
	await pc.engine.idle();
	await world.settle();
	for (const d of [pc, laptop]) expect([asked, state(), has(d, lost), has(d, lost.map(to))]).toEqual([false, 'idle', 0, 30]);
}, 60_000);

test('most files kept in the cloud are missing, and new files have the names of ten of them: he is asked about all that are missing', async () => {
	for (const folder of ['Big', 'Kept']) await pc.engine.setDeviceMode(folder, 'demand');
	const paths = await vault(60, laptop);
	const lost = big(paths);
	await reopen(() => {
		for (const path of lost) pc.fs.files.delete(path);
		for (const path of lost.slice(0, 10)) pc.fs.put(`Else/${path.slice(4)}`, 'something else, with the same name');
	});
	expect([state(), pc.engine.progress.missing, has(laptop, paths)]).toEqual(['paused', { files: 45, folder: 'Big' }, 60]);
}, 60_000);

test('a few files go, each while the disk is looked at for those before: they go in the vault too, and nothing is asked', async () => {
	const paths = await vault(60);
	await goSlowly(paths.slice(0, 12), 1, 350);
	await world.settle();
	expect([state(), has(laptop, paths)]).toEqual(['idle', 48]);
}, 30_000);

test('a single delete in a large vault lists no disk, and nor do ten', async () => {
	const paths = await vault(300);
	await Bun.sleep(2_100);
	await world.settle();
	const { list } = pc.fs;
	let lists = 0;
	pc.fs.list = () => (lists++, list.call(pc.fs));
	for (const some of [paths.slice(0, 1), paths.slice(1, 11)]) {
		for (const path of some) pc.fs.files.delete(path);
		for (const path of some) pc.engine.fileDeleted(path);
		await pc.engine.idle();
	}
	await laptop.engine.syncNow();
	expect([lists, has(laptop, paths)]).toEqual([0, 289]);
}, 30_000);
