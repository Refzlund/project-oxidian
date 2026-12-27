import { describe, expect, test } from 'bun:test';
import type { FileFacts } from '@oxidian/protocol';
import {
	dependsOnTime,
	formulaValues,
	matchesLenient,
	matchesOrError,
	ofNewFiles,
	parseFilter,
	skippedLeaves,
	type FilterFile,
	type Result,
	type FilterAst,
	type FilterError
} from './index';

const facts: FileFacts = { properties: { Title: 'a' }, tags: [], links: [], embeds: [], hasCode: false };
const NOTE: FilterFile = { path: 'Calendar/Dinner.md', facts };

/** Far past what may be nested. */
const absurd = 100_000;
const wrapped = (depth: number, open: string, close: string, inside = 'true') => open.repeat(depth) + inside + close.repeat(depth);
/** Groups of one kind, one inside the other, each with one more part beside it. */
const groups = (kind: string, depth: number): unknown => {
	let filter: unknown = 'file.inFolder("Calendar")';
	for (let i = 0; i < depth; i++) filter = { [kind]: [filter, kind === 'and' ? 'true' : 'false'] };
	return filter;
};

/** Every way an expression goes deep: what it's written as, so many times, and how often it may be at most. */
const ways: [string, (count: number) => string, number][] = [
	['brackets', (count) => wrapped(count, '(', ')'), 999],
	['lists', (count) => `${wrapped(count, '[', ']')} == 1`, 499],
	['what is not', (count) => `${'!'.repeat(count)}true`, 999],
	['what is negative', (count) => `${'-'.repeat(count)}1 == 1`, 999],
	['one function in another', (count) => wrapped(count, 'if(true, ', ')'), 499],
	['one method in another', (count) => wrapped(count, '"a".contains(', ')', '"a"'), 499],
	// (Six steps each time: the bracket, and what stands right of each of five operators.)
	['every operator in a bracket of the one before', (count) => `${'0 || 1 && 0 == 1 < 0 + ('.repeat(count)}1${')'.repeat(count)}`, 166]
];

/** Every way an expression goes on without anything in it being inside anything else, and what each comes to for the note. */
const rows: [string, (count: number) => string, boolean][] = [
	['||, the last of them true', (count) => `${'file.inFolder("Lists") || '.repeat(count)}file.inFolder("Calendar")`, true],
	['||, none of them true', (count) => `${'file.inFolder("Lists") || '.repeat(count)}false`, false],
	['&&, the last of them false', (count) => `${'file.inFolder("Calendar") && '.repeat(count)}false`, false],
	['&& and ||', (count) => `${'false || true && '.repeat(count)}true`, true],
	['+ and -', (count) => `1${' + 1 - 1'.repeat(count)} == 1`, true],
	['==', (count) => `true${' == true'.repeat(count)}`, true],
	['methods', (count) => `note.Title${'.lower()'.repeat(count)} == "a"`, true]
];
/** As many as were always read. */
const flat = 15_000;

const read = (filter: unknown, use: 'rule' | 'subscription' | 'lenient'): Result<FilterAst, FilterError> =>
	use === 'lenient' ? parseFilter(filter, 'subscription', { lenient: true }) : parseFilter(filter, use);

/** Why a filter can't be used, or null when it can. */
const refusal = (filter: unknown, use: Parameters<typeof read>[1]): string | null => {
	const parsed = read(filter, use);
	return parsed.ok ? null : parsed.error.error;
};

describe('an expression nested too deep', () => {
	for (const [way, written, most] of ways) {
		test(`${way}: as deep as may be is worked out, one more cannot be read`, () => {
			for (const use of ['rule', 'subscription'] as const) {
				const deepest = read(written(most), use);
				if (!deepest.ok) throw new Error(`${use}: ${deepest.error.error}`);
				expect(matchesOrError(deepest.value, NOTE).ok).toBe(true);
				for (const count of [most + 1, absurd]) expect(refusal(written(count), use)).toBe('an expression nested too deep');
			}
		});

		test(`${way}, in a filter that follows a view: the part is skipped, and the rest is kept`, () => {
			const leaf = (count: number) => ({ and: ['file.inFolder("Calendar")', written(count)] });
			const at = (count: number, path: string) => {
				const filter = read(leaf(count), 'lenient');
				if (!filter.ok) throw new Error(filter.error.error);
				expect(dependsOnTime(filter.value)).toBe(false);
				return { skipped: skippedLeaves(filter.value).length, ...matchesLenient(filter.value, { ...NOTE, path }) };
			};
			expect(at(most, NOTE.path)).toMatchObject({ skipped: 0, thrown: [] });
			for (const count of [most + 1, 20_000]) {
				expect(at(count, NOTE.path)).toEqual({ skipped: 1, value: true, thrown: [] });
				expect(at(count, 'Lists/Dinner.md').value).toBe(false);
			}
		});
	}

	test('in a formula: it has no value the server can be sure of', () => {
		const formulas = { Fine: wrapped(400, 'if(true, ', ')', '7'), Deep: wrapped(absurd, 'if(true, ', ')', '7') };
		expect(formulaValues(['Fine', 'Deep'], NOTE, { formulas })).toEqual({ values: { Fine: 7, Deep: null }, unsure: ['Deep'] });
	});

	test("many of anything side by side is none too deep: a list's items, a function's values, a name of many parts", () => {
		const wide = [`[${'"a", '.repeat(absurd)}"b"].contains("b")`, `"b".containsAny(${'"a", '.repeat(5000)}"b")`, `note${'.Title'.repeat(absurd)} == "a" || true`];
		for (const leaf of wide) {
			const filter = read({ or: [leaf] }, 'rule');
			expect(filter.ok && matchesOrError(filter.value, NOTE).ok).toBe(true);
		}
		expect(read({ or: Array.from({ length: absurd }, () => 'true') }, 'rule').ok).toBe(true);
	});
});

describe('a long row in one text is no nesting', () => {
	for (const [what, written, matches] of rows) {
		test(`${what}: read and worked out, in a rule, a subscription and a view's filter`, () => {
			for (const count of [3, 1001, flat]) {
				for (const use of ['rule', 'subscription'] as const) {
					const filter = read({ and: [written(count)] }, use);
					if (!filter.ok) throw new Error(`${use}: ${filter.error.error}`);
					expect(matchesOrError(filter.value, NOTE)).toEqual({ ok: true, value: matches });
					expect(dependsOnTime(filter.value)).toBe(false);
				}
				const view = read({ and: [written(count)] }, 'lenient');
				if (!view.ok) throw new Error(view.error.error);
				expect(skippedLeaves(view.value)).toEqual([]);
				expect(dependsOnTime(view.value)).toBe(false);
				// (Of a very long one a file's work runs out, and it's then counted every way: as it always was.)
				if (count < 10_000) expect(matchesLenient(view.value, NOTE)).toEqual({ value: matches, thrown: [] });
				else expect(matchesLenient(view.value, NOTE).value || !matches).toBe(true);
			}
		});
	}

	test('what may stand in one is looked for in all of it: today, a name a rule may not use', () => {
		const row = (first: string, last: string) => `${first}${' || false'.repeat(flat)} || ${last}`;
		for (const leaf of [row('Start > today()', 'false'), row('false', 'Start > today()')]) {
			for (const use of ['subscription', 'lenient'] as const) {
				const filter = read({ and: [leaf] }, use);
				expect(filter.ok && dependsOnTime(filter.value)).toBe(true);
			}
			expect(refusal(leaf, 'rule')).toBe('a sharing rule cannot depend on the date');
		}
		expect(refusal(row('this.a', 'nothing()'), 'rule')).toBe('a sharing rule can only look at the file itself, not "this"');
	});

	test('a rule of one says of a new file what each of its parts does', () => {
		const says = (leaf: string, folder: string, content?: 'any') => {
			const filter = read({ and: [leaf] }, 'rule');
			if (!filter.ok) throw new Error(filter.error.error);
			return ofNewFiles(filter.value, { in: folder }, content);
		};
		const folders = Array.from({ length: flat }, (_, i) => `file.inFolder("Shared ${i}")`);
		for (const [folder, yes] of [['Shared 0', true], [`Shared ${flat - 1}/Deeper`, true], ['Shared', false]] as const) {
			expect(says(folders.join(' || '), folder, 'any')).toEqual({ yes, no: !yes });
			expect(says(folders.map((part) => `!${part}`).join(' && '), folder, 'any')).toEqual({ yes: !yes, no: yes });
		}
		expect(says(`${folders.join(' || ')} || file.name == "a"`, 'Work')).toEqual({ yes: true, no: true });
		expect(says(`Title${'.lower()'.repeat(flat)} == "a"`, 'Work')).toEqual({ yes: false, no: true });
	});

	test("in a base's formula it has its value", () => {
		const formulas = { Sum: `1${' + 1'.repeat(flat)}`, Text: `note.Title${'.lower()'.repeat(1001)}` };
		expect(formulaValues(['Sum', 'Text'], NOTE, { formulas })).toEqual({ values: { Sum: flat + 1, Text: 'a' }, unsure: [] });
	});
});

describe("a base's formulas that read one another", () => {
	/** So many formulas, each reading the next one in other letter case; `looked` counts how often all of them are gone through. */
	const row = (count: number) => {
		const texts = Object.fromEntries(Array.from({ length: count + 1 }, (_, i) => [`Step ${i}`, i === count ? '1' : `formula["step ${i + 1}"] + 1`]));
		const looked = { times: 0 };
		const formulas = new Proxy(texts, {
			ownKeys(all) {
				looked.times++;
				return Reflect.ownKeys(all);
			}
		});
		return { formulas, looked };
	};

	test('all of them are looked through once, however many read another and for however many files', () => {
		const { formulas, looked } = row(100);
		for (let i = 0; i < 5; i++) expect(formulaValues(['step 0'], NOTE, { formulas })).toEqual({ values: { 'step 0': 101 }, unsure: [] });
		expect(looked.times).toBe(1);
	});

	test('a row of them longer than can be followed has no value the server can be sure of, and fails nothing else', () => {
		const longer = 20_000;
		const { formulas } = row(longer);
		const last = `step ${longer}`;
		expect(formulaValues(['step 0', last], NOTE, { formulas })).toEqual({ values: { 'step 0': null, [last]: 1 }, unsure: ['step 0'] });
	});

	test('of two names that differ in letter case only, the one written so is read, and else the first', () => {
		const formulas = { Cost: '1', cost: '2' };
		expect(formulaValues(['Cost', 'cost', 'COST'], NOTE, { formulas }).values).toEqual({ Cost: 1, cost: 2, COST: 1 });
	});
});

describe('a filter of groups nested too deep', () => {
	for (const kind of ['and', 'or', 'not']) {
		test(`${kind}: as deep as may be is worked out, deeper is refused with a word why`, () => {
			for (const use of ['rule', 'subscription', 'lenient'] as const) {
				const deepest = read(groups(kind, 500), use);
				if (!deepest.ok) throw new Error(`${use}: ${deepest.error.error}`);
				expect(dependsOnTime(deepest.value)).toBe(false);
				if (use === 'lenient') expect([skippedLeaves(deepest.value), matchesLenient(deepest.value, NOTE).thrown]).toEqual([[], []]);
				else {
					expect(matchesOrError(deepest.value, NOTE)).toEqual({ ok: true, value: true });
					expect(ofNewFiles(deepest.value, { in: 'Calendar' }).yes).toBe(true);
				}
				for (const depth of [501, 3000, absurd]) expect(refusal(groups(kind, depth), use)).toBe('a filter nested too deep');
			}
		});
	}

	test('and so is one whose deep part is no group at all', () => {
		expect(refusal({ and: [groups('some', absurd)] }, 'lenient')).toBe('a filter nested too deep');
	});
});
