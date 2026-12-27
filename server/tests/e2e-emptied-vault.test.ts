import { afterEach, expect, test } from 'bun:test';
import { SyncEngine, type Ports } from '@oxidian/sync-client';
import { offline, online, World, type TestDevice } from './harness';

/**
 * A vault, or a folder of it, is emptied by something else than its person: another program, a drive that isn't there, a cleaned disk.
 * Nothing of it may be deleted for everyone unasked. The vaults here are as real ones are: their settings folder syncs too, and stays
 * when the notes are taken away.
 */
let world: World;
let laptop: TestDevice;
let pc: TestDevice;
/** What the person on the PC is told or asked, since Obsidian was last opened there. */
let said: string[] = [];
afterEach(() => world?.stop());

const settings: Record<string, string> = {
	'.obsidian/app.json': '{"promptDelete":false}',
	'.obsidian/appearance.json': '{"baseFontSize":16}',
	'.obsidian/core-plugins.json': '["daily-notes"]',
	'.obsidian/community-plugins.json': '["calendar"]',
	'.obsidian/plugins/calendar/main.js': 'module.exports = {}',
	'.obsidian/plugins/calendar/manifest.json': '{"id":"calendar","version":"1.0.0"}',
	'.obsidian/plugins/calendar/data.json': '{"weekStart":"monday"}',
	'.obsidian/snippets/wide.css': '.wide {}',
	'.trash/Old.md': 'thrown away',
	'.DS_Store': 'x'
};

/** Notes and other files, some in the vault itself and some in folders. */
const files = (n: number) => Array.from({ length: n }, (_, i) => `${['', 'Projects/', 'Projects/House/', 'Daily/'][i % 4]}${i}.${i % 5 === 4 ? 'csv' : 'md'}`);
const inFolder = (folder: string, n: number) => Array.from({ length: n }, (_, i) => `${folder}/${i}.${i % 3 === 2 ? 'csv' : 'md'}`);
const has = (d: TestDevice, paths: string[]) => paths.filter((path) => d.fs.files.has(path)).length;
const ports = () => (pc.engine as unknown as { ports: Ports }).ports;
/** Taken away from outside: nothing tells Obsidian of it. */
const lose = (paths: string[]) => paths.forEach((path) => pc.fs.files.delete(path));

async function vault(paths: string[], more: Record<string, string> = {}): Promise<void> {
	said = [];
	world = new World();
	laptop = await world.setup('Arthur');
	for (const [path, text] of Object.entries({ ...settings, ...more })) laptop.fs.put(path, text);
	for (const path of paths) laptop.fs.put(path, `text of ${path}`);
	await online(laptop);
	await world.settle();
	pc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'PC');
	await online(pc);
	await world.settle(3);
	expect([has(pc, paths), has(pc, Object.keys(settings))]).toEqual([paths.length, Object.keys(settings).length]);
}

/** Obsidian is closed on the PC and opened again: a new engine, over the same store and disk. */
async function closed(meanwhile: () => unknown, more: Partial<Ports> = {}): Promise<void> {
	if (pc.online) await offline(pc);
	await meanwhile();
	said = [];
	pc.engine = new SyncEngine({ ...ports(), ...more });
	pc.engine.on('folder-reset', ({ reason, files: n }) => said.push(`${reason}: ${n}`));
	pc.engine.on('paused', ({ deletes }) => said.push(`asked about ${deletes}`));
	await online(pc);
}

/** The PC's requests get no answer from now on, also once Obsidian was closed. @returns what ends that */
async function cutOff(): Promise<() => void> {
	let cut = false;
	const { fetch: net } = ports();
	await closed(() => {}, { fetch: ((url: string, init?: RequestInit) => (cut ? Promise.reject(new TypeError('no network')) : net(url, init))) as typeof fetch });
	await world.settle(2);
	cut = true;
	return () => void (cut = false);
}

/** A folder is renamed in Obsidian on the PC. */
async function renameFolder(from: string, to: string, paths: string[]): Promise<string[]> {
	const at = paths.map((path) => path.replace(from, to));
	for (const [i, path] of paths.entries()) await pc.fs.rename(path, at[i]);
	pc.engine.folderRenamed(from, to);
	return at;
}

/** Somebody writes into files of the vault on another device. */
async function elsewhere(paths: string[], text = 'theirs'): Promise<void> {
	for (const path of paths) laptop.fs.put(path, text);
	await laptop.engine.syncNow();
}

/** From now on a part of the PC's disk can't be looked at, as the plugin's file system tells it. @returns what ends that */
function hide(part: string, stat: 'fails' | 'says that nothing is there' = 'fails'): () => void {
	const { list, stat: ask } = pc.fs;
	const inside = (path: string) => path === part || path.startsWith(`${part}/`);
	const why = `EACCES: ${part}`;
	const answer = () => (stat === 'fails' ? Promise.reject(new Error(why)) : Promise.resolve(null));
	Object.assign(pc.fs, {
		list: async () => (await list.call(pc.fs)).filter(({ path }) => !inside(path)),
		stat: (path: string) => (inside(path) ? answer() : ask.call(pc.fs, path)),
		unseen: () => [{ path: part, why }]
	});
	return () => void Object.assign(pc.fs, { list, stat: ask, unseen: () => [] });
}

async function whole(paths: string[], told: number | null = paths.length): Promise<void> {
	await world.settle();
	expect([has(laptop, paths), has(pc, paths), pc.engine.progress.state]).toEqual([paths.length, paths.length, 'idle']);
	if (told !== null) expect(said).toEqual([`emptied: ${told}`]);
}

/** Asked about so many files, all of which the vault still has. (`said` may have it several times: each pass finds them missing.) */
async function asked(paths: string[], n = paths.length): Promise<void> {
	for (let i = 0; i < 2; i++) {
		await world.settle(2);
		expect([i, pc.engine.progress.state, has(laptop, paths), [...new Set(said)]]).toEqual([i, 'paused', paths.length, [`asked about ${n}`]]);
	}
}

// ── The whole vault ──

for (const n of [1, 3, 19, 120]) {
	const paths = files(n);
	test(`a vault of ${n}, emptied while Obsidian is closed, its settings still there: all of it comes down again`, async () => {
		await vault(paths);
		await closed(() => lose(paths));
		await whole(paths);
		expect(has(laptop, Object.keys(settings))).toBe(Object.keys(settings).length);
	}, 60_000);

	test(`a vault of ${n}, emptied, and one of them changed on another device meanwhile, and one new there`, async () => {
		await vault(paths);
		await closed(async () => {
			lose(paths);
			await elsewhere([paths[n >> 1], 'New.md']);
		});
		await whole([...paths, 'New.md'], n);
		expect(pc.fs.text(paths[n >> 1])).toBe('theirs');
	}, 60_000);
}

test('a small vault with as many settings files as a few plugins bring', async () => {
	const paths = files(40);
	await vault(paths, Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`.obsidian/plugins/p${i >> 2}/part ${i}.json`, '{}'])));
	await closed(() => lose(paths));
	await whole(paths);
}, 60_000);

for (const [n, changed] of [[2, 1], [3, 2], [5, 4]] as const)
	test(`a vault of ${n}, emptied, and ${changed} of them changed on another device meanwhile`, async () => {
		const paths = files(n);
		await vault(paths);
		await closed(async () => {
			lose(paths);
			await elsewhere(paths.slice(0, changed));
		});
		await whole(paths);
	}, 60_000);

test('emptied at two starts in a row, and closed as soon as the files are back', async () => {
	const paths = files(6);
	await vault(paths);
	for (let i = 0; i < 2; i++) {
		await closed(async () => {
			lose(paths);
			await elsewhere([paths[1]], `theirs ${i}`);
		});
		await pc.engine.idle();
		await laptop.engine.syncNow();
		expect([i, has(laptop, paths), has(pc, paths)]).toEqual([i, 6, 6]);
	}
}, 60_000);

test('emptied after a first sync that was cut short, to begin again', async () => {
	const paths = files(30);
	await vault([]);
	await offline(pc);
	await elsewhere(paths, 'text');
	const net = { cut: false };
	let tablet: TestDevice | null = null;
	tablet = pc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Tablet', undefined, {
		transfers: 1,
		fetch: ((url: string, init?: RequestInit) => {
			if (tablet && has(tablet, paths) >= 10) net.cut = true;
			return net.cut ? Promise.reject(new TypeError('no network')) : fetch(url, init);
		}) as typeof fetch
	});
	await online(pc);
	for (let i = 0; i < 200 && !net.cut; i++) await Bun.sleep(20);
	await pc.engine.idle();
	const here = has(pc, paths);
	expect([here >= 10, here < 30]).toEqual([true, true]);
	await closed(() => lose(paths), { fetch: ((url: string, init?: RequestInit) => fetch(url, init)) as typeof fetch });
	await whole(paths, null);
}, 60_000);

/** What it said is there for everyone, and so is what was made anew, beside it. */
async function bothKept(path: string, was = `text of ${path}`, anew = '# Today'): Promise<void> {
	for (const d of [laptop, pc]) {
		const texts = [...d.fs.files.keys()].filter((at) => !at.startsWith('.')).map((at) => d.fs.text(at));
		expect([d.name, d.fs.text(path), texts.filter((text) => text === anew).length]).toEqual([d.name, was, 1]);
	}
}

for (const how of ['before Obsidian opens', 'as Obsidian opens, which tells of it at once', 'once Obsidian is open, with no network yet', 'the same, and it was changed elsewhere'] as const)
	test(`emptied, and today's note made anew ${how}: it replaces nobody's text`, async () => {
		const paths = files(5);
		const today = paths[1];
		await vault(paths);
		await offline(pc);
		lose(paths);
		const theirs = how === 'the same, and it was changed elsewhere';
		if (theirs) await elsewhere([today]);
		if (how === 'before Obsidian opens') {
			pc.fs.put(today, '# Today');
			await closed(() => {});
		} else if (how === 'as Obsidian opens, which tells of it at once') {
			const opened = closed(() => {});
			await Bun.sleep(0);
			pc.fs.put(today, '# Today');
			pc.engine.fileCreated(today, 7);
			await opened;
		} else {
			const net = { cut: true };
			const { fetch: online } = ports();
			await closed(() => {}, { fetch: ((url: string, init?: RequestInit) => (net.cut ? Promise.reject(new TypeError('no network')) : online(url, init))) as typeof fetch }).catch(() => {});
			pc.fs.put(today, '# Today');
			pc.engine.fileCreated(today, 7);
			expect(await pc.engine.openNote(today)).toBeNull();
			await pc.engine.idle();
			net.cut = false;
		}
		await whole(paths, null);
		await bothKept(today, theirs ? 'theirs' : undefined);
	}, 60_000);

test('a folder is cleared out by hand but for one file, which is written to: he is asked about the others, and that one is an edit', async () => {
	const work = inFolder('Journal', 9);
	const others = files(20);
	await vault([...work, ...others]);
	const { synced } = pc.engine.progress;
	await closed(() => {
		lose(work);
		pc.fs.put(work[3], 'mine');
	});
	await asked(work, 8);
	for (const d of [laptop, pc]) expect([d.fs.text(work[3]), [...d.fs.files.keys()].filter((path) => path.startsWith('Journal/')).length]).toEqual(['mine', d === pc ? 1 : 9]);
	// The missing ones aren't among those that are here and in step.
	expect(pc.engine.progress.synced).toBe(synced - 8);
}, 60_000);

test('emptied, and files that were put back as they were, only later: no copies', async () => {
	const paths = files(12);
	await vault(paths);
	await closed(() => {
		lose(paths);
		for (const path of paths.slice(0, 4)) pc.fs.put(path, `text of ${path}`);
	});
	await whole(paths, null);
	for (const d of [laptop, pc]) expect([...d.fs.files.keys()].filter((path) => !path.startsWith('.')).length).toBe(12);
}, 60_000);

test('emptied while Obsidian is open, and nothing told of it before a note arrives from another device', async () => {
	const paths = files(6);
	await vault(paths);
	lose(paths);
	await elsewhere([paths[1]]);
	for (let i = 0; i < 100 && !pc.fs.files.has(paths[1]); i++) await Bun.sleep(20);
	await whole(paths, null);
}, 60_000);

test('Obsidian ends after each single thing it writes down, as it starts with the vault emptied and a note changed elsewhere', async () => {
	const paths = files(4);
	const lost: string[] = [];
	let tried = 0;
	for (let ends = 0; tried === ends; ends++) {
		await vault(paths);
		const { store, fs, fetch: net } = ports();
		const state = { dead: false, written: 0 };
		const ending = <T extends object>(of: T, counted: string[], stopped: string[]): T =>
			new Proxy(of, {
				get(target, key) {
					const was = Reflect.get(target, key, target) as unknown;
					if (typeof was !== 'function') return was;
					return (...args: unknown[]) => {
						if (counted.includes(String(key)) && state.written++ === ends) state.dead = true;
						if (state.dead && stopped.includes(String(key))) return Promise.reject(new Error('ended'));
						return (was as (...a: unknown[]) => unknown).apply(target, args);
					};
				}
			});
		await closed(
			async () => {
				lose(paths);
				await elsewhere([paths[1]]);
			},
			{
				store: ending(store, ['set', 'delete'], ['get', 'set', 'delete', 'keys']),
				fs: ending(fs, [], ['list', 'write', 'writeText', 'replaceText', 'rename', 'remove']),
				fetch: ((url: string, init?: RequestInit) => (state.dead ? Promise.reject(new TypeError('ended')) : net(url, init))) as typeof fetch
			}
		).catch(() => {});
		await Promise.race([pc.engine.syncNow().catch(() => {}), Bun.sleep(1500)]);
		if (state.dead) tried++;
		state.dead = true;
		await Promise.race([pc.engine.stop().catch(() => {}), Bun.sleep(300)]);
		pc.online = false;
		await closed(() => {}, { store, fs, fetch: net });
		await world.settle(3);
		if (has(laptop, paths) !== 4 || has(pc, paths) !== 4) lost.push(`after ${ends} writes: vault ${has(laptop, paths)}, PC ${has(pc, paths)}`);
		await world.stop();
	}
	expect([lost, tried > 20]).toEqual([[], true]);
}, 300_000);

for (const refused of ['the list of what comes again', 'whatever comes first'] as const)
	test(`emptied, a note changed elsewhere, and the store refuses once: ${refused}`, async () => {
		const paths = files(4);
		await vault(paths);
		const { store } = ports();
		const set = store.set.bind(store);
		let times = 0;
		const refuse = (key: string) => (refused === 'whatever comes first' || key === 'device-take-back') && !times++;
		store.set = ((key: string, ...rest: [unknown, boolean?]) => (refuse(key) ? Promise.reject(new Error('the disk is full')) : set(key, ...rest))) as typeof store.set;
		await closed(async () => {
			lose(paths);
			await elsewhere([paths[1]]);
		}).catch(() => closed(() => {}));
		await whole(paths, null);
		expect(times).toBeGreaterThan(0);
	}, 60_000);

// ── A folder ──

for (const n of [5, 12, 30])
	test(`a folder of ${n} is emptied while the vault has plenty of others: asked, and deleted only after a yes`, async () => {
		const shared = inFolder('Shared', n);
		const others = files(60);
		await vault([...shared, ...others]);
		await closed(async () => {
			lose(shared);
			await elsewhere(['Shared/New.md', shared[1]]);
		});
		await asked(shared, n - 1);
		await closed(() => {});
		await asked(shared, n - 1);
		pc.engine.confirmDeletes();
		await world.settle();
		// (What was changed elsewhere came back, and stays.)
		expect([pc.engine.progress.state, has(laptop, shared), has(laptop, others), has(pc, ['Shared/New.md'])]).toEqual(['idle', 1, 60, 1]);
	}, 60_000);

test('small folders in one that is emptied, and a folder with one file left that a program had open: asked', async () => {
	const nested = Array.from({ length: 9 }, (_, i) => `Clients/${i % 3}/${i}.md`);
	const most = inFolder('Pictures', 12);
	const others = files(40);
	await vault([...nested, ...most, ...others]);
	await closed(() => lose(nested));
	await asked(nested);
	await closed(() => {
		for (const path of nested) pc.fs.put(path, `text of ${path}`);
		lose(most.slice(1));
	});
	await asked(most, 11);
	for (const path of most) pc.fs.put(path, `text of ${path}`);
	await world.settle();
	expect([pc.engine.progress.state, has(laptop, [...nested, ...most, ...others])]).toEqual(['idle', 61]);
}, 60_000);

for (const [n, left, theirs] of [[12, 1, 1], [12, 1, 0], [30, 1, 9], [40, 3, 5], [40, 3, 30]] as const)
	test(`a folder of ${n} with ${left} left, ${theirs} of the missing ones changed elsewhere and one new there: asked about all the others`, async () => {
		const shared = inFolder('Shared', n);
		await vault([...shared, ...inFolder('Others', 60)]);
		await closed(async () => {
			lose(shared.slice(left));
			await elsewhere([...shared.slice(left, left + theirs), 'Shared/New.md']);
		});
		await asked(shared, n - left - theirs);
	}, 60_000);

test('one note is left of a vault, and most of the others were changed elsewhere while this device was off: asked about the rest', async () => {
	const paths = files(60);
	await vault(paths);
	await closed(async () => {
		lose(paths.slice(1));
		await elsewhere(paths.slice(1, 46));
	});
	await asked(paths, 14);
}, 60_000);

test('most notes are missing, some of every folder, and many of them were changed elsewhere meanwhile: asked about the rest', async () => {
	const paths = Array.from({ length: 60 }, (_, i) => `F${i % 6}/${i}.md`);
	const missing = paths.slice(0, 40);
	await vault(paths);
	await closed(async () => {
		lose(missing);
		await elsewhere(missing.slice(0, 25));
	});
	await asked(paths, 15);
}, 60_000);

test('a folder is emptied while a long look sends new files, and others write into it: asked about the rest', async () => {
	const shared = inFolder('Shared', 12);
	await vault([...shared, ...files(20)]);
	const { fetch: net } = ports();
	let held: (() => void) | null = null;
	let hold = false;
	await closed(() => {}, {
		transfers: 1,
		fetch: (async (url: string, init?: RequestInit) => {
			if (hold && url.includes('/commit')) {
				hold = false;
				await new Promise<void>((go) => (held = go));
			}
			return net(url, init);
		}) as typeof fetch
	});
	await world.settle(2);
	const mine = inFolder('Mine', 9).filter((path) => path.endsWith('.csv'));
	for (const path of [...mine, 'Mine/other.png', 'Mine/more.png']) pc.fs.put(path, `new ${path}`);
	hold = true;
	const looks = pc.engine.syncNow();
	for (let i = 0; i < 300 && !held; i++) await Bun.sleep(10);
	expect(held).not.toBeNull();
	lose(shared);
	await elsewhere(shared.slice(0, 8));
	await Bun.sleep(200);
	held!();
	await looks;
	await world.settle();
	said = said.slice(-1);
	await asked(shared, 4);
	expect(has(laptop, mine)).toBe(mine.length);
}, 60_000);

test('others move their files into a folder that was emptied while Obsidian is open, and nothing told of it: asked about the rest', async () => {
	const shared = inFolder('Shared', 9);
	const moved = inFolder('Inbox', 4);
	await vault([...shared, ...moved, ...files(20)]);
	await closed(() => {});
	await world.settle(2);
	lose(shared);
	for (const path of moved) {
		await laptop.fs.rename(path, path.replace('Inbox', 'Shared/In'));
		laptop.engine.fileRenamed(path, path.replace('Inbox', 'Shared/In'));
	}
	await laptop.engine.syncNow();
	for (let i = 0; i < 100 && pc.fs.files.has(moved[3]); i++) await Bun.sleep(20);
	await asked(shared);
	expect(has(pc, moved.map((path) => path.replace('Inbox', 'Shared/In')))).toBe(4);
}, 60_000);

test('a folder moved from outside into one that never syncs here: for the others that is a delete, so asked', async () => {
	const work = inFolder('Work', 12);
	await vault([...work, ...files(20)]);
	await closed(
		() => {
			for (const path of work) pc.fs.files.set(`Archive/${path}`, pc.fs.files.get(path)!);
			lose(work);
		},
		{ exclusions: ['Archive'] }
	);
	await asked(work);
}, 60_000);

test('most notes are missing, and the settings are as many as the notes: asked', async () => {
	const paths = files(40);
	await vault(paths, Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`.obsidian/snippets/${i}.css`, `.s${i} {}`])));
	// (No folder has lost all it had.)
	const missing = paths.slice(0, 28);
	await closed(() => lose(missing));
	await asked(missing);
}, 60_000);

for (const n of [6, 12])
	test(`a folder of ${n} is emptied while Obsidian is open, and nothing told of it before others write into it: asked about the rest`, async () => {
		const shared = inFolder('Shared', n);
		await vault([...shared, ...files(20)]);
		await closed(() => {});
		await world.settle(2);
		lose(shared);
		const theirs = shared.slice(0, n / 2 - 1);
		await elsewhere(theirs);
		for (let i = 0; i < 100 && has(pc, theirs) < theirs.length; i++) await Bun.sleep(20);
		await world.settle();
		// (He may have been asked about more, before all of theirs were here.)
		said = said.slice(-1);
		await asked(shared, n - theirs.length);
	}, 60_000);

test('a folder of stand-ins (on demand): emptied, he is asked; moved, he is not, and they are the same files there', async () => {
	const videos = Array.from({ length: 8 }, (_, i) => `Videos/${i}.csv`);
	await vault([...videos, ...files(20)]);
	await pc.engine.setDeviceMode('Videos', 'demand');
	await pc.engine.evictIdle(0);
	expect(pc.engine.placeholders().length).toBe(8);
	const at = (path: string) => path.replace('Videos', 'Films');
	const ids = videos.map((path) => pc.engine.fileIdOf(path));
	await closed(() => {
		for (const path of videos) pc.fs.files.set(at(path), pc.fs.files.get(path)!);
		lose(videos);
	});
	await world.settle();
	expect([said, pc.engine.progress.state, has(laptop, videos), has(laptop, videos.map(at))]).toEqual([[], 'idle', 0, 8]);
	expect(videos.map((path) => laptop.engine.fileIdOf(at(path)))).toEqual(ids);
	await closed(() => lose(videos.map(at)));
	await asked(videos.map(at));
}, 60_000);

// ── What can't be seen ──

/** What the PC syncs whatever can't be seen elsewhere on its disk: an edit made in Obsidian, one made outside it, one from elsewhere, an open note, and a new file. */
async function restSyncs([told, unseen, theirs, open]: string[]): Promise<void> {
	pc.fs.put(told, 'mine');
	pc.engine.fileChanged(told);
	pc.fs.put(unseen, 'mine, by another program');
	pc.fs.put('New here.md', 'new');
	await elsewhere([theirs]);
	await world.settle(2);
	const live = await pc.engine.openNote(open);
	expect([laptop.fs.text(told), laptop.fs.text(unseen), laptop.fs.text('New here.md'), pc.fs.text(theirs), !!live]).toEqual(['mine', 'mine, by another program', 'new', 'theirs', true]);
	live!.close();
	await pc.engine.idle();
}

for (const stat of ['fails', 'says that nothing is there'] as const)
	test(`a folder of known files that can't be looked at (asked for one of them, the disk ${stat}): none of them is taken for deleted, he's told which folder, and all else syncs`, async () => {
		const drive = inFolder('Drive', 9);
		const others = inFolder('Others', 20).filter((path) => path.endsWith('.md'));
		await vault([...drive, ...others]);
		let end = () => {};
		await closed(async () => {
			end = hide('Drive', stat);
			await elsewhere([others[8]]);
		});
		const inSync = () => pc.engine.progress.synced;
		await restSyncs(others);
		for (let i = 0; i < 2; i++) {
			// (Obsidian tells that they are gone as the drive goes.)
			for (const path of drive) pc.engine.fileDeleted(path);
			await pc.engine.idle();
			await world.settle();
			const { state, incomplete, unseen } = pc.engine.progress;
			expect(inSync()).toBe(laptop.engine.progress.synced - 9);
			expect([i, has(laptop, drive), state, unseen, incomplete.failed, incomplete.lookFailed, said]).toEqual([i, 9, 'incomplete', [{ path: 'Drive', why: 'EACCES: Drive', files: 9 }], 0, undefined, []]);
		}
		end();
		pc.fs.put(drive[0], 'mine');
		lose([drive[1]]);
		await world.settle();
		expect([laptop.fs.text(drive[0]), has(laptop, drive), pc.engine.progress.state, pc.engine.progress.unseen, said]).toEqual(['mine', 8, 'idle', undefined, []]);
		expect(inSync()).toBe(laptop.engine.progress.synced);
	}, 60_000);

test("a part of the disk that never had a synced file and can't be looked at: it's named, and sync is up to date and as ever", async () => {
	const old = inFolder('Old', 6);
	const others = inFolder('Others', 20).filter((path) => path.endsWith('.md'));
	await vault([...old, ...others]);
	await closed(() => {
		hide('Private');
		lose(old);
	});
	await restSyncs(others);
	await asked(old);
	for (const path of old) pc.fs.put(path, `text of ${path}`);
	await world.settle();
	expect([pc.engine.progress.state, pc.engine.progress.unseen]).toEqual(['idle', [{ path: 'Private', why: 'EACCES: Private', files: 0 }]]);
	// The vault emptied, it comes down again as ever.
	const all = [...old, ...others, 'New here.md'];
	await closed(() => {
		hide('Private');
		lose(all);
	});
	await whole(all);
}, 60_000);

test("a folder out of sight beside one that is emptied, and beside a vault that is: asked, as they may be there now", async () => {
	const drive = inFolder('Drive', 6);
	const work = inFolder('Work', 7);
	const few = files(3);
	await vault([...drive, ...work, ...few]);
	await closed(() => {
		hide('Drive');
		lose(work);
	});
	await asked([...drive, ...work], 7);
	await closed(() => lose(few));
	await asked([...drive, ...work, ...few], 10);
}, 60_000);

for (const how of ['notes', 'folders'] as const)
	test(`names are handed on elsewhere among the ${how} of a folder that can't be looked at: whatever else changes still comes, and theirs once it can be`, async () => {
		// Each takes the name the one before it had.
		const moves: [string, string][] =
			how === 'notes'
				? [['Stick/1.md', 'Stick/2.md'], ['Stick/0.md', 'Stick/1.md']]
				: [['Now', 'Before'], ['Next', 'Now']].flatMap(([from, to]) => [0, 1].map((i): [string, string] => [`Stick/${from}/${i}.md`, `Stick/${to}/${i}.md`]));
		const stick = [...moves.map(([from]) => from), 'Stick/stays.md'];
		const others = inFolder('Others', 12);
		await vault([...stick, ...others]);
		let end = () => {};
		await closed(async () => {
			end = hide('Stick');
			for (const [from, to] of moves) {
				await laptop.fs.rename(from, to);
				laptop.engine.fileRenamed(from, to);
				await laptop.engine.idle();
			}
			await elsewhere([others[0], 'New there.md']);
		});
		await world.settle();
		// By another program: only a look at everything finds it.
		pc.fs.put('Made outside.md', 'mine');
		await world.settle();
		expect([pc.fs.text(others[0]), pc.fs.text('New there.md'), laptop.fs.text('Made outside.md'), said]).toEqual(['theirs', 'theirs', 'mine', []]);
		end();
		await world.settle(2);
		const onStick = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((path) => path.startsWith('Stick/')).sort().map((path) => [path, d.fs.text(path)]));
		expect(onStick(laptop)).toEqual(Object.fromEntries([...moves.map(([from, to]) => [to, `text of ${from}`]), ['Stick/stays.md', 'text of Stick/stays.md']]));
		expect([onStick(pc), pc.engine.progress.state, said]).toEqual([onStick(laptop), 'idle', []]);
	}, 60_000);

/** A note whose stand-in shows a property of it. */
const note = (rating: number) => `---\nrating: ${rating}\n---\nA long text.\n`;

test("stand-ins (on demand) in a folder that can't be looked at, and one is changed elsewhere: what's made outside Obsidian still goes up, and the stand-in follows once it can be", async () => {
	const stick = Array.from({ length: 3 }, (_, i) => `Stick/${i}.md`);
	const others = inFolder('Others', 12);
	await vault([...stick, ...others]);
	await elsewhere(stick, note(5));
	await world.settle();
	await pc.engine.setDeviceMode('Stick', 'demand');
	await pc.engine.evictIdle(0);
	expect(pc.engine.placeholders().length).toBe(3);
	const standIn = pc.fs.text(stick[0]);
	let end = () => {};
	await closed(async () => {
		end = hide('Stick');
		await elsewhere([stick[0]], note(1));
	});
	await world.settle();
	for (const path of ['Made outside.md', 'Made too.md', others[0]]) pc.fs.put(path, 'mine');
	// One that may be a stand-in moved from there: it waits.
	pc.fs.files.set('Moved.md', pc.fs.files.get(stick[1])!);
	await world.settle();
	const theirs = ['Made outside.md', 'Made too.md', others[0], 'Moved.md'].map((path) => laptop.fs.text(path));
	expect([theirs, said]).toEqual([['mine', 'mine', 'mine', undefined], []]);
	end();
	lose([stick[1]]);
	await world.settle(2);
	expect([standIn, pc.fs.text(stick[0])]).toEqual(['---\nrating: 5\n---\n', '---\nrating: 1\n---\n']);
	expect([laptop.fs.text('Moved.md'), has(laptop, stick), pc.engine.placeholders().length, pc.engine.progress.state, said]).toEqual([note(5), 2, 2, 'idle', []]);
}, 60_000);

test('a stand-in that another program has open is changed elsewhere: all else goes on, and it follows once it can be read', async () => {
	const others = inFolder('Others', 6);
	await vault(['Later/a.md', ...others]);
	await elsewhere(['Later/a.md'], note(5));
	await world.settle();
	await pc.engine.setDeviceMode('Later', 'demand');
	await pc.engine.evictIdle(0);
	const { readText } = pc.fs;
	pc.fs.readText = (path) => (path === 'Later/a.md' ? Promise.reject(new Error('EBUSY')) : readText.call(pc.fs, path));
	await elsewhere(['Later/a.md'], note(1));
	await world.settle();
	pc.fs.put('Made outside.md', 'mine');
	await world.settle();
	expect([laptop.fs.text('Made outside.md'), pc.fs.text('Later/a.md')]).toEqual(['mine', '---\nrating: 5\n---\n']);
	pc.fs.readText = readText;
	await world.settle(2);
	expect([pc.fs.text('Later/a.md'), pc.engine.placeholders().length, pc.engine.progress.state]).toEqual(['---\nrating: 1\n---\n', 1, 'idle']);
}, 60_000);

test("a file was to leave this device when an older Oxidian ended, and its folder can't be looked at now: sync starts, and the file goes at a start when it can be", async () => {
	const others = inFolder('Others', 6);
	await vault(others, { 'Stick/Left.md': 'from the vault' });
	const file = pc.fs.files.get('Stick/Left.md')!;
	const { fileId } = (await ports().store.get('tree:Stick/Left.md')) as { fileId: string };
	await pc.engine.setDeviceMode('Stick', 'skip');
	let end = () => {};
	await closed(async () => {
		// As that one left it: off the list of files, and still there.
		pc.fs.files.set('Stick/Left.md', file);
		await ports().store.set('device-to-remove', [fileId]);
		await ports().store.set('device-removing', ['Stick/Left.md']);
		end = hide('Stick');
		await elsewhere([others[0]]);
	});
	await world.settle();
	expect([pc.fs.text(others[0]), pc.fs.text('Stick/Left.md')]).toEqual(['theirs', 'from the vault']);
	await closed(() => end());
	await world.settle();
	expect([pc.fs.text('Stick/Left.md'), await ports().store.get('device-removing')]).toEqual([undefined, undefined]);
	expect(laptop.fs.text('Stick/Left.md')).toBe('from the vault');
}, 60_000);

test('files that are asked about, whose folder then goes out of sight: still asked, and a yes deletes none of them there', async () => {
	const drive = inFolder('Drive', 9);
	await vault([...drive, ...files(20)]);
	await closed(() => lose(drive));
	await asked(drive);
	const end = hide('Drive', 'says that nothing is there');
	await asked(drive);
	pc.engine.confirmDeletes();
	await world.settle();
	expect(has(laptop, drive)).toBe(9);
	end();
	await asked(drive);
}, 60_000);

test("the vault's own folder can't be listed: with none of its files seen nothing is written or deleted, and all goes on once it can be", async () => {
	const paths = files(30);
	await vault(paths);
	const { list, stat } = pc.fs;
	const refuse = () => Promise.reject(new Error('EIO: the disk'));
	const written: string[] = [];
	const write = pc.fs.writeText;
	await closed(async () => {
		// (What tells which folder this is was read just before: without that, sync doesn't start.)
		const ask = (path: string) => (path.startsWith('.oxidian/') ? stat.call(pc.fs, path) : refuse());
		Object.assign(pc.fs, { list: refuse, stat: ask, writeText: (path: string, text: string) => (written.push(path), write.call(pc.fs, path, text)) });
		await elsewhere([paths[1], 'New.md']);
	});
	for (let i = 0; i < 2; i++) {
		await world.settle();
		for (const path of paths) pc.engine.fileDeleted(path);
		await pc.engine.idle();
		expect([i, has(laptop, paths), written, pc.engine.progress.state, pc.engine.progress.incomplete.lookFailed, said]).toEqual([i, 30, [], 'incomplete', 'EIO: the disk', []]);
	}
	Object.assign(pc.fs, { list, stat, writeText: write });
	await whole([...paths, 'New.md'], null);
	expect([pc.fs.text(paths[1]), pc.engine.progress.incomplete.lookFailed]).toEqual(['theirs', undefined]);
}, 60_000);

test("the vault's own folder can't be listed, but its files are seen: those missing are asked about later, and nothing waits for that", async () => {
	const old = inFolder('Old', 6);
	const others = inFolder('Others', 20).filter((path) => path.endsWith('.md'));
	await vault([...old, ...others]);
	const { list } = pc.fs;
	await closed(async () => {
		pc.fs.list = () => Promise.reject(new Error('EACCES: the vault'));
		lose(old);
		await elsewhere([old[1]]);
	});
	pc.fs.put(others[0], 'mine');
	pc.engine.fileChanged(others[0]);
	await world.settle(2);
	expect([laptop.fs.text(others[0]), pc.fs.text(old[1]), has(laptop, old), pc.engine.progress.incomplete.lookFailed]).toEqual(['mine', 'theirs', 6, 'EACCES: the vault']);
	pc.fs.list = list;
	await asked(old, 5);
}, 60_000);

// ── On purpose ──

test('a few notes deleted on purpose while Obsidian is closed, in a small vault: they go, and nothing is asked', async () => {
	const paths = files(5);
	await vault(paths);
	await closed(() => lose(paths.slice(0, 2)));
	await world.settle();
	expect([has(laptop, paths), has(pc, paths), said, pc.engine.progress.state]).toEqual([3, 3, [], 'idle']);
	// A folder of a few goes like any few.
	const small = inFolder('Trip', 4);
	for (const path of small) pc.fs.put(path, 'x');
	await world.settle();
	await closed(() => lose(small));
	await world.settle();
	expect([has(laptop, small), said, pc.engine.progress.state]).toEqual([0, [], 'idle']);
}, 60_000);

test("a folder deleted into the vault's own trash without a network: it wasn't moved, so he's asked", async () => {
	const trips = inFolder('Trips', 6);
	await vault([...trips, ...files(20)]);
	await closed(() => {
		for (const path of trips) pc.fs.files.set(`.trash/${path}`, pc.fs.files.get(path)!);
		lose(trips);
	});
	await asked(trips);
}, 60_000);

for (const n of [1, 3])
	test(`every note of a vault of ${n} deleted on purpose in Obsidian, one after the other: gone, and none comes back`, async () => {
		const paths = files(n);
		await vault(paths);
		await closed(() => {});
		await world.settle(2);
		const open = await pc.engine.openNote(paths[0]);
		for (const path of paths) {
			await pc.fs.remove(path, true);
			pc.engine.fileDeleted(path);
			if (path === paths[0]) open!.close();
			await pc.engine.idle();
		}
		await world.settle();
		await closed(() => {});
		await world.settle();
		expect([has(laptop, paths), has(pc, paths), said, pc.engine.progress.state]).toEqual([0, 0, [], 'idle']);
	}, 60_000);

test('a folder deleted in Obsidian while sync is looking at everything: it goes, and nothing is asked', async () => {
	const trips = inFolder('Trips', 8);
	await vault([...trips, ...files(20)]);
	const { fetch: net } = ports();
	let held: (() => void) | null = null;
	let hold = false;
	await closed(() => {}, {
		fetch: (async (url: string, init?: RequestInit) => {
			if (hold && url.includes('/changes')) {
				hold = false;
				await new Promise<void>((go) => (held = go));
			}
			return net(url, init);
		}) as typeof fetch
	});
	await world.settle(2);
	hold = true;
	const looks = pc.engine.syncNow();
	for (let i = 0; i < 200 && !held; i++) await Bun.sleep(10);
	for (const path of trips) await pc.fs.remove(path, true);
	for (const path of trips) pc.engine.fileDeleted(path);
	held!();
	await looks;
	await world.settle();
	expect([has(laptop, trips), has(pc, trips), said, pc.engine.progress.state]).toEqual([0, 0, [], 'idle']);
}, 60_000);

test('a folder renamed in Obsidian without a network, and Obsidian closed before that was sent: no question', async () => {
	const trips = inFolder('Trips', 12);
	await vault([...trips, ...files(3)]);
	const back = await cutOff();
	const renamed = await renameFolder('Trips', 'Journeys', trips);
	await pc.engine.idle();
	await closed(back);
	await world.settle();
	expect([has(laptop, trips), has(laptop, renamed), has(pc, trips), said, pc.engine.progress.state]).toEqual([0, 12, 0, [], 'idle']);
}, 60_000);

test('a large folder renamed in Obsidian while sync is looking at everything: no question, and it has its new name everywhere', async () => {
	const trips = inFolder('Trips', 30);
	await vault([...trips, ...files(6)]);
	const { list } = pc.fs;
	let renamed: string[] = [];
	await closed(() => {});
	await world.settle(2);
	// (Obsidian tells of it as sync has begun, and is about to list the disk.)
	pc.fs.list = async () => {
		pc.fs.list = list;
		renamed = await renameFolder('Trips', 'Journeys', trips);
		return list.call(pc.fs);
	};
	await pc.engine.syncNow();
	await world.settle();
	expect([has(laptop, trips), has(laptop, renamed), has(pc, renamed), said, pc.engine.progress.state]).toEqual([0, 30, 30, [], 'idle']);
}, 60_000);

// ── Moves the server hasn't heard of ──

for (const what of ['the vault', 'only that folder'] as const)
	test(`a folder renamed without a network, then ${what} is emptied, and Obsidian opened again with no network yet: under the new names ${what === 'the vault' ? 'all comes again' : 'he is asked about them'}`, async () => {
		const trips = inFolder('Trips', 12);
		const others = files(14);
		await vault([...trips, ...others]);
		const ids = trips.map((path) => pc.engine.fileIdOf(path));
		const back = await cutOff();
		const renamed = await renameFolder('Trips', 'Journeys', trips);
		await pc.engine.idle();
		await closed(() => lose(what === 'the vault' ? [...renamed, ...others] : renamed));
		await world.settle(2);
		await closed(back);
		if (what === 'the vault') await whole([...renamed, ...others], null);
		else await asked(renamed);
		expect([has(laptop, trips), has(pc, trips), renamed.map((path) => laptop.engine.fileIdOf(path))]).toEqual([0, 0, ids]);
	}, 60_000);

test('while he is asked about one folder, another is renamed without a network and emptied too, and he brings them back: both come, that one under its new name', async () => {
	const trips = inFolder('Trips', 12);
	const work = inFolder('Work', 9);
	const others = files(14);
	await vault([...trips, ...work, ...others]);
	const ids = trips.map((path) => pc.engine.fileIdOf(path));
	await closed(() => lose(work));
	await asked(work);
	const back = await cutOff();
	expect(pc.engine.progress.state).toBe('paused');
	const renamed = await renameFolder('Trips', 'Journeys', trips);
	await pc.engine.idle();
	lose(renamed);
	expect(await pc.engine.bringBack()).toEqual({ notKept: 0 });
	await pc.engine.idle();
	expect([pc.engine.progress.state === 'paused', has(laptop, trips), has(laptop, work)]).toEqual([false, 12, 9]);
	back();
	await world.settle(3);
	for (const d of [pc, laptop]) expect([d.engine.progress.state, has(d, renamed), has(d, trips), has(d, work), has(d, others), renamed.map((path) => d.engine.fileIdOf(path))]).toEqual(['idle', 12, 0, 9, 14, ids]);
}, 60_000);

test('a folder renamed without a network, the vault emptied, and one of its notes made anew: both stay, the old one under the new name too', async () => {
	const trips = inFolder('Trips', 4);
	const others = files(9);
	await vault([...trips, ...others]);
	const back = await cutOff();
	const renamed = await renameFolder('Trips', 'Journeys', trips);
	await pc.engine.idle();
	await closed(() => {
		lose([...renamed, ...others]);
		pc.fs.put(renamed[0], '# Today');
	});
	await world.settle(2);
	await closed(back);
	await whole([...renamed, ...others], null);
	await bothKept(renamed[0], `text of ${trips[0]}`);
	for (const d of [laptop, pc]) expect([d.name, has(d, trips), [...d.fs.files.keys()].filter((path) => path.startsWith('Trips/'))]).toEqual([d.name, 0, []]);
}, 60_000);

for (const left of ['that one', 'nothing'] as const)
	test(`"Untitled" is renamed without a network and a new one made, and of what was there ${left} is left: the new one stands for none of them`, async () => {
		const others = files(14);
		await vault([...others, 'Untitled.md']);
		const was = pc.engine.fileIdOf('Untitled.md');
		const back = await cutOff();
		await pc.fs.rename('Untitled.md', 'Trip.md');
		pc.engine.fileRenamed('Untitled.md', 'Trip.md');
		await pc.engine.idle();
		pc.fs.put('Untitled.md', 'new');
		pc.engine.fileCreated('Untitled.md', 3);
		await pc.engine.idle();
		await closed(() => {
			lose(left === 'nothing' ? [...others, 'Trip.md'] : others);
			back();
		});
		if (left === 'nothing') await whole([...others, 'Trip.md'], 15);
		else await asked(others);
		const notes = (d: TestDevice) => [d.fs.text('Trip.md'), d.fs.text('Untitled.md'), d.engine.fileIdOf('Trip.md'), [...d.fs.files.keys()].filter((path) => !settings[path] && !path.startsWith('.oxidian/')).length];
		expect([notes(laptop), notes(pc)[0], notes(pc)[1]]).toEqual([['text of Untitled.md', 'new', was, 16], 'text of Untitled.md', 'new']);
	}, 60_000);

test('a folder that became a Git repository, and lost its files to another branch: left alone', async () => {
	const code = inFolder('Code', 9);
	await vault([...code, ...files(20)]);
	await closed(() => {
		lose(code);
		pc.fs.put('Code/.git/HEAD', 'ref: refs/heads/other');
	});
	await world.settle();
	expect([has(laptop, code), said, pc.engine.progress.state]).toEqual([9, [], 'idle']);
}, 60_000);

test('looking costs little: a file of each folder, and no second listing of the disk', async () => {
	const paths = Array.from({ length: 600 }, (_, i) => `F${i % 20}/${i}.md`);
	await vault(paths);
	// (A file written less than two seconds ago is looked at anew whatever its time says.)
	await Bun.sleep(2100);
	await world.settle(2);
	const { list, stat } = pc.fs;
	const calls = { list: 0, stat: 0 };
	pc.fs.list = () => (calls.list++, list.call(pc.fs));
	pc.fs.stat = (path) => (calls.stat++, stat.call(pc.fs, path));
	await pc.engine.syncNow();
	Object.assign(pc.fs, { list, stat });
	expect([calls.list, calls.stat < 100]).toEqual([1, true]);
}, 60_000);

test('moved while Obsidian is closed, a folder or all there is: no question, and nothing comes back where it was', async () => {
	const trips = inFolder('Trips', 12);
	await vault([...trips, ...files(3)]);
	/** @param kept - by a program that keeps their times */
	const move = (paths: string[], to: string, kept = true) => {
		const moved = paths.map((path) => `${to}/${path}`);
		paths.forEach((path, i) => {
			if (kept) pc.fs.files.set(moved[i], pc.fs.files.get(path)!);
			else pc.fs.put(moved[i], pc.fs.text(path)!);
			pc.fs.files.delete(path);
		});
		return moved;
	};
	let archived: string[] = [];
	await closed(() => (archived = move(trips, 'Archive')));
	await world.settle();
	expect([has(laptop, trips), has(laptop, archived), said, pc.engine.progress.state]).toEqual([0, 12, [], 'idle']);
	let all = [...archived, ...files(3)];
	for (const kept of [true, false]) {
		let again: string[] = [];
		await closed(() => (again = move(all, kept ? 'Old' : 'Older', kept)));
		await world.settle();
		for (const d of [laptop, pc]) expect([kept, has(d, all), has(d, again)]).toEqual([kept, 0, 15]);
		expect([kept, said, pc.engine.progress.state]).toEqual([kept, [], 'idle']);
		all = again;
	}
}, 60_000);
