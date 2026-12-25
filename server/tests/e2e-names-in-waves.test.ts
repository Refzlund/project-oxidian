import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { until } from './harness';
import { onServer, TellingPc, textOf, withTexts } from './telling-obsidian';

/**
 * A file is deleted, and another program gives its name to another one that everybody has, while the delete still waits for more of them: each of the
 * two is known as what it is, the old one as deleted and the other one as itself. What is new at the name is the old file's next version instead.
 */
setDefaultTimeout(60_000);
let r: TellingPc;
afterEach(() => r.world.stop());

type Pair = readonly [from: string, to: string];

async function vault(files: readonly string[]): Promise<Record<string, string>> {
	r = new TellingPc();
	await r.start();
	await r.fill(withTexts([...files, ...Array.from({ length: 12 }, (_, i) => `Kept/kept ${i}.md`)]));
	return onServer(r.laptop);
}

/** What the server has once each `from` lies at its `to`: nothing else has changed. */
function moved(ids: Record<string, string>, pairs: readonly Pair[]): Record<string, string> {
	const now = { ...ids };
	for (const [from] of pairs) delete now[from];
	for (const [from, to] of pairs) now[to] = ids[from];
	return now;
}

async function expectMoved(ids: Record<string, string>, pairs: readonly Pair[]): Promise<void> {
	expect(await onServer(r.laptop)).toEqual(moved(ids, pairs));
	for (const d of [r.pc, r.laptop]) for (const [from, to] of pairs) expect([to, d.fs.text(to)]).toEqual([to, textOf(from)]);
	expect([r.asked, r.state]).toEqual([[], 'idle']);
}

/** Obsidian stays open, is closed after the last of it, or ends without a word. */
async function andThen(what: 'open' | 'closed' | 'killed'): Promise<void> {
	if (what === 'closed') await r.opened(() => (r.cut = false));
	else if (what === 'killed') {
		await Bun.sleep(100);
		await r.killed(() => (r.cut = false));
	} else if (r.cut) {
		// (The connection comes back once nothing waits any more.)
		await r.pc.engine.idle();
		await Bun.sleep(r.quiet + 500);
	}
	r.cut = false;
	await r.pc.engine.syncNow();
	await r.waited();
}

describe('four notes and four tables are deleted, and others get their names one after the other, while the delete waits', () => {
	const pairs: Pair[] = [0, 1, 2, 3].flatMap((i) => (['md', 'csv'] as const).map((ext): Pair => [`Work/new ${i}.${ext}`, `Work/plan ${i}.${ext}`]));

	for (const who of ['another', 'here'] as const)
		for (const cut of [false, true])
			for (const end of ['open', 'closed', 'killed'] as const)
				test(`deleted ${who === 'here' ? 'in Obsidian' : 'by the program'}, ${cut ? 'without' : 'with'} a connection, and Obsidian ${end === 'open' ? 'stays open' : end === 'closed' ? 'is closed then' : 'ends then'}`, async () => {
					const ids = await vault(pairs.flat());
					r.quiet = 4_000;
					await r.opened();
					r.cut = cut;
					r.gone(pairs.map(([, to]) => to), who);
					// (Deleted in Obsidian, they wait for two and a half seconds.)
					for (const [i, wait] of [0, 200, 400, who === 'here' ? 600 : 1_900].entries()) {
						await Bun.sleep(wait);
						// (Obsidian tells of either first.)
						r.moves(pairs.slice(2 * i, 2 * i + 2), i % 2 ? 'made' : 'deleted');
					}
					await andThen(end);
					await expectMoved(ids, pairs);
				});
});

describe('one after the other', () => {
	for (const [cut, looks, apart] of [[false, false, 300], [true, false, 300], [false, true, 300], [true, true, 300], [false, false, 320], [true, true, 320]] as const)
		test(`the first is deleted, the second gets its name and the third the second’s, ${apart} ms apart, ${cut ? 'without' : 'with'} a connection${looks ? ', and sync looks at the whole vault each time' : ''}`, async () => {
			const pairs: Pair[] = ['md', 'csv'].flatMap((ext): Pair[] => [[`Work/two.${ext}`, `Work/one.${ext}`], [`Work/three.${ext}`, `Work/two.${ext}`]]);
			const ids = await vault([...new Set(pairs.flat())]);
			r.cut = cut;
			r.gone(['Work/one.md', 'Work/one.csv'], 'another');
			for (const name of ['one', 'two']) {
				await Bun.sleep(apart);
				r.moves(pairs.filter(([, to]) => to.includes(name)));
				if (looks) void r.pc.engine.syncNow();
			}
			await Bun.sleep(looks ? 500 : 0);
			if (looks) void r.pc.engine.syncNow();
			await andThen('open');
			await expectMoved(ids, pairs);
		});

	for (const waits of [0, 400])
		test(`the second and the third get their names while sync looks at the whole vault${waits ? ', which takes a while' : ''}`, async () => {
			const pairs: Pair[] = ['md', 'csv'].flatMap((ext): Pair[] => [[`Work/two.${ext}`, `Work/one.${ext}`], [`Work/three.${ext}`, `Work/two.${ext}`], [`Work/four.${ext}`, `Work/three.${ext}`]]);
			await vault([]);
			r.quiet = 3_000;
			await r.opened();
			// (Written just now, they are all looked at again.)
			await r.fill(withTexts([...new Set(pairs.flat())]));
			const ids = await onServer(r.laptop);
			const move = (to: string) => r.moves(pairs.filter(([, path]) => path.includes(to)), 'made');
			r.gone(['Work/one.md', 'Work/one.csv'], 'another');
			await Bun.sleep(200);
			move('one');
			await Bun.sleep(400);
			const { fs } = r.pc;
			const list = fs.list.bind(fs);
			let lists = 0;
			fs.list = async () => {
				const found = await list();
				if (!lists++) {
					// (What was found is as it was before.)
					move('two');
					move('three');
					await Bun.sleep(waits);
				}
				return found;
			};
			await r.pc.engine.syncNow();
			expect(lists).toBeGreaterThan(0);
			await andThen('open');
			await expectMoved(ids, pairs);
		});

	for (const [untold, end] of [['one', 'open'], ['two', 'open'], ['one', 'killed'], ['two', 'killed']] as const)
		test(`Obsidian tells of the first two, and sync looks at the whole vault before it tells of the ${untold === 'one' ? 'second’s' : 'third’s'} new name${end === 'killed' ? ', and Obsidian ends then' : ''}: all are told together`, async () => {
			const pairs: Pair[] = ['md', 'csv'].flatMap((ext): Pair[] => [[`Work/two.${ext}`, `Work/one.${ext}`], [`Work/three.${ext}`, `Work/two.${ext}`]]);
			const ids = await vault([...new Set(pairs.flat())]);
			r.quiet = 3_000;
			await r.opened();
			r.gone(['Work/one.md', 'Work/one.csv'], 'another');
			await Bun.sleep(400);
			for (const name of ['one', 'two']) r.moves(pairs.filter(([, to]) => to.includes(name)), name === untold ? null : 'deleted');
			await r.pc.engine.syncNow();
			await andThen(end);
			await expectMoved(ids, pairs);
		});

	for (const first of ['deleted', 'made'] as const)
		test(`Obsidian ends once the second has its name${first === 'made' ? ', of which it told first' : ''}, and the third gets its own while it’s closed: each is itself`, async () => {
			const pairs: Pair[] = ['md', 'csv'].flatMap((ext): Pair[] => [[`Work/two.${ext}`, `Work/one.${ext}`], [`Work/three.${ext}`, `Work/two.${ext}`]]);
			const ids = await vault([...new Set(pairs.flat())]);
			r.quiet = 3_000;
			await r.opened();
			r.gone(['Work/one.md', 'Work/one.csv'], 'another');
			await Bun.sleep(400);
			r.moves(pairs.filter(([, to]) => to.includes('one')), first);
			await Bun.sleep(100);
			await r.killed(() => r.moves(pairs.filter(([, to]) => to.includes('two')), null));
			await r.waited();
			await expectMoved(ids, pairs);
		});

	test('a file gets the name of the version before it, that one a new name, and Obsidian ends once it told of the first: each is itself', async () => {
		const pairs = ['md', 'csv'].flatMap((ext): Pair[] => [[`Work/plan.1.${ext}`, `Work/plan.2.${ext}`], [`Work/plan.${ext}`, `Work/plan.1.${ext}`]]);
		const ids = await vault(pairs.map(([from]) => from));
		r.quiet = 3_000;
		await r.opened();
		for (const pair of pairs) r.moves([pair], null);
		for (const path of ['Work/plan.md', 'Work/plan.csv']) r.pc.engine.fileDeleted(path);
		await Bun.sleep(100);
		await r.killed();
		await r.waited();
		await expectMoved(ids, pairs);
	});

	for (const looks of [false, true])
		test(`the second and the third get their names in one go, and Obsidian finds the second only changed${looks ? ', once sync has looked at the whole vault' : ''}: each is itself`, async () => {
			const names = (ext: string) => ['one', 'two', 'three'].map((name) => `Work/${name}.${ext}`);
			const pairs = ['md', 'csv'].flatMap((ext): Pair[] => ((n) => [[n[1], n[0]], [n[2], n[1]]])(names(ext)));
			const ids = await vault(['md', 'csv'].flatMap(names));
			r.quiet = 3_000;
			await r.opened();
			r.gone(['Work/one.md', 'Work/one.csv'], 'another');
			await Bun.sleep(400);
			for (const pair of pairs) r.moves([pair], null);
			if (looks) await r.pc.engine.syncNow();
			for (const [one, two, three] of ['md', 'csv'].map(names)) {
				r.pc.engine.fileChanged(two);
				r.pc.engine.fileCreated(one, r.pc.fs.files.get(one)!.bytes.length);
				r.pc.engine.fileDeleted(three);
			}
			await andThen('open');
			await expectMoved(ids, pairs);
		});

	for (const cut of [false, true])
		test(`a folder is deleted, and another one gets its name two seconds later, ${cut ? 'without' : 'with'} a connection: the files keep their own settings`, async () => {
			const pairs = ['a.md', 'b.csv', 'c.md', 'In/d.md'].map((name): Pair => [`Plan new/${name}`, `Plan/${name}`]);
			const ids = await vault(pairs.flat());
			await r.laptop.engine.api.setPathSetting('file', ids['Plan new/a.md'], 'hidden');
			await r.world.settle();
			r.quiet = 3_000;
			await r.opened();
			r.cut = cut;
			r.gone(pairs.map(([, to]) => to), 'another');
			await Bun.sleep(2_000);
			r.moves(pairs);
			await andThen('open');
			await expectMoved(ids, pairs);
			expect((await r.laptop.engine.api.pathSettings()).map((s) => s.target)).toEqual([ids['Plan new/a.md']]);
		});
});

test('a program deletes the first of 200 pages and gives each of the others the name before its own: each is itself', async () => {
	const page = (i: number) => `Work/page ${i}.${i % 3 ? 'md' : 'csv'}`;
	const [notes, tables] = [1, 0].map((isNote) => Array.from({ length: 300 }, (_, i) => page(i)).filter((path) => path.endsWith('.md') === !!isNote).slice(0, 100));
	const pairs = [notes, tables].flatMap((pages) => pages.slice(1).map((path, i): Pair => [path, pages[i]]));
	const ids = await vault([...notes, ...tables]);
	r.gone([notes[0], tables[0]], 'another');
	await Bun.sleep(300);
	for (const pages of [notes, tables]) for (const [from, to] of pairs.filter(([path]) => pages.includes(path))) r.moves([[from, to]], null);
	for (const [from] of pairs) r.pc.engine.fileDeleted(from);
	for (const [, to] of pairs) r.pc.engine.fileCreated(to, r.pc.fs.files.get(to)!.bytes.length);
	await andThen('open');
	await expectMoved(ids, pairs);
});

test('many files with one text are deleted, and put back a moment later: they are the files they were, and that is soon seen', async () => {
	const alike = Array.from({ length: 60 }, (_, i) => `Work/empty form ${i}.${i % 3 ? 'md' : 'csv'}`);
	const ids = await vault([]);
	await r.fill(Object.fromEntries(alike.map((path) => [path, 'Name:\nDate:\n'])));
	Object.assign(ids, await onServer(r.laptop));
	r.gone(alike.slice(0, 40), 'another');
	await Bun.sleep(300);
	for (const path of alike.slice(0, 40)) r.make(path, 'Name:\nDate:\n');
	await andThen('open');
	expect([await onServer(r.laptop), r.asked, r.state]).toEqual([ids, [], 'idle']);
});

describe('nothing new is written at the old names: the program meant it', () => {
	const chains: [what: string, names: string[]][] = [['one file gets the name of another one that is taken away', ['final', 'draft']], ['two of them go on by one name each', ['final', 'draft', 'idea']]];
	for (const [what, names] of chains)
		for (const end of ['open', 'killed'] as const)
			test(`${what}, and Obsidian ${end === 'open' ? 'stays open' : 'ends then'}: a rename once its time is over, with the history and the setting of each`, async () => {
				const pairs = ['md', 'csv'].flatMap((ext) => names.slice(1).map((name, i): Pair => [`Work/${name}.${ext}`, `Work/${names[i]}.${ext}`]));
				const ids = await vault([...new Set(pairs.flat())]);
				const { api } = r.laptop.engine;
				// (Each has an earlier version.)
				for (const [from] of pairs) {
					r.laptop.fs.put(from, 'the first words\n');
					await r.world.settle();
					r.laptop.fs.put(from, textOf(from));
					await r.world.settle();
				}
				for (const [from] of pairs) await api.setPathSetting('file', ids[from], 'hidden');
				const own = async () => (await api.pathSettings()).map((s) => s.target).sort();
				const kept = async () => Promise.all(pairs.filter(([from]) => from.endsWith('.csv')).map(async ([from]) => (await api.versions(ids[from])).versions.length));
				const [settings, versions] = [await own(), await kept()];
				expect([settings.length, Math.min(...versions) > 1]).toEqual([pairs.length, true]);
				r.quiet = 3_000;
				await r.opened();

				r.gone([`Work/${names[0]}.md`, `Work/${names[0]}.csv`], 'another');
				for (const name of names.slice(1)) r.moves(pairs.filter(([from]) => from.includes(name)));
				if (end === 'open') {
					await Bun.sleep(1_500);
					// (It may still write the new ones.)
					expect(await onServer(r.laptop)).toEqual(ids);
				}
				await andThen(end);
				await expectMoved(ids, pairs);
				expect([await own(), await kept()]).toEqual([settings, versions]);
			});
});

describe('files that everybody has get each other’s names, and a look at the whole vault finds that first', () => {
	const row = (n: number): Pair[] => Array.from({ length: n - 1 }, (_, i) => [`p${i + 1}`, `p${i}`]);
	/** What the program does, and which files keep their ids under another name then. A file that was put over stays: it has the other one's text now. */
	const SHAPES: Record<string, { moves: Pair[]; now: Record<string, string | null> }> = {
		'one is put over another': { moves: [['p1', 'p0']], now: { p0: 'p0', p1: null } },
		'three in a row, the first put over': { moves: row(3), now: { p0: 'p0', p1: 'p1', p2: null } },
		'six in a row, the first put over': { moves: row(6), now: { p0: 'p0', p1: 'p1', p2: 'p2', p3: 'p3', p4: 'p4', p5: null } },
		'two change names': { moves: [['p0', 't'], ['p1', 'p0'], ['t', 'p1']], now: { p0: 'p1', p1: 'p0' } },
		'three do, in a circle': { moves: [['p0', 't'], ['p1', 'p0'], ['p2', 'p1'], ['t', 'p2']], now: { p0: 'p2', p1: 'p0', p2: 'p1' } },
		'one gets a new name, and three in a row the one before': { moves: [['p0', 'new'], ...row(3)], now: { p0: 'new', p1: 'p0', p2: 'p1' } }
	};
	const at = (name: string, ext: string) => `Work/${name}.${ext}`;

	for (const [what, { moves, now }] of Object.entries(SHAPES))
		for (const how of ['one look', 'a look each second', 'one look, and Obsidian tells of it later', 'as Obsidian starts'] as const)
			test(`${what}: ${how}, and it’s sent once the wave is over`, async () => {
				const kinds = ['md', 'csv'];
				const files = kinds.flatMap((ext) => Object.keys(now).map((name) => at(name, ext)));
				const ids = await vault(files);
				const { fs } = r.pc;
				const go = () => {
					for (const ext of kinds) r.moves(moves.map(([from, to]) => [at(from, ext), at(to, ext)]), null);
				};
				if (how === 'as Obsidian starts') await r.opened(go);
				else {
					go();
					await r.pc.engine.syncNow();
				}
				if (how.endsWith('later')) {
					await Bun.sleep(300);
					for (const path of files) if (!fs.files.has(path)) r.pc.engine.fileDeleted(path);
					for (const path of fs.files.keys()) if (path.startsWith('Work/')) (files.includes(path) ? r.pc.engine.fileChanged(path) : r.pc.engine.fileCreated(path, 9));
				}
				const ours = (d: typeof r.pc) => Object.fromEntries([...d.fs.files.keys()].filter((path) => path.startsWith('Work/')).sort().map((path) => [path, d.fs.text(path)]));
				const looks = how === 'a look each second' ? setInterval(() => void r.pc.engine.syncNow(), 1_000) : undefined;
				// (No other look at the whole vault has to come first.)
				await until(() => r.state === 'idle' && Bun.deepEquals(ours(r.laptop), ours(r.pc)), r.quiet + 3_000).catch(() => {});
				clearInterval(looks);
				expect(ours(r.laptop)).toEqual(ours(r.pc));
				await r.world.settle();
				const after = Object.fromEntries(kinds.flatMap((ext) => Object.entries(now).flatMap(([name, to]) => (to === null ? [] : [[at(to, ext), ids[at(name, ext)]]]))));
				expect(Object.fromEntries(Object.entries(await onServer(r.laptop)).filter(([path]) => path.startsWith('Work/')))).toEqual(after);
				expect([r.asked, r.state]).toEqual([[], 'idle']);
			});
});

test('a note gets the name of a known file that is none, and nothing else is written at its own: that one has its text now, and the note is deleted', async () => {
	const [note, kept] = ['Work/note.md', 'Work/note.md.bak'];
	const ids = await vault([note, kept]);
	r.gone([note, kept], 'another');
	r.pc.fs.put(note, textOf(note));
	r.moves([[note, kept]]);
	await andThen('open');
	delete ids[note];
	expect([await onServer(r.laptop), r.laptop.fs.text(kept), r.asked, r.state]).toEqual([ids, textOf(note), [], 'idle']);
});

describe('what is new at the name is the old file with a new text', () => {
	const ends = { open: 'and Obsidian stays open', closed: 'and Obsidian is closed then', killed: 'and Obsidian ends then', off: 'while Obsidian is closed' } as const;
	for (const [cut, end] of [[false, 'open'], [true, 'open'], [false, 'closed'], [true, 'closed'], [false, 'killed'], [true, 'killed'], [false, 'off']] as const)
		test(`a program writes the new text beside it and gives it the name, once the text beside it has gone up, ${cut ? 'without' : 'with'} a connection, ${ends[end]}`, async () => {
			const files = ['Work/note.md', 'Work/table.csv'];
			// (And it gives another file the name of one that it deleted.)
			const pair: Pair = ['Work/next.csv', 'Work/last.csv'];
			const ids = await vault([...files, ...pair]);
			const beside = (path: string) => path.replace('.', ' (new).');
			for (const path of files) r.make(beside(path), `${textOf(path)}saved\n`);
			await r.pc.engine.idle();
			await r.world.settle();
			r.cut = cut;
			const itsName = files.map((path): Pair => [beside(path), path]);
			if (end === 'off') {
				await r.opened(() => r.moves(itsName, null));
				await r.waited();
			} else {
				r.gone([...files, pair[1]], 'another');
				await Bun.sleep(200);
				r.moves([...itsName, pair]);
				await andThen(end);
			}
			expect(await onServer(r.laptop)).toEqual(end === 'off' ? ids : moved(ids, [pair]));
			for (const path of files) expect(r.laptop.fs.text(path)).toBe(`${textOf(path)}saved\n`);
		});
});
