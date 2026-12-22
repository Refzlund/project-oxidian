import { expect, test } from 'bun:test';
import { alikeTexts, holdsPartOf, likeness, missedMoves, sameNames, Words } from './missed-moves';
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

const is = (missing: string, now: string) => likeness(new Words(missing), new Words(now));
const LETTER = '# The letter\n\nWe meet on Tuesday at the old mill, and nobody but us knows why. Bring the red folder and the keys.\n\nAnna pays the first half in May. The rest follows once the roof is done, whatever the bank says by then.\n';
const OWN = 'Bread, cheese, two lamps for the hall, and a card for Ines, whose birthday is on the ninth. ';

test('a text is the missing one with an edit when at least half of the longer one is the same', () => {
	expect(is(LETTER, LETTER.replace('Tuesday', 'Friday'))).toBeGreaterThan(0.9);
	expect(is(LETTER, LETTER.slice(0, 160))).toBeGreaterThanOrEqual(0.5);
	expect(is(LETTER, OWN.repeat(3))).toBeNull();
	// The other way round too: grown to more than twice its length, it's in doubt, not the same.
	expect(is(LETTER, LETTER + OWN.repeat(4))).toBe('part');
});

test('a real part of a missing text is told from what any two files of a kind have in common', () => {
	const sentence = 'Bring the red folder and the keys. Anna pays the first half in May.';
	expect(is(LETTER, `${OWN.repeat(3)}${sentence} ${OWN}`)).toBe('part');
	expect(is(`${LETTER}${OWN.repeat(30)}`, `# Mine\n\nNothing else is in here. Anna pays the first half in May. The rest follows once the roof is done, whatever the bank says by then.\n`)).toBe('part');
	const head = "import { afterEach, expect, test } from 'bun:test';\nimport { join } from 'node:path';\n";
	expect(is(`${head}${LETTER.repeat(2)}`, `${head}${OWN.repeat(2)}`)).toBeNull();
	// Properties say little about what a note is, unless it has nothing else.
	expect(is('---\nPrivate: true\ntags: [a, b, c]\n---\nthe zebra list of the year\n', `---\nPrivate: true\ntags: [a, b, c]\n---\n${OWN.repeat(2)}`)).toBeNull();
	expect(is('---\npassword: horse battery\n---\n', `password: horse battery, and ${OWN}`)).toBe('part');
});

test('what the file it is an edit of had already is no part taken from another', () => {
	const shared = 'export function count(rows: Row[], kind: string): number { return rows.filter((row) => row.kind === kind).length }\n';
	const [other, was] = [`${shared}${OWN}`, `${shared}${LETTER}`].map((text) => new Words(text));
	const now = new Words(`${shared}${LETTER}Changed.\n`);
	expect([holdsPartOf(other, now), holdsPartOf(other, now, was)]).toEqual([true, false]);
	expect(holdsPartOf(other, new Words(`${shared}${LETTER}${OWN}`), was)).toBe(true);
});

test('very short texts are in doubt at most, and next to nothing tells nothing', () => {
	expect(is('the zebra\n', 'the zebra\n')).toBe('part');
	expect(is('pin 4711\n', `${OWN}pin 4711`)).toBe('part');
	expect([is('0\n', '0'), is('a b\n', 'a b\n'), is('', '')]).toEqual([null, null, null]);
	// Written without spaces.
	expect(is('明日の午後三時に古い橋で会いましょう', '明日の午後四時に古い橋で会いましょう')).toBeGreaterThan(0.5);
});
