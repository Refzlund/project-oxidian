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
	['one function in another', (count) => wrapped(count, 'if(true, ', ')'), 500],
	['one method in another', (count) => wrapped(count, '"a".contains(', ')', '"a"'), 500],
	['a row of ||', (count) => `true${' || true'.repeat(count)}`, 1000],
	['a row of +', (count) => `1${' + 1'.repeat(count)} > 0`, 999],
	['a row of methods', (count) => `"a"${'.lower()'.repeat(count)} == "a"`, 999]
];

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
			for (const count of [most + 1, absurd]) {
				expect(at(count, NOTE.path)).toEqual({ skipped: 1, value: true, thrown: [] });
				expect(at(count, 'Lists/Dinner.md').value).toBe(false);
			}
		});
	}

	test('in a formula: it has no value the server can be sure of', () => {
		const formulas = { Fine: wrapped(400, 'if(true, ', ')', '7'), Deep: wrapped(absurd, 'if(true, ', ')', '7'), Row: `1${' + 1'.repeat(absurd)}` };
		expect(formulaValues(['Fine', 'Deep', 'Row'], NOTE, { formulas })).toEqual({ values: { Fine: 7, Deep: null, Row: null }, unsure: ['Deep', 'Row'] });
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
