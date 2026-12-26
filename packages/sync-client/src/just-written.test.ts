import { describe, expect, test } from 'bun:test';
import { merge3, rebaseWords } from '@oxidian/content';
import { HARDLY_MS, JUST_MS, JustWritten, PLUGIN_MS } from './just-written';

const PLAN = '# Plan\n\nwhat it says\n\nits last line\n';
/** What this device wrote into one file, one after the other, and a clock. */
function wrote(...texts: string[]) {
	const clock = { now: 1_000_000 };
	const just = new JustWritten(() => clock.now);
	texts.slice(1).forEach((text, i) => just.wrote('a', texts[i], text));
	/** Which text what is saved now is a change of, and what becomes of both. */
	const saved = (now: string, last = texts.at(-1)!) => {
		const older = just.older('a', now, last);
		const merged = just.merge('a', { older, now, last }, (from, other, keepsBoth) => (keepsBoth ? rebaseWords : merge3)(from, now, other));
		return 'text' in merged ? merged.text : 'a copy';
	};
	return { clock, just, last: texts.at(-1)!, saved };
}
/** As a plugin saves that has read the file just before (`PLUGIN_MS`). */
const byPlugin = ({ just, last }: ReturnType<typeof wrote>, now: string) => just.older('a', now, last, PLUGIN_MS);
const withLine = (text: string) => text.replace('\n', '\na new row\n');

describe('a program read the file before what was just written into it', () => {
	const steps = [PLAN, `${PLAN}one `, `${PLAN}one two `, `${PLAN}one two three\n`];
	for (const [i, read] of steps.entries())
		test(`${steps.length - 1 - i} writes ago: what it saved is a change of that text`, () => {
			const { saved, last, just } = wrote(...steps);
			expect(just.older('a', withLine(read), last)?.text).toBe(read === last ? undefined : read);
			expect(saved(withLine(read))).toBe(withLine(last));
		});

	test('in a short note, most of which came since', () => {
		const long = Array.from({ length: 12 }, (_, i) => `${PLAN}${Array.from({ length: i * 4 }, (_, n) => `word${n} `).join('')}`);
		for (const read of [PLAN, long[4]]) expect(wrote(...long).saved(withLine(read))).toBe(withLine(long[11]));
	});

	test('and a word was typed in two parts', () => {
		expect(wrote(PLAN, `${PLAN}Unti`, `${PLAN}Untitled `, `${PLAN}Untitled idea\n`).saved(withLine(PLAN))).toBe(withLine(`${PLAN}Untitled idea\n`));
		expect(wrote(PLAN, `${PLAN}Unti`, `${PLAN}Untitled `, `${PLAN}Untitled idea\n`).saved(withLine(`${PLAN}Unti`))).toBe(withLine(`${PLAN}Untitled idea\n`));
	});

	test('and something had been taken out: it stays out', () => {
		const last = PLAN.replace('what it says\n', '');
		expect(wrote(PLAN, last).saved(withLine(PLAN))).toBe(withLine(last));
	});

	test('and a line had been moved: it is there once', () => {
		const rows = ['# List\n', 'an apple\n', 'a cherry\n', 'the banana\n', 'one date\n'];
		const [apple, last] = [rows[1], [rows[0], ...rows.slice(2), rows[1]].join('')];
		expect(wrote(rows.join(''), rows.filter((row) => row !== apple).join(''), last).saved(withLine(rows.join('')))).toBe(withLine(rows.join('')));
	});

	test('and both wrote at the end: both are there, if that was hardly a moment ago', () => {
		expect(wrote(PLAN, `${PLAN}his line\n`).saved(`${PLAN}a row\n`)).toBe(`${PLAN}his line\na row\n`);
	});

	test('in a language with signs on its letters', () => {
		const [before, his] = ['# योजना\n\nकल हम बाज़ार गए थे\n', 'मेरी बहन ने दो नई किताबें खरीदी हैं\n'];
		const { saved, clock } = wrote(before, before + his);
		clock.now += HARDLY_MS * 3;
		const row = 'पानी की बोतल और रोटी ले आना, फिर दुकान बंद करनी है\n';
		expect(saved(before.replace('\n\n', `\n${row}\n`))).toBe(before.replace('\n\n', `\n${row}\n`) + his);
	});

	test('of this file, and not longer ago than a moment', () => {
		const { clock, just, last } = wrote(...steps);
		expect(just.older('b', withLine(PLAN), last)).toBeNull();
		clock.now += JUST_MS + 1;
		expect(just.older('a', withLine(PLAN), last)).toBeNull();
	});
});

/** What was there, what came into it, and what a program that has read that makes of it. */
const KNEW: [string, string, string, string][] = [
	['adds a line', PLAN, `${PLAN}his words\n`, withLine(`${PLAN}his words\n`)],
	['takes a part of it out', PLAN, `${PLAN}some words that are to stay, and one\n`, `${PLAN}some words that are to stay\n`],
	['takes out what was there before', PLAN, `${PLAN}his words\n`, `${PLAN}his words\n`.replace('what it says\n', '')],
	['changes a word of it', PLAN, `${PLAN}his words are to stay\n`, `${PLAN}his words are to remain\n`],
	['writes another text altogether', PLAN, `${PLAN}his words\n`, 'nothing of all that, but a list\n- of\n- other things\n'],
	['writes something like the older text over one that was written anew', 'by hand 0\n', 'an agent 0\n', 'by hand 1\n'],
	['keeps little of it', PLAN, `${PLAN}call the plumber about the kitchen tap and the old bath upstairs\n`, `${PLAN}call the plumber: done\n`],
	['writes a short note anew', '---\nPrivate: [\n---\ntwo\n', '---\nPrivate: true\n---\ntwo again\n', 'two, by herself\n'],
	['sorts a row into its place', '- an apple\n- one cherry\n- the date\n', '- an apple\n- one cherry\n- the date\n- a banana\n', '- a banana\n- an apple\n- one cherry\n- the date\n'],
	['puts a card on another list', '## Todo\n\n- [ ] one\n\n## Done\n\n- [x] zero\n', '## Todo\n\n- [ ] one\n- [ ] paint the shed\n\n## Done\n\n- [x] zero\n', '## Todo\n\n- [ ] one\n\n## Done\n\n- [x] paint the shed\n- [x] zero\n'],
	['sorts a property', '---\nalias: x\nzeta: 1\n---\ntext\n', '---\nalias: x\nzeta: 1\ntags: garden\n---\ntext\n', '---\nalias: x\ntags: garden\nzeta: 1\n---\ntext\n'],
	['adds a line where a word was just taken out', 'Hello world\n', 'Hello\n', 'Hello\nagain\n'],
	['takes out more of a line that a word was just taken out of', 'one two three four\n', 'one two three\n', 'one two\n'],
	['takes all of it out again', PLAN, `${PLAN}his words\n`, PLAN],
	['unticks a box again', '- [ ] milk\n- [ ] eggs\n', '- [x] milk\n- [ ] eggs\n', '- [ ] milk\n- [ ] eggs\n'],
	['ticks a task that is new', '- [ ] eggs\n', '- [ ] eggs\n- [ ] milk\n', '- [ ] eggs\n- [x] milk\n']
];
describe('it had read what was just written', () => {
	for (const [what, before, last, now] of KNEW)
		test(`and ${what}`, () => {
			expect(wrote(before, last).saved(now)).toBe(now);
		});

	for (const [what, before, last, now] of [
		['a link gets the name of its note', PLAN, `${PLAN}see [[Untitled]]\n`, `${PLAN}see [[Garden plan]]\n`],
		['a command is replaced by what it says', PLAN, `${PLAN}<% tp.date.now() %>\n`, `${PLAN}2026-12-26\n`],
		['a word is corrected', PLAN, `${PLAN}and teh `, `${PLAN}and the `],
		['the whole note is emptied', '', 'his words\n', '']
	] as const)
		test(`and ${what}: once that's more than hardly a moment ago`, () => {
			const { saved, clock } = wrote(before, last);
			clock.now += now ? HARDLY_MS : HARDLY_MS * 2;
			expect(saved(now)).toBe(now);
		});
});

test('a plugin reads and saves within a moment: what may just as well be meant is, unless this device wrote just then', () => {
	const his = `${PLAN}<% tp.date.now() %>\n`;
	for (const now of [`${PLAN}2026-12-26\n`, withLine(PLAN)]) {
		const written = wrote(PLAN, his);
		expect(byPlugin(written, now)?.hardly).toBe(true);
		written.clock.now += PLUGIN_MS;
		// (With something of its own elsewhere, it's still the older text that it had read.)
		expect(byPlugin(written, now)?.hardly).toBe(false);
	}
});

test('what was put back once isn’t put back again, whatever else comes', () => {
	const his = `${PLAN}his words\n`;
	const { just, saved, clock } = wrote(PLAN, his);
	expect(saved(withLine(PLAN))).toBe(withLine(his));
	// (Asked again before it was written, as something was in the way: the same.)
	expect(saved(withLine(PLAN))).toBe(withLine(his));
	just.wrote('a', withLine(PLAN), withLine(his));
	expect(just.older('a', withLine(PLAN), withLine(his))).toBeNull();

	// With more that nobody had written into the file yet: that is new.
	const more = `${withLine(his)}and hers\n`;
	just.wrote('a', withLine(his), more);
	expect(saved(withLine(`another thing\n${PLAN}`), more)).toBe(`${withLine(`another thing\n${PLAN}`)}and hers\n`);

	// The very same words come in once more, much later.
	clock.now += 60_000;
	just.wrote('a', PLAN, his);
	expect(just.older('a', withLine(PLAN), his)).toBeNull();
	expect(just.older('a', PLAN, his)).toBeNull();
});

test('what another program saved in between was made of what came before', () => {
	const { just } = wrote(PLAN, `${PLAN}one `);
	expect(just.older('a', withLine(PLAN), withLine(`${PLAN}one `))).toBeNull();
	just.wrote('a', withLine(`${PLAN}one `), withLine(`${PLAN}one two `));
	expect(just.older('a', PLAN, withLine(`${PLAN}one two `))?.text).toBe(withLine(`${PLAN}one `));
	expect(just.older('a', `at the top\n${withLine(`${PLAN}one `)}`, withLine(`${PLAN}one two `))?.text).toBe(withLine(`${PLAN}one `));
});

test('a file that was empty for a moment as it was written: what a program made of that is a change of nothing', () => {
	const { clock, saved, last } = wrote(PLAN, `${PLAN}one `);
	expect(saved('')).toBe(last);
	clock.now += HARDLY_MS * 2;
	expect(saved('')).toBe('');
});

test('a file that was empty as it was written, as a program was just saving it: that program had read what was in it before', () => {
	const his = `${PLAN}one `;
	const { just } = wrote(PLAN, his);
	just.wrote('a', '', his);
	expect(just.older('a', withLine(PLAN), his)?.text).toBe(PLAN);
	just.wrote('a', '', `${his}two `);
	expect(just.older('a', withLine(PLAN), `${his}two `)?.text).toBe(PLAN);
	expect(just.older('a', withLine(his), `${his}two `)?.text).toBe(his);
});

test('only the latest texts are kept, however much is written', () => {
	const { just } = wrote();
	const long = 'a line of a long text\n'.repeat(50_000);
	for (let i = 0; i < 12; i++) just.wrote(`${i}`, long, `${long}${i}`);
	expect((just as unknown as { files: Map<string, unknown> }).files.size).toBeLessThan(9);
	expect(just.older('11', `its line\n${long}`, `${long}11`)?.text).toBe(long);
});
