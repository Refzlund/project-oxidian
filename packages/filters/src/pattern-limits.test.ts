import { describe, expect, test } from 'bun:test';
import type { FileFacts } from '@oxidian/protocol';
import { formulaValues, matchesLenient, parseFilter, patternTooLarge, skippedLeaves, type FilterAst, type FilterFile } from './index';

/** `a` in so many groups, one inside the other. */
const nested = (depth: number, open = '(', close = ')') => `${open.repeat(depth)}a${close.repeat(depth)}`;
/** More than may be nested: side by side, or written as text, it's none too many. */
const many = 120;
/** A regular expression so many characters long, with nothing in it that's nested or that costs anything. */
const long = (length: number) => 'a'.repeat(length);

const facts: FileFacts = { properties: { Title: 'a' }, tags: [], links: [], embeds: [], hasCode: false };
const NOTE: FilterFile = { path: 'Calendar/Dinner.md', facts };

/** A filter as an Obsidian view's is read. */
const lenient = (filter: unknown): FilterAst => {
	const parsed = parseFilter(filter, 'subscription', { lenient: true });
	if (!parsed.ok) throw new Error(parsed.error.error);
	return parsed.value;
};
/** What a leaf comes to for a note: whether it matches, and whether it was skipped as one that can't be read. */
const answer = (leaf: string) => {
	const ast = lenient(leaf);
	return { value: matchesLenient(ast, NOTE).value, skipped: skippedLeaves(ast) };
};

describe('a regular expression whose groups are nested too deep', () => {
	test('100 is read, 101 is not, whatever kind the groups are', () => {
		for (const open of ['(', '(?:', '(?=', '(?<!']) {
			expect([100, 101].map((depth) => patternTooLarge(nested(depth, open)))).toEqual([false, true]);
		}
	});

	test('what counts is one inside the other: groups side by side, escaped brackets and those in a class do not', () => {
		const read = ['(a)'.repeat(many), '\\('.repeat(many), `[${'('.repeat(many)}]`, `[\\]${'('.repeat(many)}]`, `[[${'('.repeat(many)}]`, `(${'(b)'.repeat(many)})`];
		expect(read.map((pattern) => patternTooLarge(pattern))).toEqual(read.map(() => false));
		// (An escaped `[` opens no class, an escaped backslash escapes nothing, and a class ends at its `]`.)
		const refused = [`\\[${nested(101)}`, `\\\\${nested(101)}`, `[(\\\\]${nested(101)}`, `[)]${nested(101)}`, `${'(\\)[)]'.repeat(101)}${')'.repeat(101)}`];
		expect(refused.map((pattern) => patternTooLarge(pattern))).toEqual(refused.map(() => true));
	});

	test('with the v flag classes nest as groups do, and only then', () => {
		expect([100, 101].map((depth) => patternTooLarge(nested(depth, '[', ']'), 'v'))).toEqual([false, true]);
		expect(patternTooLarge(nested(101, '[', ']'), 'u')).toBe(false);
		expect(patternTooLarge('[[a][b]]'.repeat(many), 'v')).toBe(false);
		// (A class ends where it ends: groups after one, and one within groups.)
		expect([98, 99].map((depth) => patternTooLarge(`[[a]]${nested(depth)}`.replace('a)', '[[a]])'), 'v'))).toEqual([false, true]);
	});
});

describe('a regular expression that is too long', () => {
	test('1000 characters are read, 1001 are not, whatever they are', () => {
		const kinds = ['a|', 'a', '[ab]', 'a?', '(a)', '(?=a)', '\\b', 'a{9}', '\\p{L}'];
		for (const kind of kinds) {
			const at = (length: number) => kind.repeat(length).slice(0, length);
			expect([kind, patternTooLarge(at(1000), 'u'), patternTooLarge(at(1001), 'u')]).toEqual([kind, false, true]);
		}
	});

	test('how often a part repeats does not make it long: such a one is read, and never run', () => {
		for (const pattern of ['(?:a{1000}){1000}', '(?:(?:a{99}){99}){99}', '(?:a?){1000000}']) {
			const leaf = `/${pattern}/.matches(note.Title)`;
			expect(patternTooLarge(pattern)).toBe(false);
			expect(skippedLeaves(lenient(leaf))).toEqual([]);
			expect(matchesLenient(lenient(leaf), NOTE)).toEqual({ value: true, thrown: [leaf] });
		}
	});
});

describe('a filter with such a regular expression', () => {
	const uses = (pattern: string, flags = '') => [
		`/${pattern}/${flags}.matches(note.Title)`,
		`note.Title.replace(/${pattern}/${flags}, "b") == "b"`,
		`note.Title.split(/${pattern}/${flags}).length > 0`,
		`/${pattern}/${flags} == note.Title`
	];

	test('is read as every other one that cannot be: its part is skipped, and counts as true and as false', () => {
		for (const leaf of uses(nested(100)).slice(0, 3)) expect(answer(leaf)).toEqual({ value: true, skipped: [] });
		for (const leaf of uses(long(1000)).slice(0, 3)) expect(answer(leaf).skipped).toEqual([]);
		for (const leaf of [...uses(nested(101)), ...uses(nested(101), 'i'), ...uses(nested(101, '[', ']'), 'v'), ...uses(long(1001)), ...uses('(')]) {
			expect(answer(leaf)).toEqual({ value: true, skipped: [leaf] });
			// (True or false: neither it nor its opposite keeps the note out.)
			expect(answer(`!(${leaf})`)).toEqual({ value: true, skipped: [`!(${leaf})`] });
		}
	});

	test('keeps the rest of the filter', () => {
		for (const pattern of [nested(101), long(1001)]) {
			const [leaf] = uses(pattern);
			const matches = (folder: string) => matchesLenient(lenient({ and: [`file.inFolder("${folder}")`, leaf] }), NOTE).value;
			expect(['Calendar', 'Lists'].map(matches)).toEqual([true, false]);
		}
	});

	test('is none a sharing rule can be written with, however deep: those have no regular expressions', () => {
		for (const pattern of ['a', nested(100), nested(101), long(1001)]) {
			for (const leaf of uses(pattern)) expect(parseFilter(leaf, 'rule').ok).toBe(false);
		}
	});

	test('put together otherwise than by reading a filter, is not run either', () => {
		const ast = (pattern: string): FilterAst => ({
			bases: { k: 'call', name: 'matches', subject: { k: 'regex', pattern, flags: '' }, args: [{ k: 'lit', v: 'b' }] },
			source: 'made'
		});
		for (const pattern of [nested(100), long(1000)]) expect(matchesLenient(ast(pattern), NOTE)).toEqual({ value: false, thrown: [] });
		for (const pattern of [nested(101), long(1001)]) expect(matchesLenient(ast(pattern), NOTE)).toEqual({ value: true, thrown: ['made'] });
	});
});

describe('all the regular expressions of a filter', () => {
	/** So many parts, each with a regular expression of its own. */
	const parts = (count: number, length: number, flags = '', what = 'a') => Array.from({ length: count }, (_, i) => `/${`${String(i).padStart(3, '0')} `.padEnd(length, what)}/${flags}.matches(note.Title)`);
	const read = (count: number, length: number, flags?: string, what?: string) => count - skippedLeaves(lenient({ or: parts(count, length, flags, what) })).length;

	test('take 10,000 characters together: the parts past that are skipped, and the rest is kept', () => {
		expect([read(200, 50), read(201, 50), read(10, 1000), read(400, 1000)]).toEqual([200, 200, 10, 10]);
		// (One that finds no room leaves it to those after it; and each filter has its own.)
		expect(skippedLeaves(lenient({ or: [...parts(9, 1000), ...parts(3, 900), ...parts(1, 100)] })).length).toBe(2);
		expect(read(200, 50)).toBe(200);
	});

	test('of which one that is made of every character there is takes more', () => {
		expect([read(300, 10, 'u'), read(300, 10, 'u', '\\W'), read(300, 10, '', '\\W')]).toEqual([300, 62, 300]);
	});

	test('are each made ready to run once, for however many files', () => {
		const made: string[] = [];
		const Real = globalThis.RegExp;
		globalThis.RegExp = new Proxy(Real, {
			construct(target, args: [string, string]) {
				made.push(String(args[0]));
				return Reflect.construct(target, args);
			}
		});
		try {
			const filter = lenient('/^a$/.matches(note.Title) && note.Title.replace(/a/g, "b") == "b"');
			const formulas = { Is: '/^[a]$/.matches(note.Title)' };
			for (let i = 0; i < 5; i++) {
				expect(matchesLenient(filter, NOTE)).toEqual({ value: true, thrown: [] });
				expect(formulaValues(['Is'], NOTE, { formulas }).values).toEqual({ Is: true });
			}
		} finally {
			globalThis.RegExp = Real;
		}
		expect([...made].sort()).toEqual(['^[a]$', '^a$', 'a']);
	});

	test("so do those of a base's formulas", () => {
		const formulas = Object.fromEntries(parts(12, 1000).map((text, i) => [`F${i}`, text]));
		expect(formulaValues(Object.keys(formulas), NOTE, { formulas }).unsure).toEqual(['F10', 'F11']);
	});
});

test("a base's formula with such a regular expression has no value the server can be sure of", () => {
	const formulas = { Read: `/${nested(100)}/.matches(note.Title)`, Deep: `/${nested(101)}/.matches(note.Title)`, Long: `/${long(1001)}/.matches(note.Title)`, Over: 'formula.Deep' };
	expect(formulaValues(['Read', 'Deep', 'Long', 'Over'], NOTE, { formulas })).toEqual({ values: { Read: true, Deep: null, Long: null, Over: null }, unsure: ['Deep', 'Long', 'Over'] });
	expect(matchesLenient(lenient('formula.Deep'), NOTE, { formulas })).toEqual({ value: true, thrown: ['formula.Deep'] });
});
