import { expect, test } from 'bun:test';
import { alikeTexts, elsewhere, missedMoves, sameNames, stillHolds } from './missed-moves';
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

test('by name: one of each may be the same, several are told as what they may be', () => {
	const named = (gone: string[], fresh: string[]) => sameNames(gone.map((p) => rec(p, 5, 100)), fresh.map((p) => at(p, 6, 200))).map(({ rec: r, places, alone }) => [r.path, places, alone]);
	expect(named(['A/a.md', 'A/b.md'], ['B/a.md', 'B/c.md'])).toEqual([['A/a.md', ['B/a.md'], true]]);
	expect(named(['A/n.md', 'B/n.md'], ['C/n.md'])).toEqual([['A/n.md', ['C/n.md'], false], ['B/n.md', ['C/n.md'], false]]);
	expect(named(['A/n.md'], ['C/n.md', 'n.md'])).toEqual([['A/n.md', ['C/n.md', 'n.md'], false]]);
});

test('missing files that are elsewhere now, counted: by size and time first, then by name, and each new file for one of them only', () => {
	const gone = [rec('A/x.md', 5, 100), rec('A/y.md', 5, 100), rec('A/z.md', 5, 100), rec('A/empty.md', 0, 7)];
	expect([...elsewhere(gone, [at('B/1.md', 5, 100), at('B/2.md', 5, 100), at('B/empty.md', 0, 9)])]).toEqual(['A/x.md', 'A/y.md', 'A/empty.md']);
	expect([...elsewhere(gone, [at('B/z.md', 6, 200), at('B/x.md', 5, 100)])]).toEqual(['A/x.md', 'A/z.md']);
	expect([...elsewhere([rec('A/n.md', 5, 1), rec('B/n.md', 5, 1)], [at('C/n.md', 6, 2)])]).toEqual(['A/n.md']);
	expect([...elsewhere(gone, [at('B/other.md', 6, 100)])]).toEqual([]);
	expect([...elsewhere([], [at('B/other.md', 6, 100)])]).toEqual([]);
});

test('a text changed, made longer or cut down is alike; one that only shares words isn’t', () => {
	const plan = '# Plan\n\nWe move the shop to the new street in May. Anna asks the bank, and Bo finds the van.\n';
	expect(alikeTexts(plan, plan.replace('May', 'June').replace('Bo', 'Carl'))).toBe(true);
	expect(alikeTexts(plan, `${plan}\n${'More was written after that. '.repeat(40)}`)).toBe(true);
	expect(alikeTexts(plan, '# Plan\n\nWe move the shop to the new street in May.\n')).toBe(true);
	expect(alikeTexts('a\n', 'a, and more\n')).toBe(true);
	expect(alikeTexts('', '')).toBe(true);
	expect(alikeTexts(plan, '# Plan\n\nThe van is for the bank. In May we find the street, and Anna the shop; Bo asks to move new.\n')).toBe(false);
	expect(alikeTexts('# Index\n\n- one\n- two\n', '# Reading list\n\nBooks to get.\n')).toBe(false);
	expect(alikeTexts('', 'something\n')).toBe(false);
	// (The same word again and again isn't found again and again.)
	expect(alikeTexts('yes yes yes yes yes yes', 'yes yes no maybe later then')).toBe(false);
});

test('a file still holds what it did while half of that is in it, however much was added', () => {
	const plan = '# Plan\n\nWe move the shop to the new street in May. Anna asks the bank, and Bo finds the van.\n';
	expect(stillHolds(plan, `${plan}${'More was written after that. '.repeat(40)}`)).toBe(true);
	expect(stillHolds(plan, plan.replace('May', 'June').replace('Bo', 'Carl'))).toBe(true);
	expect(stillHolds(plan, '# Plan\n')).toBe(false);
	expect(stillHolds(plan, 'Moved to plans/shop.md\n')).toBe(false);
	expect([stillHolds(plan, ''), stillHolds('', plan)]).toEqual([false, true]);
});
