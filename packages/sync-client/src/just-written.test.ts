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

	test('and adds a line like those that it had added before, with two words in it that were typed as well', () => {
		const before = `- one by the program\n${PLAN}`;
		const last = `${before}a walk by the sea and home again\n`;
		expect(wrote(before, last).saved(`- two by the program\n${before}`)).toBe(`- two by the program\n${last}`);
		// (One of its own lines came in once more, with what was typed.)
		const twice = `- one by the program\n${last}`;
		expect(wrote(before, twice).saved(`- two by the program\n${before}`)).toBe(`- two by the program\n${twice}`);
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

describe('what was put back is not in the file until that is written again', () => {
	/** She types and saves, and a program saves each time what it makes of a text: what the file holds then, the note, and how often `word` was put back. */
	function turns(times: number, typed: (i: number) => string, saves: (file: string, written: string, i: number) => string, word = 'word0') {
		const { just, saved } = wrote();
		let [file, note, back] = [PLAN, PLAN, 0];
		for (let i = 0; i < times; i++) {
			const written = note + typed(i);
			just.wrote('a', file, written);
			file = saves(file, written, i);
			note = saved(file, written);
			if (note.includes(word) && !file.includes(word)) back++;
		}
		return { file, note, back };
	}
	const typed = (i: number) => `word${i} as she types${i} on `;
	const all = (times: number) => Array.from({ length: times }, (_, i) => typed(i)).join('');

	for (const times of [2, 3, 9])
		test(`and a program reads the file before that, ${times} times: every word stays`, () => {
			const { note } = turns(times, typed, (file, _, i) => `its line ${i}\n${file}`);
			expect(note).toBe(`${Array.from({ length: times }, (_, i) => `its line ${times - 1 - i}\n`).join('')}${PLAN}${all(times)}`);
		});

	test('and it has read the last of it: what it takes out goes, also what was put back', () => {
		const { note, back } = turns(6, (i) => (i ? typed(i) : 'word0 that is not to be here '), (_, written, i) => written.replace('word0 that is not to be here ', '').replace(/^# Plan.*/, `# Plan, ${i} o'clock`));
		expect(back).toBe(1);
		expect(note).toBe(`${PLAN.replace('# Plan', "# Plan, 5 o'clock")}${all(6).slice(typed(0).length)}`);
	});

	test('and it puts back what it saved, to the letter: what was typed since then stays, and the rest goes', () => {
		const { note } = turns(2, typed, (file, _, i) => (i ? file : `its line\n${file}`));
		expect(note).toBe(`its line\n${PLAN}${typed(1)}`);
	});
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

describe('in a sheet, whose cells are a record on each line', () => {
	const cell = (at: string, input: string) => `{"sheet":"s1","cell":"${at}","input":"${input}"}\n`;
	const sheet = (cells: string, values = cells.length) => `\`\`\`oxidian-sheet\n{"type":"oxidian-sheet","version":1}\n${cells}\`\`\`\n\n<!-- oxidian-sheet-values -->\n| | A | B |\n| 1 | made of ${values} |\n<!-- /oxidian-sheet-values -->\n`;
	const first = cell('A1', 'one') + cell('B1', 'two');

	for (const [what, came] of [
		['one cell', first + cell('A2', '1')],
		['several cells', first + cell('A2', '1') + cell('A3', '2') + cell('C3', 'some words')],
		['every cell anew', cell('A1', 'eins') + cell('B1', 'zwei')]
	] as const)
		test(`${what} came since the program read it, and it adds one: a change of the older text`, () => {
			const { just, last } = wrote(sheet(first), sheet(came));
			expect(just.older('a', sheet(first + cell('E5', '1')), last)?.text).toBe(sheet(first));
			// (Its table of values may be as it was, or made anew: that says nothing.)
			expect(just.older('a', sheet(first + cell('E5', '1'), came.length), last)?.text).toBe(sheet(first));
		});

	test('the program had read what came, whatever it does with some of that', () => {
		const came = first + cell('A2', 'one more') + cell('A3', 'two more') + cell('A4', 'three more');
		const { just, last } = wrote(sheet(first), sheet(came));
		for (const now of [came + cell('E5', '1'), first + cell('A2', 'one more') + cell('A3', '2'), came.replace('one more', '1')]) expect(just.older('a', sheet(now), last)).toBeNull();
	});

	test('as a change of the last text: with what came since, and of a cell that both changed the one that is meant', () => {
		const { just, clock, last } = wrote(sheet(first), sheet(first + cell('A2', 'his')));
		const now = sheet(first + cell('A2', 'its'));
		const wins = () => {
			let isLast = null as boolean | null;
			just.ofLast('a', { older: just.older('a', now, last), now, last }, (from, other, lastWins) => {
				expect([from, other]).toEqual([sheet(first), last]);
				isLast = lastWins;
				return other;
			});
			return isLast;
		};
		expect(wins()).toBe(true);
		clock.now += HARDLY_MS;
		expect(wins()).toBe(false);
		expect(just.ofLast('b', { older: null, now, last }, () => 'not asked')).toBe(now);
	});
});

describe('in a note whose records go into another one', () => {
	const mark = (id: string, x = 1) => `{"id":"${id}","type":"stroke","at":{"x":${x},"y":2}}\n`;
	const note = (head: string, marks: string) => `\`\`\`marks\n${head}\n${marks}\`\`\`\n`;
	const [head, inAnotherOrder] = ['{"version":1,"map":0,"size":100}', '{"version":1,"size":100,"map":0}'];
	const stay = mark('a1') + mark('a2');
	const came = [note(head, stay), note(head, stay + mark('b1')), note(head, stay + mark('b1') + mark('b2')), note(head, stay + mark('b1') + mark('b2') + mark('b3'))];

	test('those that came just now are taken out, and stay out, however the others are written then', () => {
		const { just, clock, last } = wrote(...came);
		expect(just.older('a', note(head, stay), last)).toBeNull();
		clock.now += HARDLY_MS;
		for (const now of [note(inAnotherOrder, stay), note(head, stay.replaceAll('{"x":1,"y":2}', '{"y":2,"x":1}')), note(head, mark('a2') + mark('a1'))]) expect(just.older('a', now, last)).toBeNull();
	});

	test('a program that changed another record hadn’t read them: they are put back', () => {
		const { just, clock, last } = wrote(...came);
		clock.now += HARDLY_MS;
		// (The same numbers in other fields are another place.)
		for (const now of [note(head.replace('100', '101'), stay), note(head, stay.replace('{"x":1,"y":2}', '{"x":2,"y":1}'))]) expect(just.older('a', now, last)?.text).toBe(came[0]);
	});

	test('a line that only looks like a record is what stands there', () => {
		const [before, last] = [note(head, stay), note(head, `${stay}{"not" one}\n`)];
		expect(wrote(before, last).just.older('a', note(head, stay + mark('c1')), last)?.text).toBe(before);
	});
});

test('only the latest texts are kept, however much is written', () => {
	const { just } = wrote();
	const long = 'a line of a long text\n'.repeat(50_000);
	for (let i = 0; i < 12; i++) just.wrote(`${i}`, long, `${long}${i}`);
	expect((just as unknown as { files: Map<string, unknown> }).files.size).toBeLessThan(9);
	expect(just.older('11', `its line\n${long}`, `${long}11`)?.text).toBe(long);
});
