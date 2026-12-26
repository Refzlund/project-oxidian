import { describe, expect, test } from 'bun:test';
import { isCopy, madeFrom, mayBeCopy, saidBy } from './copied-text';

const is = (a: string, b: string, common?: string) => isCopy(saidBy(a), saidBy(b), common === undefined ? undefined : saidBy(common).parts);
const rows = (n: number, from: number, cells: (i: number) => (string | number)[]) => Array.from({ length: n }, (_, i) => cells(i + from).join(',')).join('\n');

test('most of a text, in whatever it’s wrapped, is a copy; another text isn’t', () => {
	const plan = 'We move the shop to the new street in spring. Anna asks the bank, and Bo finds a van for the shelves.\n';
	expect(is(plan, `${plan}Carl paints the door before that.\n`)).toBe(true);
	expect(is(plan, `<p>${plan.trim().replace('spring', 'autumn')}</p>\r\n`)).toBe(true);
	expect(is(plan, 'We sold the old boat in summer. Eve has the key to it still, and nobody asks where the oars went by now.\n')).toBe(false);
	// Said once or ten times over, it's the same.
	expect(is(`${'to be done and '.repeat(20)}${plan}`, `${'to be done and '.repeat(20)}something else that nobody else knows of, as it is new here\n`)).toBe(false);
});

test('a few words are a copy with more after them, and not when they’re only like others', () => {
	expect(is('plum opens the safe\n', 'plum opens the safe\nas always\n')).toBe(true);
	expect(is('plum opens the safe\nas always\n', 'plum opens the safe\n')).toBe(true);
	expect(is('plum opens the safe\n', 'plum opens the door\n')).toBe(false);
	expect(is('the safe\n', 'the safe is new, and nobody has the key yet\n')).toBe(false);
	// A heading that other files have too.
	expect(is('# Things to do\n', '# Things to do\n\nmend the roof before winter\n', '# Things to do\n\nask Anna\n')).toBe(false);
	// A few new words that are somewhere in a long one.
	expect(is(`${Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ')} as of today\n`, 'as of today\n')).toBe(false);
});

test('rows of numbers count as whole ones', () => {
	const mood = (n: number, from: number, by: number) => rows(n, from, (i) => [`2026-11-${10 + (i % 18)}`, (i * by) % 5, (i * by * 3) % 7, (i * by * 7) % 5]);
	expect(is(`date,mood,sleep\n${mood(40, 0, 3)}`, `date,mood,sleep\n${mood(41, 0, 3)}`)).toBe(true);
	expect(is(`date,mood,sleep\n${mood(40, 0, 3)}`, `date,mood,sleep\n${mood(40, 0, 2)}`)).toBe(false);
	// One number in a row, or very many.
	expect(is(rows(60, 0, (i) => [(i * i) % 10]), rows(61, 0, (i) => [(i * i) % 10]))).toBe(true);
	expect(is(rows(60, 0, (i) => [(i * 9) % 10]), rows(60, 0, (i) => [(i * 3) % 10]))).toBe(false);
	const wide = (n: number) => Array.from({ length: n }, (_, i) => (i * 7919) % 997).join(',');
	expect(is(wide(200), wide(220))).toBe(true);
	// The days alone are those of any other table.
	expect(is(rows(30, 1, (i) => [`2026-11-${i}`]), rows(30, 1, (i) => [`2026-11-${i}`]))).toBe(false);
});

test('at a glance it’s the same: half of a long text in a copy, or as much as any two have in common', () => {
	const text = (from: number, tag: string) => Array.from({ length: 400 }, (_, i) => (i < from ? `wort${i}` : `${tag}${i}`)).join(' ');
	const both = (a: string, b: string) => [isCopy(saidBy(a), saidBy(b)), mayBeCopy(saidBy(a), saidBy(b))];
	expect(both(text(230, 'a'), text(230, 'b'))).toEqual([true, true]);
	expect(both(text(20, 'a'), text(20, 'b'))).toEqual([false, false]);
	expect(both(text(150, 'a'), text(150, 'b'))).toEqual([false, false]);
});

describe('what files were made from', () => {
	const template = (what: string) => `# Tag\n\n## Was habe ich heute gemacht\n${what}\n\n## Was war gut und was will ich behalten\n\n## Aufgaben für morgen und danach\n`;
	const filled = (n: number) => template(Array.from({ length: 14 }, (_, i) => `wort${n * 100 + i}`).join(' '));

	test('it’s what several have in common that are unlike each other otherwise', () => {
		const [is, marked] = [saidBy(filled(9)), [1, 2, 3].map((n) => saidBy(filled(n)))];
		expect(isCopy(marked[0], is)).toBe(true);
		expect(isCopy(marked[0], is, madeFrom(is, marked))).toBe(false);
		// Still one, where it holds what is one's own.
		const copy = saidBy(filled(1).replace('wort103', 'anderes'));
		expect(isCopy(marked[0], copy, madeFrom(copy, marked))).toBe(true);
		// One that wasn't filled in changes nothing of that.
		expect(isCopy(marked[0], is, madeFrom(is, [saidBy(template('')), ...marked]))).toBe(false);
		// Two say nothing yet.
		expect(madeFrom(is, marked.slice(1)).size).toBe(0);
	});

	test('it isn’t what versions of one file have in common', () => {
		const versions = [1, 2, 3, 4].map((n) => saidBy(`${filled(1)}and a line more, the ${'later '.repeat(n)}one\n`));
		const is = saidBy(`${filled(1)}and the last line of all\n`);
		expect(madeFrom(is, versions).size).toBe(0);
	});
});
