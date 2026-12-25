import { describe, expect, test } from 'bun:test';
import { foundAgain, maybeSame, movedUnseen, olderCopies, type UnseenMove } from './moved-unseen';

interface File {
	path: string;
	size: number;
	mtime: number;
}

/** Files, each with a size and a time of its own. */
const vault = (...paths: string[]): File[] => paths.map((path, i) => ({ path, size: 100 + i, mtime: 1_000 + i * 10 }));
const renamed = (files: readonly File[], to: (path: string) => string | null): File[] => files.flatMap((file) => (to(file.path) === null ? [] : [{ ...file, path: to(file.path)! }]));
const folder = (from: string, to: string) => (path: string) => (path.startsWith(`${from}/`) ? to + path.slice(from.length) : path);
const said = ({ from, to, file }: UnseenMove) => `${from} > ${to}${file ? ' (file)' : ''}`;
/** `same`: the proposals whose contents are the same (all of them, if not given). */
const found = (known: readonly File[], disk: readonly File[], same: ReadonlyMap<string, string> = maybeSame(known, disk)) => {
	const { inTurn, free } = movedUnseen(known, disk, same);
	return { inTurn: inTurn.map(said), free: free.map(said).sort() };
};

/** Makes the moves one after the other, as the engine does, and says where everything is. */
function made(known: readonly File[], disk: readonly File[]): string[] {
	const { inTurn, free } = movedUnseen(known, disk, maybeSame(known, disk));
	let at = known.map((file) => file.path);
	for (const { from, to, file } of [...free, ...inTurn]) {
		const next = at.map((path) => (file ? (path === from ? to : path) : folder(from, to)(path)));
		expect(new Set(next).size).toBe(next.length);
		at = next;
	}
	return at.sort();
}

/** An older copy of files: these are from an hour before, of another size or not. */
const olderIn = (files: readonly File[], to: string, older: readonly string[], more = 1): File[] => files.map((file) => ({ path: `${to}/${file.path}`, size: file.size + (older.includes(file.path) ? more : 0), mtime: file.mtime - (older.includes(file.path) ? 3_600_000 : 0) }));

const DIARY = vault('Diary/1.md', 'Diary/2.md', 'Diary/2024/3.md', 'Diary/2024/4.png', 'Open/a.md', 'Open/b.md');

describe('a folder with another name', () => {
	for (const [what, from, to] of [
		['renamed', 'Diary', 'Journal'],
		['moved into another', 'Diary', 'Open/Diary'],
		['moved into a new one', 'Diary', 'Old/2020/Diary'],
		['one inside it', 'Diary/2024', 'Diary/Last year'],
		['moved out of one', 'Diary/2024', '2024'],
		['another spelling', 'Diary', 'DIARY']
	] as const)
		test(what, () => expect(found(DIARY, renamed(DIARY, folder(from, to)))).toEqual({ inTurn: [`${from} > ${to}`], free: [] }));

	test('the folder above it', () => {
		const known = vault('Life/Diary/1.md', 'Life/Diary/2.md', 'Life/c.md', 'Open/a.md');
		expect(found(known, renamed(known, folder('Life', 'Me')))).toEqual({ inTurn: ['Life > Me'], free: [] });
	});

	test('it and the folder above it', () => {
		const known = vault('Life/Diary/1.md', 'Life/Diary/2.md', 'Life/c.md', 'Open/a.md');
		const disk = renamed(renamed(known, folder('Life/Diary', 'Life/Journal')), folder('Life', 'Me'));
		expect(found(known, disk)).toEqual({ inTurn: ['Life/Diary > Life/Journal', 'Life > Me'], free: [] });
		expect(made(known, disk)).toEqual(disk.map((e) => e.path).sort());
	});

	test('with files edited, deleted and new in it', () => {
		const disk = renamed(DIARY, folder('Diary', 'Journal')).filter((e) => e.path !== 'Journal/2.md');
		disk.find((e) => e.path === 'Journal/1.md')!.size = 7;
		expect(found(DIARY, [...disk, { path: 'Journal/new.md', size: 5, mtime: 9 }])).toEqual({ inTurn: ['Diary > Journal'], free: [] });
	});

	test('and files from elsewhere in it: they come after it, and it says which they are', () => {
		const disk = renamed(renamed(DIARY, folder('Diary', 'All')), folder('Open', 'All'));
		const { inTurn } = movedUnseen(DIARY, disk);
		expect(inTurn.map(said)).toEqual(['Diary > All', 'Open/a.md > All/a.md (file)', 'Open/b.md > All/b.md (file)']);
		expect(inTurn[0].joined).toEqual([
			{ from: 'Open/a.md', to: 'All/a.md' },
			{ from: 'Open/b.md', to: 'All/b.md' }
		]);
		expect(made(DIARY, disk)).toEqual(disk.map((e) => e.path).sort());
	});

	test('all of them alike', () => {
		const alike = (paths: string[]) => paths.map((path) => ({ path, size: 10, mtime: 5 }));
		const known = alike(['A/x/i.md', 'A/y/i.md', 'A/z.md', 'A/w.md']);
		expect(found(known, renamed(known, folder('A', 'B')))).toEqual({ inTurn: ['A > B'], free: [] });
	});
});

describe('names that are taken', () => {
	test('a folder went into another, and one of its own is back where it was', () => {
		const known = vault('A/i.md', 'A/k.md', 'A/x/i.md', 'B/i.md', 'B/k.md');
		const disk = renamed(renamed(known, folder('A', 'B/A')), folder('B/A/x', 'A/n'));
		expect(made(known, disk)).toEqual(disk.map((e) => e.path).sort());
	});

	test('two folders swapped, with files of the same names in them', () => {
		const known = vault('A/i.md', 'A/x.md', 'B/i.md', 'B/y.md', 'Open/a.md');
		const disk = renamed(known, (path) => (path.startsWith('A/') ? folder('A', 'B')(path) : folder('B', 'A')(path)));
		const { inTurn } = found(known, disk);
		expect(inTurn).toHaveLength(3);
		expect(made(known, disk)).toEqual(['A/i.md', 'A/y.md', 'B/i.md', 'B/x.md', 'Open/a.md']);
	});

	test('one into the name of the next', () => {
		const known = vault('A/i.md', 'B/i.md', 'C/i.md');
		const disk = [{ ...known[0], path: 'B/i.md' }, { ...known[1], path: 'C/i.md' }, { ...known[2], path: 'D/i.md' }];
		expect(found(known, disk).inTurn).toEqual(['C > D', 'B > C', 'A > B']);
	});

	test('two files swapped', () => {
		const known = vault('a.md', 'b.md', 'c.md');
		const disk = [{ ...known[0], path: 'b.md' }, { ...known[1], path: 'a.md' }, known[2]];
		expect(found(known, disk).inTurn).toEqual(['a.md > a (moving).md (file)', 'b.md > a.md (file)', 'a (moving).md > b.md (file)']);
	});

	test('a new folder of the old name, with another in it', () => {
		const known = vault('B/i.md', 'B/j.md', 'A/x.md', 'A/z.md');
		const disk = renamed(known, (path) => (path.startsWith('B/') ? folder('B', 'C')(path) : folder('A', 'B/A')(path)));
		expect(found(known, disk).inTurn).toEqual(['B > C', 'A > B/A']);
	});
});

describe('files that went by themselves', () => {
	test('one renamed, one moved', () => {
		const disk = renamed(DIARY, (path) => ({ 'Open/a.md': 'Open/z.md', 'Diary/1.md': 'Open/1.md' })[path] ?? path);
		expect(found(DIARY, disk)).toEqual({ inTurn: [], free: ['Diary/1.md > Open/1.md (file)', 'Open/a.md > Open/z.md (file)'] });
	});

	test('one renamed in a renamed folder', () => {
		const disk = renamed(DIARY, (path) => (path === 'Diary/1.md' ? 'Journal/one.md' : folder('Diary', 'Journal')(path)));
		expect(found(DIARY, disk).inTurn).toEqual(['Diary/1.md > Diary/one.md (file)', 'Diary > Journal']);
	});

	test('a folder parted: the larger part is the folder', () => {
		const known = vault('D/1.md', 'D/2.md', 'D/3.md', 'D/4.md', 'D/5.md');
		const disk = renamed(known, (path) => (path < 'D/4' ? folder('D', 'E')(path) : folder('D', 'F')(path)));
		expect(found(known, disk)).toEqual({ inTurn: ['D > E'], free: ['D/4.md > F/4.md (file)', 'D/5.md > F/5.md (file)'] });
	});

	test('a folder whose files went into one that is there: no folder has another name', () => {
		const disk = renamed(DIARY, (path) => (path.startsWith('Diary/') ? `Open/${path.slice(6)}` : path));
		const { inTurn, free } = found(DIARY, disk);
		expect(inTurn).toEqual(['Diary/2024 > Open/2024']);
		expect(free).toEqual(['Diary/1.md > Open/1.md (file)', 'Diary/2.md > Open/2.md (file)']);
	});

	test('half of a folder went, half stayed', () => {
		const disk = renamed(DIARY, (path) => (path === 'Diary/1.md' ? 'New/1.md' : path));
		expect(found(DIARY, disk)).toEqual({ inTurn: [], free: ['Diary/1.md > New/1.md (file)'] });
	});
});

describe('what a program leaves as it writes a file anew', () => {
	const known = vault('In/a.csv', 'In/b.md', 'In/stays.md');

	test('its backup is another file, and the one written anew is the file that was there', () => {
		const disk = [...renamed(known, (path) => (path === 'In/a.csv' ? 'In/a.csv.bak' : path)), { path: 'In/a.csv', size: 300, mtime: 9_000 }];
		expect(found(known, disk)).toEqual({ inTurn: [], free: [] });
		// Under another name it went, and something else has its place.
		const other = [...renamed(known, (path) => (path === 'In/a.csv' ? 'In/kept.csv' : path)), { path: 'In/a.csv', size: 300, mtime: 9_000 }];
		expect(found(known, other).free).toEqual(['In/a.csv > In/kept.csv (file)']);
		// Nothing is in its place: it was given that name.
		expect(found(known, renamed(known, (path) => (path === 'In/a.csv' ? 'In/a.csv.bak' : path))).free).toEqual(['In/a.csv > In/a.csv.bak (file)']);
	});

	test('a note is no other kind of file by another name, nor such a one a note', () => {
		expect(found(known, renamed(known, (path) => (path === 'In/b.md' ? 'In/b.txt' : path === 'In/a.csv' ? 'In/a.csv.old.md' : path)))).toEqual({ inTurn: [], free: [] });
	});
});

describe('what isn’t sure is left out', () => {
	test('nothing moved: edits, deletes and new files', () => {
		const disk = DIARY.filter((e) => e.path !== 'Diary/2.md').map((e) => (e.path === 'Diary/1.md' ? { ...e, size: 1 } : e));
		expect(found(DIARY, [...disk, { path: 'Diary/new.md', size: 3, mtime: 3 }])).toEqual({ inTurn: [], free: [] });
	});

	test('two alike, both renamed', () => {
		const known = [{ path: 'a.md', size: 9, mtime: 9 }, { path: 'b.md', size: 9, mtime: 9 }];
		expect(found(known, [{ ...known[0], path: 'c.md' }, { ...known[1], path: 'd.md' }])).toEqual({ inTurn: [], free: [] });
	});

	test('empty files, and what is hidden', () => {
		const known = [{ path: 'a.md', size: 0, mtime: 9 }, { path: '.obsidian/x.json', size: 9, mtime: 9 }];
		expect(found(known, [{ ...known[0], path: 'b.md' }, { ...known[1], path: '.obsidian/y.json' }])).toEqual({ inTurn: [], free: [] });
	});
});

test('another name: only a proposal, until the contents are the same', () => {
	const disk = renamed(DIARY, (path) => (path === 'Open/a.md' ? 'Open/z.md' : path));
	expect(maybeSame(DIARY, disk)).toEqual(new Map([['Open/a.md', 'Open/z.md']]));
	expect(found(DIARY, disk, new Map())).toEqual({ inTurn: [], free: [] });
	expect(found(DIARY, disk).free).toEqual(['Open/a.md > Open/z.md (file)']);
});

test('without times: only a proposal, until the contents are the same', () => {
	const disk = renamed(DIARY, folder('Diary', 'Journal')).map((e, i) => ({ ...e, mtime: 77_000 + i }));
	expect(found(DIARY, disk, new Map())).toEqual({ inTurn: [], free: [] });
	const maybe = maybeSame(DIARY, disk);
	expect(maybe.get('Diary/2024/3.md')).toBe('Journal/2024/3.md');
	expect(found(DIARY, disk, maybe)).toEqual({ inTurn: ['Diary > Journal'], free: [] });
});

test('twenty thousand files, five hundred folders with other names', () => {
	const known: File[] = [];
	for (let f = 0; f < 1000; f++) for (let i = 0; i < 20; i++) known.push({ path: `Area ${f % 20}/Folder ${f}/note ${i}.md`, size: 100 + i, mtime: f * 1000 + i });
	const disk = known.map((e) => ({ ...e, path: e.path.replace(/Folder (\d*[02468])\//, 'Other $1/') }));
	const from = performance.now();
	expect(movedUnseen(known, disk).inTurn).toHaveLength(500);
	expect(performance.now() - from).toBeLessThan(4000);
	const none = performance.now();
	expect(movedUnseen(known, known).inTurn).toHaveLength(0);
	expect(performance.now() - none).toBeLessThan(500);
});

describe('what a file holds is asked where its name, its size and its time could be another one’s', () => {
	/** What each file holds, by its path before and now: its name, unless it's given. */
	const looked = async (known: readonly File[], disk: readonly File[], held: Record<string, string | null> = {}) => {
		const reads: string[] = [];
		const [was, is] = [(path: string) => held[`was ${path}`] ?? nameOf(path), (path: string) => (path in held ? held[path] : nameOf(path))];
		const { same, not } = await foundAgain(known, disk, async (from, to) => (reads.push(`${from} > ${to}`), is(to) === null ? null : was(from) === is(to)));
		const { inTurn, free } = movedUnseen(known, disk, same, not);
		return { reads, moves: [...inTurn, ...free].map(said).sort() };
	};
	const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

	test('a renamed folder isn’t read through', async () => {
		const known = vault(...Array.from({ length: 5_000 }, (_, i) => `Old/${i % 50}/${i}.md`), 'Open/a.md');
		const { reads, moves } = await looked(known, renamed(known, folder('Old', 'New')));
		expect(moves).toEqual(['Old > New']);
		expect(reads.length).toBeLessThanOrEqual(100);
	});

	test('all of it is, once one of its files is another one', async () => {
		const known = vault(...Array.from({ length: 1_000 }, (_, i) => `Old/${i}.md`), 'Open/a.md');
		const others = Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`New/${i}.md`, i === 700 || i % 10 === 0 ? 'another' : `${i}.md`]));
		const { reads, moves } = await looked(known, renamed(known, folder('Old', 'New')), { ...others, 'New/701.md': 'another' });
		expect(reads).toContain('Old/701.md > New/701.md');
		expect(moves).toEqual(['Old > New']);
	});

	test('one that went by itself, and that is another one: it’s new, and nothing went', async () => {
		const known = vault('A/x.md', 'A/stays.md');
		const disk = renamed(known, (path) => (path === 'A/x.md' ? 'B/x.md' : path));
		expect((await looked(known, disk)).moves).toEqual(['A/x.md > B/x.md (file)']);
		expect((await looked(known, disk, { 'B/x.md': 'another' })).moves).toEqual([]);
		// One that can't be read is what its name, its size and its time say.
		expect((await looked(known, disk, { 'B/x.md': null })).moves).toEqual(['A/x.md > B/x.md (file)']);
	});

	test('a twin of a file that is still at its place, edited: each is the one it was', async () => {
		const known = [{ path: 'F/x.md', size: 9, mtime: 5 }, { path: 'C.md', size: 9, mtime: 5 }, { path: 'F/stays.md', size: 3, mtime: 1 }];
		const disk = [{ path: 'F/x.md', size: 20, mtime: 90 }, { path: 'G/x.md', size: 9, mtime: 5 }, known[2]];
		expect((await looked(known, disk, { 'G/x.md': 'C.md' })).moves).toEqual(['C.md > G/x.md (file)']);
		expect((await looked(known, disk, { 'G/x.md': 'x.md' })).moves).toEqual(['F/x.md > G/x.md (file)']);
		expect((await looked(known, disk, { 'G/x.md': 'another' })).moves).toEqual([]);
	});

	test('of many files with the time of others every doubtful one is read, wherever it is among them', async () => {
		const known = Array.from({ length: 1_000 }, (_, i) => ({ path: `Old/${i}.md`, size: 10 + (i >> 1), mtime: 0 }));
		const { reads } = await looked(known, renamed(known, folder('Old', 'New')));
		expect(reads).toHaveLength(1_000);
	});
});

describe('an older copy of a folder is there, and the folder isn’t', () => {
	const files = vault('Big/1.md', 'Big/2.md', 'Big/3.md', 'Big/In/4.md', 'Big/In/index.md', 'Open/a.md');
	const [big, open] = [files.slice(0, 5), files.slice(5)];

	test('none of it is the folder, however many are the same in it', () => {
		const copy = olderIn(big, 'Old', ['Big/2.md']);
		expect([...olderCopies(big, copy)].sort()).toEqual(copy.map((e) => e.path).sort());
		expect(found(files, [...open, ...copy])).toEqual({ inTurn: [], free: [] });
	});

	test('with older ones as long as those that are gone: once it’s known that they hold something else', async () => {
		const disk = [...open, ...olderIn(big, 'Old', ['Big/2.md'], 0)];
		const { same, not } = await foundAgain(files, disk, async (from) => from !== 'Big/2.md');
		expect([[...not], movedUnseen(files, disk, same, not)]).toEqual([[['Big/2.md', 'Old/Big/2.md']], { inTurn: [], free: [] }]);
	});

	test('what is newer in it was written in since, and one from the same two seconds came through an archive', () => {
		const moved = renamed(files, folder('Big', 'Large'));
		for (const by of [-1_900, 5_000]) {
			const disk = moved.map((e) => (e.path === 'Large/2.md' ? { ...e, size: e.size + 9, mtime: e.mtime + by } : e));
			expect([by, found(files, disk)]).toEqual([by, { inTurn: ['Big > Large'], free: [] }]);
		}
	});

	test('an older file with such a name in another folder says nothing of those that went elsewhere', () => {
		const disk = [...renamed(files, folder('Big', 'Large')), { path: 'Site/index.md', size: 7, mtime: 5 }].map((e) => (e.path === 'Large/In/index.md' ? { ...e, mtime: e.mtime + 9_000, size: 3 } : e));
		expect(found(files, disk)).toEqual({ inTurn: ['Big > Large'], free: [] });
	});

	test('in many folders with the same names, those of its own are looked at', () => {
		const pages = vault(...Array.from({ length: 200 }, (_, i) => `Site/${i}/index.md`));
		const copy = olderIn(pages, 'Old', pages.map((file) => file.path));
		expect(olderCopies(pages, copy).size).toBe(200);
	});
});
