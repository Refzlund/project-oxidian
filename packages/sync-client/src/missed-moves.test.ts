import { expect, test } from 'bun:test';
import { missedMoves } from './missed-moves';
import type { TreeRecord } from './tree';

const rec = (path: string, size: number, mtime: number, more: Partial<TreeRecord> = {}): TreeRecord => ({ path, fileId: path, kind: 'note', version: 1, hash: 'h', size, mtime, ...more });
const at = (path: string, size: number, mtime: number) => ({ path, size, mtime });
const paired = (gone: TreeRecord[], fresh: ReturnType<typeof at>[]) => missedMoves(gone, fresh).map((m) => `${m.rec.path} > ${m.to}`);

test('a file missing at one path and there at another, as it was, was moved', () => {
	expect(paired([rec('A/a.md', 5, 100), rec('A/b.md', 5, 200)], [at('B/a.md', 5, 100), at('B/renamed.md', 5, 200)])).toEqual(['A/a.md > B/a.md', 'A/b.md > B/renamed.md']);
});

test('another size or time is another file: a copy, or one changed since', () => {
	expect(paired([rec('a.md', 5, 100)], [at('b.md', 5, 101), at('c.md', 6, 100)])).toEqual([]);
});

test('files alike are told apart by name, and never guessed at', () => {
	const gone = [rec('A/x.txt', 5, 100), rec('A/y.txt', 5, 100), rec('A/z.txt', 5, 100)];
	expect(paired(gone, [at('B/y.txt', 5, 100), at('B/x.txt', 5, 100), at('B/other.txt', 5, 100)])).toEqual(['A/x.txt > B/x.txt', 'A/y.txt > B/y.txt', 'A/z.txt > B/other.txt']);
	expect(paired(gone.slice(0, 2), [at('B/1.txt', 5, 100), at('B/2.txt', 5, 100)])).toEqual([]);
	// One that went, and two that could be it.
	expect(paired(gone.slice(0, 1), [at('B/x.txt', 5, 100), at('C/x.txt', 5, 100)])).toEqual([]);
});

test('empty files and placeholders are left out', () => {
	expect(paired([rec('a.md', 0, 100), rec('b.md', 5, 100, { placeholder: { version: 1, hash: 'h', size: 9 } })], [at('c.md', 0, 100), at('d.md', 5, 100)])).toEqual([]);
});
