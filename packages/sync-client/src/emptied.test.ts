import { describe, expect, test } from 'bun:test';
import { foldersOf, foldersThatCount, leftOut, mayBeEmptied, spread, staysBehind, takenAway, type Found } from './emptied';

/** `there`, `other` and `gone` files of a folder. */
const folder = (at: string, there: number, other: number, gone: number): [string, Found][] =>
	(['there', 'other', 'gone'] as const).flatMap((now, i) => Array.from({ length: [there, other, gone][i] }, (_, n): [string, Found] => [`${at ? `${at}/` : ''}${now} ${n}.md`, now]));
const of = (...folders: [string, Found][][]) => {
	const { vault, gone } = takenAway(new Map(folders.flat()));
	return [vault, gone.size];
};

test('the vault: all of it gone, however few files it had', () => {
	expect(of()).toEqual([false, 0]);
	for (const n of [1, 2, 19]) expect(of(folder('', 0, 0, n))).toEqual([true, n]);
	expect(of(folder('A', 0, 0, 2), folder('B/C', 0, 0, 1))).toEqual([true, 3]);
	expect(of(folder('', 1, 0, 4))).toEqual([false, 0]);
	expect(of(folder('', 3, 0, 0))).toEqual([false, 0]);
});

test('files made anew there meanwhile don’t say that the vault is there, unless they are as many as those missing', () => {
	expect(of(folder('', 0, 1, 4))).toEqual([true, 4]);
	expect(of(folder('', 0, 1, 1))).toEqual([false, 0]);
	expect(of(folder('', 0, 99, 3))).toEqual([false, 0]);
});

test('a folder: from five missing files on, with none left or one of eleven, also when they lie in folders within it', () => {
	const others = folder('Others', 50, 0, 1);
	expect(of(others, folder('A', 0, 0, 4))).toEqual([false, 0]);
	expect(of(others, folder('A', 0, 0, 5))).toEqual([false, 5]);
	expect(of(others, folder('A', 1, 0, 9))).toEqual([false, 0]);
	expect(of(others, folder('A', 1, 0, 10))).toEqual([false, 10]);
	expect(of(others, folder('A', 0, 5, 5))).toEqual([false, 0]);
	expect(of(others, folder('A/B', 0, 0, 3), folder('A/C', 0, 0, 2))).toEqual([false, 5]);
	expect(of(others, folder('A/B', 0, 0, 8), folder('A', 1, 0, 0))).toEqual([false, 8]);
});

test('which files stay when somebody’s own are taken away', () => {
	for (const path of ['.obsidian/app.json', '.obsidian/plugins/x/main.js', '.trash/Note.md', '.DS_Store', 'Notes/.DS_Store', 'Notes/desktop.ini', 'Thumbs.db']) expect([path, staysBehind(path)]).toEqual([path, true]);
	for (const path of ['Note.md', 'Notes/a.b.md', 'Notes/My desktop.ini.md', 'x/not.hidden/y.csv']) expect([path, staysBehind(path)]).toEqual([path, false]);
});

test('the folders a file is in, and those worth looking at', () => {
	expect(foldersOf('a.md')).toEqual(['']);
	expect(foldersOf('A/B/c.md')).toEqual(['', 'A', 'A/B']);
	expect([...foldersThatCount(['x.md', ...Array.from({ length: 5 }, (_, i) => `A/${i % 2}/${i}.md`)])]).toEqual([['', 6], ['A', 5]]);
	expect([...foldersThatCount([])]).toEqual([]);
});

test('the quick look lets a folder go exactly when the whole one couldn’t call it emptied any more, or once ten in a row are there', () => {
	for (const n of [1, 4, 5, 11, 12, 30, 40, 109]) {
		for (let there = 1; there <= n; there++) {
			const whole = takenAway(new Map([...folder('A', there, 0, n - there), ...folder('Others', 99, 0, 0)])).gone.size > 0;
			expect([n, there, mayBeEmptied(n, { there, gone: 1 })]).toEqual([n, there, whole]);
			expect([n, there, mayBeEmptied(n, { there, gone: 0 })]).toEqual([n, there, whole && there < 10]);
		}
		expect(mayBeEmptied(n, { there: 0, gone: 0 })).toBe(true);
	}
	expect([mayBeEmptied(5000, { there: 10, gone: 1 }), mayBeEmptied(5000, { there: 10, gone: 0 })]).toEqual([true, false]);
});

test('files are looked at in an order that is spread over all of them, each once, and over any folder among them', () => {
	for (const n of [0, 1, 2, 10, 60, 997, 5000]) {
		const all = Array.from({ length: n }, (_, i) => i);
		expect(new Set(spread(all)).size).toBe(n);
	}
	const order = spread(Array.from({ length: 5000 }, (_, i) => i));
	for (const [from, to] of [[0, 5000], [1200, 1500]]) {
		const first = order.filter((i) => i >= from && i < to).slice(0, 10);
		// (Where one of eleven is left, side by side as a delete that stopped leaves them, those are never the only ones met.)
		for (let left = from; left < to; left++) expect(first.filter((i) => i >= left && i < left + (to - from) / 11).length).toBeLessThan(5);
	}
});

describe('what a program left out as it wrote its files anew', () => {
	const at = (folder: string, n: number, from = 0) => Array.from({ length: n }, (_, i) => `${folder}/${from + i}.md`);

	test('is what is missing of a folder that most of is back in', () => {
		expect(leftOut(at('Site', 7), at('Site', 5, 7))).toEqual(at('Site', 5, 7));
		expect(leftOut(at('Site', 6), at('Site', 6, 6))).toEqual([]);
	});

	test('isn’t a folder that nothing is back in, whatever was written anew elsewhere', () => {
		expect(leftOut(at('Site', 40), at('Recipes', 5))).toEqual([]);
		expect(leftOut([...at('Site', 40), ...at('Big/One', 30)], [...at('Big/Two', 5), ...at('Site', 3, 40)])).toEqual(at('Site', 3, 40));
	});

	test('up to four in a folder are no emptied one: they go where most of all came back', () => {
		expect(leftOut(at('Site', 9), at('Recipes', 4))).toEqual(at('Recipes', 4));
		expect(leftOut(at('Site', 4), at('Recipes', 4))).toEqual([]);
	});
});
