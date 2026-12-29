import { expect, test } from 'bun:test';
import { DEEPEST_JSON, flatFields, nestedTooDeep } from './json-depth';

const lists = (steps: number) => '['.repeat(steps) + ']'.repeat(steps);
/** Objects and lists by turns. */
const both = (steps: number) => '{"a":['.repeat(steps / 2) + ']}'.repeat(steps / 2);

test('lists and objects in one another count, to the very step (mutants: one kind only; one step more or less)', () => {
	for (const nested of [lists, both]) {
		expect(nestedTooDeep(nested(DEEPEST_JSON))).toBe(false);
		expect(nestedTooDeep(nested(DEEPEST_JSON + 2))).toBe(true);
	}
	expect(nestedTooDeep(lists(DEEPEST_JSON + 1))).toBe(true);
	expect(nestedTooDeep(`[${'1,'.repeat(5000)}${lists(DEEPEST_JSON)}]`)).toBe(true);
});

// (mutant: a limit of 3000) Only this says that it can't be raised at will: the tests run on Bun, which goes down far deeper.
test('the limit stays where every program that has what was read can still copy and write it: Node, and what is built on its engine, gives up between about 1800 and 4000 steps down', () => {
	for (const nested of [lists, both]) expect(nestedTooDeep(nested(1800))).toBe(true);
});

test('those beside one another don’t (mutant: never counted back up)', () => {
	expect(nestedTooDeep(JSON.stringify(Array.from({ length: 5000 }, () => [{ a: [] }, {}])))).toBe(false);
});

test('brackets in a text are only text, whatever quotes and backslashes it has', () => {
	const many = '[{'.repeat(DEEPEST_JSON);
	for (const text of [many, `"${many}`, `\\"${many}`, `${many}\\`, `\\\\"${many}\\"`]) {
		expect(nestedTooDeep(JSON.stringify({ [text]: text }))).toBe(false);
		expect(nestedTooDeep(`[${JSON.stringify(text)},${lists(DEEPEST_JSON)}]`)).toBe(true);
	}
	// (Cut short, it is no JSON, and is refused as that.)
	expect(nestedTooDeep(`["${many}`)).toBe(false);
});

test('of a line nested too deep, the fields that aren’t nested count', () => {
	expect(flatFields(`{"a":1,"b":null,"c":[1,2],"d":{"e":"f"},"g":[[]],"h":{"i":{}},"j":${lists(5000)}}`)).toEqual({ a: 1, b: null, c: [1, 2], d: { e: 'f' } });
	for (const nothing of ['{"a":1', '', 'null', '5']) expect(flatFields(nothing)).toEqual({});
});
