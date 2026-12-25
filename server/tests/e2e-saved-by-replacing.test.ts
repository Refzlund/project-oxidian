import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { realClock, SyncEngine, type DeletedBy, type MemoryFs, type Ports } from '@oxidian/sync-client';
import { joinAgent, makeAgent } from './agent-harness';
import { offline, online, sentText, World, type TestDevice } from './harness';
import { named, onServer, TellingPc, textOf, withTexts } from './telling-obsidian';

/**
 * Another program saves by replacing the file: for a moment there is none at its name. Whatever finds it missing just then, that is no
 * delete: it's the file it was for everybody, with its id, its earlier versions and its own setting.
 */
setDefaultTimeout(60_000);
let world: World;
let laptop: TestDevice;
let pc: TestDevice;
let basia: TestDevice;
afterEach(() => world.stop());

const KINDS: Record<string, string> = {
	'note.md': 'a note\nof two lines\n',
	'table.csv': 'a,b\n1,2\n',
	'sheet.md': '---\noxidian-sheet: true\n---\n```oxidian-sheet\n{"version":1}\n{"cell":"A1","v":40}\n```\n',
	'drawing.md': '---\noxidian-drawing: true\n---\n```oxidian-drawing\n{"version":1}\n{"id":"e1","x":40}\n```\n',
	'board.canvas': '{"nodes":[{"id":"a","type":"text","text":"one","x":0,"y":0,"width":9,"height":9}],"edges":[]}',
	'picture.png': 'a picture'
};
/** Another program's deletes are waited for so long (`ANOTHER_QUIET_MS`): shorter here. */
const QUIET = 10_000;
const HERE = 1_500;

/**
 * A vault with these files, each with a setting of its own by which Basia doesn't see it, and 200 others.
 * @param by - what the PC's Obsidian can tell of who deleted a file
 */
async function start(files: Record<string, string>, by: DeletedBy | null = 'another'): Promise<void> {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	for (let i = 0; i < 200; i++) laptop.fs.put(`Other/${i}.txt`, `${i}`);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await laptop.engine.syncNow();
	for (const { path, fileId } of (await laptop.engine.api.snapshot()).files) if (path in files) await laptop.engine.api.setPathSetting('file', fileId, 'hidden');
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	pc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'PC');
	await online(basia);
	reopened(by);
	await online(pc);
	await world.settle();
	expect([...pc.fs.files.keys()].filter((path) => path in files).sort()).toEqual(Object.keys(files).sort());
}

/** Obsidian anew on the PC, over the same store and disk. */
function reopened(by: DeletedBy | null): void {
	const { ports } = pc.engine as unknown as { ports: Ports };
	const clock = { now: realClock.now, after: (ms: number, fn: () => void) => realClock.after(ms === QUIET ? HERE : ms, fn) };
	pc.engine = new SyncEngine({ ...ports, clock, deletedBy: () => by });
}

/** What the server has of these files: its id, whether it's deleted, and its setting. */
async function known(paths: string[]): Promise<string[]> {
	const { files } = await laptop.engine.api.snapshot();
	const marked = new Set((await laptop.engine.api.pathSettings()).filter((s) => s.kind === 'file' && s.level === 'hidden').map((s) => s.target));
	return files.filter((f) => paths.includes(f.path)).map((f) => `${f.path} ${f.fileId}${f.deleted ? ' DELETED' : ''} ${marked.has(f.fileId) ? 'own setting' : 'NO SETTING'}`).sort();
}
/** Whatever the server sent Basia, and what is in her vault. */
const basiaHas = (word: string) => sentText(world, basia).includes(word) || [...basia.fs.files.keys()].some((path) => basia.fs.text(path)!.includes(word));

/** The text that the program puts there. */
const anew = (path: string, text: string) => (path.endsWith('.canvas') ? text.replace('one', 'plum') : text.endsWith('```\n') ? text.replace('40', '"plum"') : `${text}plum\n`);

/** What finds it missing. `back`: puts it there again. */
const WAYS = {
	'the regular look': async (paths: string[], back: () => Promise<void>) => {
		for (const path of paths) pc.fs.files.delete(path);
		await Promise.all([pc.engine.syncNow(), back()]);
	},
	'the look as Obsidian starts': async (paths: string[], back: () => Promise<void>, by: DeletedBy | null) => {
		await offline(pc);
		reopened(by);
		for (const path of paths) pc.fs.files.delete(path);
		await Promise.all([online(pc), back()]);
	},
	'Obsidian telling that it was deleted, and made': async (paths: string[], back: () => Promise<void>) => {
		for (const path of paths) pc.fs.files.delete(path);
		for (const path of paths) pc.engine.fileDeleted(path);
		await back();
		for (const path of paths) pc.engine.fileCreated(path, pc.fs.files.get(path)!.bytes.length);
	},
	'Obsidian telling that it changed': async (paths: string[], back: () => Promise<void>) => {
		for (const path of paths) pc.fs.files.delete(path);
		for (const path of paths) pc.engine.fileChanged(path);
		await back();
	}
};

for (const [way, finds] of Object.entries(WAYS))
	for (const [by, times] of [['another', [5, 60, 280, 700]], [null, [5, 60, 200]]] as const)
		for (const ms of times)
			test(`${way}: away for ${ms} ms${by ? '' : ', where nobody can tell who deleted it'}`, async () => {
				await start(KINDS, by);
				const paths = Object.keys(KINDS);
				const was = await known(paths);
				expect(was.filter((line) => line.endsWith('own setting'))).toHaveLength(paths.length);
				await finds(
					paths,
					async () => {
						await Bun.sleep(ms);
						for (const path of paths) pc.fs.put(path, anew(path, KINDS[path]));
					},
					by
				);
				await Bun.sleep(HERE + 400);
				await world.settle();
				expect(await known(paths)).toEqual(was);
				for (const path of paths) expect(laptop.fs.text(path)).toBe(anew(path, KINDS[path]));
				expect(laptop.fs.trash).toEqual([]);
				expect(basiaHas('plum')).toBe(false);
				expect([pc.engine.progress.state, pc.engine.progress.missing ?? null]).toEqual(['idle', null]);
			});

/** Has the disk say of each file that it isn't there, at just these times that it's asked for it (the first is 0). */
function missingAt(fs: MemoryFs, times: ReadonlyMap<string, readonly number[]>): Map<string, number> {
	const asked = new Map<string, number>();
	const isAway = (path: string) => {
		if (!times.has(path)) return false;
		const n = asked.get(path) ?? 0;
		asked.set(path, n + 1);
		return times.get(path)!.includes(n);
	};
	const [stat, list] = [fs.stat.bind(fs), fs.list.bind(fs)];
	fs.stat = async (path) => (isAway(path) ? null : stat(path));
	fs.list = async () => (await list()).filter((entry) => !isAway(entry.path));
	return asked;
}

for (const ext of ['md', 'csv'])
	for (const [way, looks] of [['two looks', 2], ['one look, and Obsidian telling of a change', 1]] as const)
		test(`(${ext}) replaced again and again, so that any two of the times it's asked for find it missing: ${way}`, async () => {
			const times = new Map<string, number[]>();
			for (let a = 0; a < 9; a++) for (let b = a; b < 9; b++) times.set(`Saved/${a}-${b}.${ext}`, a === b ? [a] : [a, b]);
			const paths = [...times.keys()];
			await start(Object.fromEntries(paths.map((path) => [path, `the text of ${path}\n`])), null);
			const was = await known(paths);
			const asked = missingAt(pc.fs, times);
			for (let i = 0; i < looks; i++) {
				await pc.engine.syncNow();
				await Bun.sleep(500);
			}
			if (looks === 1) for (const path of paths) pc.engine.fileChanged(path);
			const least = () => Math.min(...paths.map((path) => asked.get(path)!));
			// (How often each is asked for in one round depends on how the looks fall.)
			for (let i = 0; i < 6 || (least() < 9 && i < 30); i++) {
				await Bun.sleep(400);
				await pc.engine.syncNow();
			}
			expect(least()).toBeGreaterThanOrEqual(9);
			await world.settle();
			expect(await known(paths)).toEqual(was);
			expect(laptop.fs.trash).toEqual([]);
		});

test('one that is really deleted goes, in Obsidian or by another program', async () => {
	await start(KINDS);
	pc.fs.files.delete('note.md');
	pc.engine.fileDeleted('note.md');
	pc.fs.files.delete('table.csv');
	await pc.engine.syncNow();
	await Bun.sleep(HERE + 400);
	await world.settle();
	expect(['note.md', 'table.csv', 'sheet.md'].map((path) => laptop.fs.files.has(path))).toEqual([false, false, true]);
});

describe('it is there again in the very last moment, after every look that led to its delete', () => {
	let r: TellingPc;
	const files = ['Work/note.md', 'Work/table.csv', 'Work/picture.png'];
	async function vault(isInCloud = false): Promise<void> {
		r = new TellingPc();
		await r.start();
		({ world } = r);
		if (isInCloud) await r.pc.engine.setDeviceMode('Work', 'demand');
		await r.fill(withTexts([...files, ...named('Kept', 40)]));
	}
	const saved = (path: string) => `${textOf(path)}saved\n`;

	/** Runs `back` in the last moment before a device sends a delete: after every look that led to it. */
	function inTheLastMoment(back: () => void, d = r.pc): { times: number } {
		const { mayBe } = (d.engine as unknown as { ctx: { mayBe: { more(...args: unknown[]): Promise<void> } } }).ctx;
		const more = mayBe.more.bind(mayBe);
		const was = { times: 0 };
		mayBe.more = async (...args) => {
			await more(...args);
			was.times++;
			back();
		};
		return was;
	}

	for (const who of ['here', 'another'] as const)
		test(`it is back in the very last moment before its delete goes (${who === 'here' ? 'deleted in Obsidian' : 'by the other program'}): the same file, with that text`, async () => {
			await vault();
			const ids = await onServer(r.laptop);
			const looked = inTheLastMoment(() => files.forEach((path) => r.pc.fs.put(path, saved(path))));
			r.gone(files, who);
			await r.waited();
			expect(looked.times).toBeGreaterThan(0);
			expect(await onServer(r.laptop)).toEqual(ids);
			for (const path of files) expect(r.laptop.fs.text(path)).toBe(saved(path));
			expect(r.laptop.fs.trash).toEqual([]);
		});

	test('it was deleted without a connection, and is known as that', async () => {
		await vault();
		const ids = await onServer(r.laptop);
		r.cut = true;
		r.gone(files, 'here');
		await Bun.sleep(3_500);
		expect(files.map((path) => !!(r.pc.engine as unknown as { tree: { leftFile(fileId: string): unknown } }).tree.leftFile(ids[path]))).toEqual([true, true, true]);
		const looked = inTheLastMoment(() => files.forEach((path) => r.pc.fs.put(path, saved(path))));
		r.cut = false;
		await r.pc.engine.syncNow();
		await r.waited();
		expect(looked.times).toBeGreaterThan(0);
		expect(await onServer(r.laptop)).toEqual(ids);
		for (const path of files) expect(r.laptop.fs.text(path)).toBe(saved(path));
	});

	test('it is one that is kept in the cloud', async () => {
		await vault(true);
		await r.world.settle();
		const stands = r.pc.engine.placeholders();
		expect(stands.length).toBeGreaterThan(1);
		const ids = await onServer(r.laptop);
		const had = new Map(stands.map((path) => [path, r.pc.fs.files.get(path)!]));
		const looked = inTheLastMoment(() => had.forEach((file, path) => r.pc.fs.files.set(path, file)));
		r.gone(stands, 'here');
		await r.waited();
		expect(looked.times).toBeGreaterThan(0);
		expect(await onServer(r.laptop)).toEqual(ids);
	});

	for (const what of ['is back', 'can’t be looked at'] as const)
		test(`on an agent's machine it ${what} in that moment`, async () => {
			await vault();
			const agent = await joinAgent(world, await makeAgent(r.laptop, 'Worker', [{ path: '', level: 'edit' }]), ['']);
			await world.settle();
			const ids = await onServer(r.laptop);
			const { fs } = agent;
			expect(files.map((path) => fs.files.has(path))).toEqual([true, true, true]);
			const stat = fs.stat.bind(fs);
			const looked = inTheLastMoment(() => {
				if (what === 'is back') files.forEach((path) => fs.put(path, saved(path)));
				else
					fs.stat = async (path) => {
						if (files.includes(path)) throw new Error('The folder is closed to this program.');
						return stat(path);
					};
			}, agent);
			for (const path of files) fs.files.delete(path);
			for (const path of files) agent.engine.fileDeleted(path);
			await agent.engine.syncNow();
			await world.settle();
			expect(looked.times).toBeGreaterThan(0);
			expect(await onServer(r.laptop)).toEqual(ids);
			if (what === 'is back') for (const path of files) expect(r.laptop.fs.text(path)).toBe(saved(path));
		});

	test('once it can’t be looked at, it isn’t known to be gone', async () => {
		await vault();
		const ids = await onServer(r.laptop);
		const { fs } = r.pc;
		const stat = fs.stat.bind(fs);
		let isShut = false;
		inTheLastMoment(() => (isShut = true));
		fs.stat = async (path) => {
			if (isShut && files.includes(path)) throw new Error('The folder is closed to this program.');
			return stat(path);
		};
		r.gone(files, 'here');
		await r.waited();
		expect(await onServer(r.laptop)).toEqual(ids);
	});

	test('found there again by its look, it is counted anew the next time: one that is replaced then is no delete', async () => {
		await vault();
		const ids = await onServer(r.laptop);
		const looked = inTheLastMoment(() => files.forEach((path) => r.pc.fs.put(path, saved(path))));
		r.gone(files, 'here');
		// (Right after that look, before any other.)
		while (looked.times < files.length) await Bun.sleep(5);
		await r.pc.engine.idle();
		expect((r.pc.engine as unknown as { judged: Map<string, unknown> }).judged.size).toBe(0);
		// (A look finds them missing for a moment, and nothing tells of it.)
		for (const path of files) r.pc.fs.files.delete(path);
		await Promise.all([r.pc.engine.syncNow(), Bun.sleep(700).then(() => files.forEach((path) => r.pc.fs.put(path, `${saved(path)}twice\n`)))]);
		await r.waited();
		expect(await onServer(r.laptop)).toEqual(ids);
		for (const path of files) expect(r.laptop.fs.text(path)).toBe(`${saved(path)}twice\n`);
	});
});

describe('the program keeps the one before under another name, each time the same, and then writes the new one', () => {
	const kept = (path: string) => `${path}.bak`;

	for (const [told, looks] of [['made anew', false], ['made anew', true], ['changed', true], [null, true]] as const)
		test(`which ${told ? `everybody has from the time before, and Obsidian tells that it was ${told}` : 'is new'}${looks ? ', and sync looks at the whole vault just then' : ''}: it is the file it was, with its own setting`, async () => {
			const r = new TellingPc();
			await r.start();
			({ world } = r);
			r.quiet = 3_000;
			await r.opened();
			const gaps = [0, 50, 400, 1_000];
			const files = gaps.flatMap((gap) => [`Work/${gap}/note.md`, `Work/${gap}/table.csv`]);
			await r.fill({ ...withTexts([...files, ...named('Kept', 20)]), ...(told ? Object.fromEntries(files.map((path) => [kept(path), `the one before of ${path}\n`])) : {}) });
			const ids = await onServer(r.laptop);
			const { api } = r.laptop.engine;
			for (const path of files) await api.setPathSetting('file', ids[path], 'hidden');
			await world.settle();
			const hashes = async () => new Map((await api.snapshot()).files.map((f) => [f.path, f.hash]));
			const before = await hashes();

			const { fs, engine } = r.pc;
			for (const gap of gaps) {
				const mine = files.filter((path) => path.startsWith(`Work/${gap}/`));
				for (const path of mine) {
					fs.files.set(kept(path), fs.files.get(path)!);
					fs.files.delete(path);
					engine.fileDeleted(path);
					if (told === 'made anew') engine.fileDeleted(kept(path));
					if (told === 'changed') engine.fileChanged(kept(path));
					else engine.fileCreated(kept(path), textOf(path).length);
				}
				if (looks) void engine.syncNow();
				await Bun.sleep(gap);
				for (const path of mine) r.make(path, `${textOf(path)}saved\n`);
				await Bun.sleep(700);
			}
			// (The one before goes up as well, and no other look at the whole vault has to come first.)
			await Bun.sleep(r.quiet + 500);
			await engine.idle();
			const after = await hashes();
			if (told) for (const path of files) if (path.endsWith('.csv')) expect([kept(path), after.get(kept(path))]).toEqual([kept(path), before.get(path)]);
			await r.waited();
			const now = await onServer(r.laptop);
			expect(files.map((path) => [path, now[path]])).toEqual(files.map((path) => [path, ids[path]]));
			// (Who gets the one before is another matter.)
			const its = new Set(files.map((path) => ids[path]));
			expect(files.filter((path) => its.has(now[kept(path)]))).toEqual([]);
			const own = new Set((await api.pathSettings()).map((s) => s.target));
			for (const path of files) expect([path, own.has(now[path])]).toEqual([path, true]);
			for (const path of files) expect([r.laptop.fs.text(path), r.pc.fs.text(kept(path))]).toEqual([`${textOf(path)}saved\n`, textOf(path)]);
			expect([r.laptop.fs.trash.filter((path) => !path.endsWith('.bak')), r.asked, r.state]).toEqual([[], [], 'idle']);
		});

	for (const first of [false, true])
		test(`which is new, and Obsidian tells of it while sync looks for what is missing${first ? ', for the first time since the start' : ''}: it is the file it was`, async () => {
			const r = new TellingPc();
			await r.start();
			({ world } = r);
			const note = 'Work/note.md';
			await r.fill(withTexts([note, ...named('Kept', 20)]));
			const ids = await onServer(r.laptop);
			const { fs, store } = r.pc;
			// (Once the disk was listed, what the missing one held is asked for: a new file may hold it.)
			const [list, get] = [fs.list.bind(fs), store.get.bind(store)];
			let [listed, was] = [false, 0];
			fs.list = async () => ((listed = true), list());
			store.get = async <T>(key: string) => {
				if (listed && key === `text:${ids[note]}` && !fs.files.has(note) && !was++) {
					r.pc.engine.fileDeleted(note);
					r.pc.engine.fileCreated(kept(note), textOf(note).length);
				}
				return get<T>(key);
			};
			const moves = () => {
				fs.files.set(kept(note), fs.files.get(note)!);
				fs.files.delete(note);
				listed = false;
			};
			if (first) await r.opened(moves);
			else {
				moves();
				await r.pc.engine.syncNow();
			}
			expect(was).toBeGreaterThan(0);
			await Bun.sleep(500);
			r.make(note, `${textOf(note)}saved\n`);
			await r.waited();
			expect([(await onServer(r.laptop))[note], r.laptop.fs.text(note), r.laptop.fs.trash]).toEqual([ids[note], `${textOf(note)}saved\n`, []]);
		});
});

/** A long text, and the same with a small edit in it. */
const long = (path: string) => Array.from({ length: 150 }, (_, i) => `${path}, line ${i}: ${'what it says there '.repeat(3)}\n`).join('');
const edited = (path: string) => long(path).replace('line 70:', 'line 70, looked at again:');

describe('a file with a setting of its own gets another name, and what is written at its own name next is the same but for a few words', () => {
	const files = ['Work/plan.xlsx', 'Work/table.csv', 'Work/note.md'];
	const names = { 'under another name': (path: string) => path.replace(/\.(\w+)$/, '.bak.$1'), 'in another folder': (path: string) => `${path.replace('Work/', 'Backup/')}~` };
	const ways = {
		'Obsidian tells of all of it': 'told',
		'Obsidian ends right after that': 'killed',
		'Obsidian is closed all the while': 'closed',
		'a look at the whole vault finds all of it first': 'found',
		'a look at the whole vault comes in between, before Obsidian tells': 'between'
	} as const;

	for (const [where, kept] of Object.entries(names))
		for (const [what, way] of Object.entries(ways))
			test(`another program keeps the one before ${where}, and ${what}: it is the file it was, with its setting`, async () => {
				const r = new TellingPc();
				await r.start();
				({ world } = r);
				r.quiet = 3_000;
				await r.opened();
				await r.fill({ ...Object.fromEntries(files.map((path) => [path, long(path)])), ...withTexts(named('Kept', 20)) });
				const ids = await onServer(r.laptop);
				const { api } = r.laptop.engine;
				for (const path of files) await api.setPathSetting('file', ids[path], 'hidden');
				await world.settle();

				const { files: disk } = r.pc.fs;
				// (Two of them have one size, and all were written in one go: by these alone nobody knows which is which.)
				const at = Date.now() - 5_000;
				for (const path of files) disk.get(path)!.mtime = at;
				await r.pc.engine.syncNow();
				const tell = way === 'told' || way === 'killed';
				const moves = () => {
					for (const path of files) {
						disk.set(kept(path), disk.get(path)!);
						disk.delete(path);
						if (tell) r.pc.engine.fileDeleted(path);
						if (tell) r.pc.engine.fileCreated(kept(path), long(path).length);
					}
				};
				const writes = () => {
					for (const path of files) {
						if (tell || way === 'between') r.make(path, edited(path));
						else r.pc.fs.put(path, edited(path));
					}
				};
				if (way === 'closed') {
					await r.opened(() => {
						moves();
						writes();
					});
				} else {
					moves();
					if (way === 'between') await r.pc.engine.syncNow();
					if (way !== 'found') await Bun.sleep(600);
					writes();
					await Bun.sleep(100);
					if (way === 'killed') await r.killed();
					else if (way === 'found') await r.pc.engine.syncNow();
				}
				await r.waited();
				await r.pc.engine.syncNow();
				await r.waited();
				const now = await onServer(r.laptop);
				expect(files.map((path) => [path, now[path]])).toEqual(files.map((path) => [path, ids[path]]));
				const its = new Set(files.map((path) => ids[path]));
				expect(files.filter((path) => its.has(now[kept(path)]))).toEqual([]);
				const own = new Set((await api.pathSettings()).map((s) => s.target));
				for (const path of files) expect([path, own.has(now[path])]).toEqual([path, true]);
				for (const path of files) expect([r.laptop.fs.text(path), r.pc.fs.text(kept(path))]).toEqual([edited(path), long(path)]);
				expect([r.asked, r.state]).toEqual([[], 'idle']);
			});
});

describe('others don’t see a file, and another program keeps the one before in another folder', () => {
	const kept = (path: string) => `${path.replace('Work/', 'backup/')}~`;

	test('where everybody had the one before from the time when they saw the file: what it holds since stays with those it’s for', async () => {
		const files = ['Work/a.md', 'Work/a.csv', 'Work/a.xlsx'];
		const r = new TellingPc();
		await r.start();
		({ world, laptop } = r);
		basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
		await online(basia);
		await r.fill({ ...Object.fromEntries(files.flatMap((path) => [[path, long(path)], [kept(path), `the first of ${long(path)}`]])), ...withTexts(named('Kept', 20)) });
		await world.settle();
		const ids = await onServer(laptop);
		expect(files.map((path) => basia.fs.files.has(kept(path)))).toEqual([true, true, true]);
		for (const path of files) await laptop.engine.api.setPathSetting('file', ids[path], 'hidden');
		await world.settle();
		const text = (path: string, n: number) => long(path).replace('line 70:', `line 70, plum ${n}:`);
		const { fs, engine } = r.pc;
		for (let n = 1; n < 4; n++) {
			for (const path of files) {
				fs.files.set(kept(path), fs.files.get(path)!);
				fs.files.delete(path);
				engine.fileDeleted(path);
				engine.fileChanged(kept(path));
			}
			await Bun.sleep(200);
			for (const path of files) r.make(path, text(path, n));
			await r.waited();
		}
		const now = await onServer(laptop);
		expect(files.map((path) => [path, now[path]])).toEqual(files.map((path) => [path, ids[path]]));
		for (const path of files) expect([path, laptop.fs.text(path) === text(path, 3), fs.text(kept(path)) === text(path, 2)]).toEqual([path, true, true]);
		expect([1, 2, 3].filter((n) => basiaHas(`plum ${n}`))).toEqual([]);
	});
	const ways = { 'Obsidian tells of all of it': 'told', 'a look at the whole vault finds it': 'found', 'Obsidian is closed meanwhile': 'closed' } as const;

	for (const [what, way] of Object.entries(ways))
		for (const files of [['Work/a.xlsx'], ['Work/a.csv'], ['Work/a.xlsx', 'Work/a.csv', 'Work/a.md']])
			test(`${files.length > 1 ? 'a workbook, a table and a note' : files[0]}: ${what}, it stays the file it was with its setting, and the one before waits until it’s shared`, async () => {
				await start(Object.fromEntries(files.map((path) => [path, long(path)])));
				const was = await known(files);
				const { fs } = pc;
				if (way === 'closed') await offline(pc);
				for (const path of files) {
					fs.files.set(kept(path), fs.files.get(path)!);
					fs.files.delete(path);
					if (way === 'told') pc.engine.fileDeleted(path);
					if (way === 'told') pc.engine.fileCreated(kept(path), long(path).length);
					await Bun.sleep(way === 'told' ? 200 : 0);
					fs.put(path, edited(path));
					if (way === 'told') pc.engine.fileCreated(path, edited(path).length);
				}
				if (way === 'closed') {
					reopened(null);
					await online(pc);
				} else if (way === 'found') await pc.engine.syncNow();
				await Bun.sleep(HERE + 500);
				await world.settle();
				expect(await known(files)).toEqual(was);
				expect((await laptop.engine.api.heldFiles()).map((f) => f.path).sort()).toEqual(files.map(kept).sort());
				expect(files.map((path) => [laptop.fs.text(path), laptop.fs.text(kept(path))])).toEqual(files.map((path) => [edited(path), long(path)]));
				expect([basiaHas('what it says there'), pc.engine.progress.state]).toEqual([false, 'idle']);
			});
});
