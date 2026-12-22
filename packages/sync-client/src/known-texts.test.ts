import { expect, test } from 'bun:test';
import { KnownTexts } from './known-texts';

/** What one text has to do with one that is known; `before`: what it's an edit of. */
const is = (missing: string, now: string, before?: string) => {
	const known = new KnownTexts();
	known.add('it', missing);
	return known.like(now, before).get('it') ?? null;
};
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
	const [other, was] = [`${shared}${OWN}`, `${shared}${LETTER}`];
	expect([is(other, `${was}Changed.\n`), is(other, `${was}Changed.\n`, was)]).toEqual(['part', null]);
	expect(is(other, `${was}${OWN}`, was)).toBe('part');
});

test('very short texts are in doubt at most, and next to nothing tells nothing', () => {
	expect(is('the zebra\n', 'the zebra\n')).toBe('part');
	expect(is('pin 4711\n', `${OWN}pin 4711`)).toBe('part');
	expect([is('0\n', '0'), is('a b\n', 'a b\n'), is('', '')]).toEqual([null, null, null]);
	// Written without spaces.
	expect(is('明日の午後三時に古い橋で会いましょう', '明日の午後四時に古い橋で会いましょう')).toBeGreaterThan(0.5);
});

test('of many, each is told by itself: the last text with a key counts, and one let go of doesn’t', () => {
	const known = new KnownTexts();
	known.add('letter', LETTER);
	known.add('own', OWN.repeat(3));
	known.add('both', `${LETTER}${OWN.repeat(3)}`);
	const like = known.like(`${LETTER}Changed.`);
	expect([...like.keys()].sort()).toEqual(['both', 'letter']);
	expect(like.get('letter')).toBeGreaterThan(0.9);
	expect(like.get('both')).toBe('part');

	known.add('letter', 'Something else is in it by now, about a boat.');
	known.drop('both');
	expect(known.like(LETTER).size).toBe(0);
	expect(known.like('Something else is in it by now, about a boat and a horse.').get('letter')).toBeGreaterThan(0.5);
	expect(known.dropped).toBe(2);
});

test('many beside many take about as long as reading them', () => {
	const page = (n: number) => `# Page ${n}\n\n${Array.from({ length: 300 }, (_, i) => `w${((n + 1) * 7919 * (i + 1)) % 20011}`).join(' ')} ${'and of the '.repeat(20)}`;
	const known = new KnownTexts();
	const began = performance.now();
	for (let i = 0; i < 600; i++) known.add(`${i}`, page(i));
	for (let i = 600; i < 1200; i++) known.like(page(i));
	// (About a second. Compared two and two it was over a minute.)
	expect(performance.now() - began).toBeLessThan(15_000);
}, 60_000);
