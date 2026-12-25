import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { has, named, onServer, TellingPc, textOf, withTexts } from './telling-obsidian';

/** What another program does to many files, some of them while others wait: what is asked about, what goes, and what waits for nothing. */
setDefaultTimeout(60_000);
let r: TellingPc;
afterEach(() => r.world.stop());
const kept = named('Kept', 40);

async function vault(files: readonly string[]): Promise<void> {
	r = new TellingPc();
	await r.start();
	await r.fill(withTexts([...files, ...kept]));
}

describe('each folder is judged by itself', () => {
	const recipes = named('Recipes', 8);

	test('one is emptied, and another one built anew by the same program: he is asked about the first', async () => {
		const site = named('Site', 12);
		await vault([...recipes, ...site]);
		r.gone([...recipes, ...site], 'another');
		await Bun.sleep(600);
		for (const path of site) r.make(path, 'built anew\n');
		await r.waited();
		expect([r.asked.at(-1), has(r.laptop, recipes), r.laptop.fs.text(site[0])]).toEqual([{ files: 8, folder: 'Recipes' }, 8, 'built anew\n']);
	});

	test('one is emptied while the program replaces nine other files: he is asked about it', async () => {
		await vault(recipes);
		r.gone(recipes, 'another');
		for (const path of kept.slice(0, 9)) {
			r.gone([path], 'another');
			await Bun.sleep(20);
			r.make(path, 'saved\n');
		}
		await r.waited();
		expect([r.asked.at(-1), has(r.laptop, recipes), has(r.laptop, kept)]).toEqual([{ files: 8, folder: 'Recipes' }, 8, 40]);
	});

	test('of two folders in one only the first is written again: he is asked about the second', async () => {
		const [one, two] = [named('Big/One', 7), named('Big/Two', 5)];
		await vault([...one, ...two]);
		r.gone([...one, ...two], 'another');
		await Bun.sleep(600);
		for (const path of one) r.make(path, textOf(path));
		await r.waited();
		expect([r.asked.at(-1), has(r.laptop, two)]).toEqual([{ files: 5, folder: 'Big/Two' }, 5]);
	});

	test('most of one is written again, and what the program left out goes', async () => {
		const site = named('Site', 12);
		await vault(site);
		r.gone(site, 'another');
		await Bun.sleep(600);
		for (const path of site.slice(0, 8)) r.make(path, 'built anew\n');
		await r.waited();
		expect([r.asked, has(r.laptop, site), r.state]).toEqual([[], 8, 'idle']);
	});
});

describe('a program that makes files and takes them away again, one after the other', () => {
	const page = (i: number) => `Out/page ${i}.csv`;

	test('holds up nothing else, and nobody is asked about its files', async () => {
		const work = named('Work', 3);
		await vault(work);
		r.gone(work.slice(0, 2), 'another');
		let went = false;
		let most = 0;
		for (let i = 0; i < 20; i++) {
			r.make(page(i), `output ${i}\n`);
			if (i) r.gone([page(i - 1)], 'another');
			await Bun.sleep(700);
			went ||= !has(r.laptop, work.slice(0, 2));
			most = Math.max(most, Object.keys(await onServer(r.laptop, 'Out/')).length);
		}
		expect([went, most < 8]).toEqual([true, true]);
		await r.waited();
		expect([r.asked, Object.keys(await onServer(r.laptop, 'Out/')), r.state]).toEqual([[], [page(19)], 'idle']);
	});

	test('what came from elsewhere meanwhile, and is emptied then, is no such file: he is asked', async () => {
		await vault([]);
		r.quiet = 4_000;
		await r.opened();
		r.gone(kept.slice(0, 1), 'another');
		const theirs = named('Theirs', 12);
		await r.fill(withTexts(theirs));
		expect(has(r.pc, theirs)).toBe(12);
		r.gone(theirs, 'another');
		await r.waited();
		expect([r.asked.at(-1), has(r.laptop, theirs)]).toEqual([{ files: 12, folder: 'Theirs' }, 12]);
	});

	test('no file waits for ever: a few go in the end, though the program never pauses', async () => {
		await vault([]);
		// (Ten minutes are over after three seconds.)
		r.longest = 3_000;
		await r.opened();
		const began = Date.now();
		r.gone(kept.slice(0, 1), 'another');
		let went = 0;
		for (let i = 1; i < 12 && !went; i++) {
			await Bun.sleep(700);
			if (Date.now() - began > 2_500) r.ahead = 600_000;
			r.gone([kept[i]], 'another');
			// (Sync looks at the whole vault now and then.)
			void r.pc.engine.syncNow();
			if (!has(r.laptop, kept.slice(0, 1))) went = i;
		}
		expect(went).toBeGreaterThan(3);
		expect(r.asked).toEqual([]);
	});
});

describe('he is asked about 45 of 60 files', () => {
	const daily = named('Daily', 45);

	for (const who of ['here', 'another'] as const)
		test(`deleted ${who === 'here' ? 'in Obsidian' : 'by another program'}: two of them are made anew, and those are edits. None goes before he answers`, async () => {
			await vault([...daily]);
			r.gone(kept.slice(15), 'here');
			await r.waited();
			r.asked = [];
			const ids = await onServer(r.laptop);
			r.gone(daily, who);
			await r.waited();
			expect(r.asked.at(-1)).toEqual({ files: 45, folder: 'Daily' });
			await Bun.sleep(1_500);
			r.make(daily[44], '# Today\n');
			// (By its template it has another name first.)
			r.make('Untitled.md', '# From a template\n');
			await r.pc.fs.rename('Untitled.md', daily[41]);
			r.pc.engine.fileRenamed('Untitled.md', daily[41]);
			await r.pc.engine.idle();
			await r.world.settle();
			expect(await onServer(r.laptop)).toEqual(ids);
			expect([r.laptop.fs.text(daily[44]), r.laptop.fs.text(daily[41])]).toEqual(['# Today\n', '# From a template\n']);
			await r.waited();
			expect([r.asked.at(-1), r.state]).toEqual([{ files: 43, folder: 'Daily' }, 'paused']);
			// (The question keeps nothing that a rename has to go through.)
			expect((r.pc.engine as unknown as { told: Map<string, unknown> }).told.size).toBe(0);
			await r.pc.engine.bringBack();
			await r.waited();
			expect(await onServer(r.laptop)).toEqual(ids);
			expect([has(r.pc, daily), r.pc.fs.text(daily[44]), r.pc.fs.text(daily[43])]).toEqual([45, '# Today\n', textOf(daily[43])]);
		});


	test('they are kept in the cloud, and one of them is made anew: that is an edit too', async () => {
		await vault([]);
		await r.pc.engine.setDeviceMode('Daily', 'demand');
		await r.fill(withTexts(daily));
		const stands = r.pc.engine.placeholders();
		expect(stands.length).toBe(45);
		r.gone(kept.slice(15), 'here');
		await r.waited();
		const ids = await onServer(r.laptop);
		r.gone(stands, 'here');
		await r.waited();
		expect([r.asked.at(-1)?.files, r.state]).toEqual([45, 'paused']);
		await Bun.sleep(1_500);
		r.make(daily[44], '# Today\n');
		await r.waited();
		expect(await onServer(r.laptop)).toEqual(ids);
		// (What it held was never here, so both texts are kept.)
		expect(r.laptop.fs.text(daily[44])).toEndWith('# Today\n');
		expect([r.asked.at(-1)?.files, r.state]).toEqual([44, 'paused']);
	});

	for (const cut of [false, true])
		test(`another program gives the name of one of them to a file that everybody has, ${cut ? 'without' : 'with'} a connection: that one is itself, and none goes before he answers`, async () => {
			await vault([...daily, 'Work/plan.md', 'Work/sums.csv']);
			r.gone(kept.slice(15), 'here');
			await r.waited();
			const ids = await onServer(r.laptop);
			r.gone(daily, 'another');
			await r.waited();
			await r.waited();
			expect(r.asked.at(-1)).toEqual({ files: 45, folder: 'Daily' });
			r.cut = cut;
			r.moves([['Work/plan.md', daily[44]], ['Work/sums.csv', daily[42]]]);
			await r.pc.engine.idle();
			await Bun.sleep(r.quiet + 500);
			r.cut = false;
			await r.pc.engine.syncNow();
			await r.waited();
			const now = await onServer(r.laptop);
			for (const path of daily) expect([path, now[path]]).toEqual([path, ids[path]]);
			const [plan, sums] = ['Work/plan.md', 'Work/sums.csv'].map((path) => Object.keys(now).find((at) => now[at] === ids[path])!);
			expect([r.laptop.fs.text(plan), r.laptop.fs.text(sums), r.state]).toEqual([textOf('Work/plan.md'), textOf('Work/sums.csv'), 'paused']);
			await r.pc.engine.bringBack();
			await r.waited();
			expect([has(r.pc, daily), daily.every((path) => r.laptop.fs.text(path) === textOf(path)), r.pc.fs.text(plan), r.pc.fs.text(sums), r.state]).toEqual([45, true, textOf('Work/plan.md'), textOf('Work/sums.csv'), 'idle']);
		});
});

describe('a folder is gone, and an older copy of it lies beside it', () => {
	const big = named('Big', 30);
	/** The copy: the first `same` files as they are now, the others as they were an hour before, with the same number of letters or not. */
	const copies = (same: number, isLong: boolean) => {
		const { files } = r.pc.fs;
		for (const [i, path] of big.entries()) {
			const file = files.get(path)!;
			const text = textOf(path);
			const older = isLong ? text.replace('text', 'word') : `an older ${text}`;
			files.set(path.replace('Big/', 'From my backup/'), i < same ? file : { bytes: new TextEncoder().encode(older), mtime: file.mtime - 3_600_000 });
		}
	};
	const newest = () => big.filter((path) => r.laptop.fs.text(path) === textOf(path)).length;

	for (const [same, isLong] of [[24, false], [24, true], [0, false]] as const)
		test(`${same} of 30 are the same in it${isLong ? ', the others as long as they are now' : ''}: he is asked, with Obsidian closed or open`, async () => {
			await vault(big);
			await r.opened(() => {
				copies(same, isLong);
				for (const path of big) r.pc.fs.files.delete(path);
			});
			await r.waited();
			expect([r.asked.at(-1), newest()]).toEqual([{ files: 30, folder: 'Big' }, 30]);
			await r.pc.engine.bringBack();
			await r.waited();
			expect([has(r.pc, big), newest(), r.state]).toEqual([30, 30, 'idle']);
		});

	for (const isLong of [false, true])
		test(`with Obsidian open${isLong ? ', the older ones as long as they are now' : ''}`, async () => {
			await vault(big);
			copies(24, isLong);
			for (const path of big) r.pc.engine.fileCreated(path.replace('Big/', 'From my backup/'), 9);
			await Bun.sleep(300);
			r.gone(big, 'another');
			await r.waited();
			expect([r.asked.at(-1), newest()]).toEqual([{ files: 30, folder: 'Big' }, 30]);
		});

	test('moved outside and written into since, it is the folder that it was', async () => {
		await vault(big);
		const ids = await onServer(r.laptop, 'Big/');
		await r.opened(() => {
			r.moves(big.map((path) => [path, path.replace('Big/', 'Large/')]), null);
			for (const path of big.slice(0, 6)) r.pc.fs.put(path.replace('Big/', 'Large/'), 'written since\n');
		});
		await r.waited();
		expect([r.asked, await onServer(r.laptop, 'Large/')]).toEqual([[], Object.fromEntries(Object.entries(ids).map(([path, id]) => [path.replace('Big/', 'Large/'), id]))]);
	});
});

describe('a new file has the name of missing ones', () => {
	const wiki = Array.from({ length: 6 }, (_, i) => `Wiki/${i}/index.md`);

	test('it came from elsewhere, as a program takes those away one after the other: he is asked', async () => {
		await vault([]);
		// (Each has a setting of its own, and they are much alike.)
		const page = (n: number | string) => `the page of a wiki that is much like all the others, number ${n}\n`;
		await r.fill(Object.fromEntries(wiki.map((path, i) => [path, page(i)])));
		const ids = await onServer(r.laptop);
		for (const path of wiki) await r.laptop.engine.api.setPathSetting('file', ids[path], 'hidden');
		await r.world.settle();
		r.laptop.fs.put('New/index.md', page('one more'));
		r.laptop.engine.fileChanged('New/index.md');
		while (!r.pc.fs.files.has('New/index.md')) await Bun.sleep(5);
		for (const path of wiki) {
			r.gone([path], 'another');
			await Bun.sleep(400);
		}
		await r.waited();
		expect([r.asked.at(-1), has(r.laptop, wiki)]).toEqual([{ files: 6, folder: 'Wiki' }, 6]);
	});

	test('an older version of each is written elsewhere, just before it is taken away: he is asked', async () => {
		await vault(wiki);
		for (const [i, path] of wiki.entries()) {
			r.make(`Older/${i}/index.md`, textOf(path).replace('text', 'words'));
			await Bun.sleep(50);
			r.gone([path], 'another');
			await Bun.sleep(400);
		}
		await r.waited();
		expect([r.asked.at(-1), has(r.laptop, wiki)]).toEqual([{ files: 6, folder: 'Wiki' }, 6]);
	});
});

test('a program moves a large folder: it copies all of it, and takes the old one away two minutes later. Nobody is asked', async () => {
	const trips = named('Trips', 12);
	await vault(trips);
	const to = (path: string) => path.replace('Trips/', 'Journeys/');
	for (const path of trips) r.pc.fs.files.set(to(path), { ...r.pc.fs.files.get(path)! });
	for (const path of trips) r.pc.engine.fileCreated(to(path), 9);
	await r.pc.engine.idle();
	await r.world.settle();
	r.ahead = 120_000;
	r.gone(trips, 'another');
	await r.waited();
	expect([r.asked, has(r.laptop, trips), has(r.laptop, trips.map(to)), r.state]).toEqual([[], 0, 12, 'idle']);
});

for (const who of ['here', 'another'] as const)
	test(`a folder of seven and three others are deleted ${who === 'here' ? 'in Obsidian, which ends at once: they go at the next start' : 'by another program, and Obsidian ends at once: he is asked about the folder'}`, async () => {
		const [folder, few] = [named('Trips', 7), named('Few', 3)];
		await vault([...folder, ...few]);
		r.gone([...folder, ...few], who);
		await Bun.sleep(100);
		await r.killed();
		await r.waited();
		if (who === 'here') expect([r.asked, has(r.laptop, folder), has(r.laptop, few), r.state]).toEqual([[], 0, 0, 'idle']);
		else expect([r.asked.at(-1)?.folder, has(r.laptop, folder)]).toEqual(['Trips', 7]);
	});
