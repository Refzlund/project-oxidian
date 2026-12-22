import { expect, test } from 'bun:test';
import type { DiskEntry } from './disk';
import { changesBetween, lookOf, nextLookIn, type Changes } from './looks';

/** A look: files as `path: [number, size, time]`, folders as `path: number`. */
const look = (files: Record<string, [ino: number, size: number, mtime: number]>, folders: Record<string, number> = {}) =>
	lookOf(
		Object.entries(files).map(([path, [ino, size, mtime]]): DiskEntry => ({ path, ino, size, mtime })),
		new Map(Object.entries(folders))
	);
const nothing: Changes = { folders: [], files: [], changed: [], deleted: [] };

test('made, changed, deleted, and nothing at all', () => {
	const before = look({ 'a.md': [1, 1, 1], 'b.md': [2, 1, 1], 'c.md': [3, 1, 1] });
	expect(changesBetween(before, before)).toEqual(nothing);
	expect(changesBetween(before, look({ 'a.md': [1, 2, 1], 'b.md': [9, 1, 2], 'd.md': [4, 1, 1] }))).toEqual({ ...nothing, changed: ['d.md', 'a.md', 'b.md'], deleted: ['c.md'] });
});

test('a moved file is told as one, and a new file on a deleted one\'s number isn\'t', () => {
	const before = look({ 'a.md': [1, 5, 7] });
	expect(changesBetween(before, look({ 'x/b.md': [1, 5, 7] }))).toEqual({ ...nothing, files: [{ from: 'a.md', to: 'x/b.md' }] });
	// Disks use a number again at once.
	expect(changesBetween(before, look({ 'x/b.md': [1, 5, 8] }))).toEqual({ ...nothing, changed: ['x/b.md'], deleted: ['a.md'] });
	// Some disks give none.
	expect(changesBetween(look({ 'a.md': [0, 5, 7] }), look({ 'b.md': [0, 5, 7] }))).toEqual({ ...nothing, changed: ['b.md'], deleted: ['a.md'] });
	// Moved over another file: that one changed.
	expect(changesBetween(look({ 'a.md': [1, 5, 7], 'b.md': [2, 1, 1] }), look({ 'b.md': [1, 5, 7] }))).toEqual({ ...nothing, changed: ['b.md'], deleted: ['a.md'] });
});

test('a folder moved whole is one move, with what changed in it since', () => {
	const before = look({ 'P/a.md': [1, 1, 1], 'P/q/b.md': [2, 1, 1], 'c.md': [3, 1, 1] }, { P: 10, 'P/q': 11 });
	const after = look({ 'R/a.md': [1, 1, 1], 'R/q/b.md': [2, 9, 9], 'R/new.md': [4, 1, 1], 'c.md': [3, 1, 1] }, { R: 10, 'R/q': 11 });
	expect(changesBetween(before, after)).toEqual({ ...nothing, folders: [{ from: 'P', to: 'R' }], changed: ['R/q/b.md', 'R/new.md'] });
	// One of its files was deleted too: told file by file.
	const less = look({ 'R/a.md': [1, 1, 1] }, { R: 10, 'R/q': 11 });
	expect(changesBetween(before, less)).toMatchObject({ folders: [], files: [{ from: 'P/a.md', to: 'R/a.md' }], deleted: ['P/q/b.md', 'c.md'] });
	// Another folder on its number.
	expect(changesBetween(before, look({ 'R/a.md': [8, 1, 1], 'c.md': [3, 1, 1] }, { R: 10 }))).toMatchObject({ folders: [], files: [], deleted: ['P/a.md', 'P/q/b.md'] });
});

test('what sync itself did isn\'t a change', () => {
	const own = new Map([['came.md', 'here'], ['went.md', 'gone']]);
	const isOwn = (path: string, now: object | null) => own.get(path) === (now ? 'here' : 'gone');
	expect(changesBetween(look({ 'went.md': [1, 1, 1], 'mine.md': [2, 1, 1] }), look({ 'came.md': [3, 1, 1] }), isOwn)).toEqual({ ...nothing, deleted: ['mine.md'] });
});

test('a large folder is looked at less often', () => {
	expect([1, 100, 1_000, 60_000].map(nextLookIn)).toEqual([1_000, 2_000, 20_000, 30_000]);
});
