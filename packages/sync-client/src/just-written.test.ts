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

	for (const [typed, its] of [
		['a walk by the sea and home again', 'done by the program'],
		['en tur ved det store hav og hjem igen', 'gemt ved det nye program'],
		['дом на том берегу реки и лес за ним', 'записано на том сервере']
	])
		test(`and adds a line with two short words in a row that were typed as well: ${its}`, () => {
			expect(wrote(PLAN, `${PLAN}${typed}\n`).saved(`${its}\n${PLAN}`)).toBe(`${its}\n${PLAN}${typed}\n`);
		});

	test('and adds a line with two words in a row that were typed as well: that is chance up to seven letters, and with eight it had read them', () => {
		const at = (place: string) => wrote(PLAN, `${PLAN}we walk to the ${place} and home again\n`).saved(`done at the ${place}\n${PLAN}`);
		expect(at('lake')).toBe(`done at the lake\n${PLAN}we walk to the lake and home again\n`);
		expect(at('beach')).toBe(`done at the beach\n${PLAN}`);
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
	['keeps two short words that its line begins with', PLAN, `${PLAN}buy milk and eggs, and bread for the tea at six\n`, `${PLAN}buy milk: done\n`],
	['keeps three short words in a row of it', PLAN, `${PLAN}tomorrow we go to the sea with all of the others from there\n`, `${PLAN}plan: go to the sea\n`],
	['makes it shorter: two short words of its middle are left', PLAN, `${PLAN}we go to the shop in the car\n`, `${PLAN}to the\n`],
	['writes something shorter there, with two short words of it', PLAN, `${PLAN}we go to the shop in the car\n`, `${PLAN}Done: in the car\n`],
	['ticks a task and makes it shorter', '- [ ] eggs\n', '- [ ] eggs\n- [ ] buy milk and bread for the tea at six\n', '- [ ] eggs\n- [x] buy milk\n'],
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

	// With more that nobody had written into the file yet: that is new. (The rest was in the file for longer than hardly a moment.)
	clock.now += HARDLY_MS;
	const more = `${withLine(his)}and hers\n`;
	just.wrote('a', withLine(his), more);
	expect(saved(withLine(`another thing\n${PLAN}`), more)).toBe(`${withLine(`another thing\n${PLAN}`)}and hers\n`);

	// The very same words come in once more, much later.
	clock.now += 60_000;
	just.wrote('a', PLAN, his);
	clock.now += HARDLY_MS;
	expect(just.older('a', withLine(PLAN), his)).toBeNull();
	expect(just.older('a', PLAN, his)).toBeNull();
});

describe('what was put back is not in the file until that is written again', () => {
	/** She types and saves, and a program saves each time what it makes of a text, `ms` later: what the file holds then, the note, and how often `word` was put back. */
	function turns(times: number, typed: (i: number) => string, saves: (file: string, written: string, i: number) => string, ms = 0, word = 'word0') {
		const { just, saved, clock } = wrote();
		let [file, note, back] = [PLAN, PLAN, 0];
		for (let i = 0; i < times; i++) {
			const written = note + typed(i);
			just.wrote('a', file, written);
			clock.now += ms;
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

	const itsLine = (file: string, _: string, i: number) => `its line ${i}\n${file}`;
	test('and nobody types meanwhile: what was typed last stays, if all that was hardly a moment ago', () => {
		const last = (i: number) => (i ? '' : 'word0 is the last of it\n');
		for (const times of [1, 2, 3]) expect(turns(times, last, itsLine, HARDLY_MS - 1).note).toEndWith('word0 is the last of it\n');
		for (const sign of [' ', '\n', '. ']) expect(turns(3, (i) => (i ? sign : 'word0 is the last of it'), itsLine).note).toEndWith(`word0 is the last of it${sign}${sign}`);
		expect(turns(2, last, itsLine, HARDLY_MS).note).toEndWith(PLAN);
	});

	test('and she types above other lines, and the program adds its own at the end each time, and nobody types meanwhile: what was typed last stays', () => {
		const [above, below] = ['# Plan\n\n', '- one\n- two\n'];
		const { just, saved } = wrote();
		let [file, note] = [above + below, `${above}word0 is the last of it\n${below}`];
		for (let i = 0; i < 3; i++) {
			just.wrote('a', file, note);
			file += `its line ${i}\n`;
			note = saved(file, note);
			expect(note).toBe(`${above}word0 is the last of it\n${file.slice(above.length)}`);
		}
	});

	test('and the program changes another word of the same line each time, and nobody types meanwhile: what was typed last stays', () => {
		const start = `${PLAN}State: 0. She says: `;
		const { just, saved } = wrote();
		let [file, note] = [start, `${start}word0 is the last of it`];
		for (let i = 0; i < 3; i++) {
			just.wrote('a', file, note);
			file = file.replace(/State: \d/, `State: ${i + 1}`);
			note = saved(file, note);
			expect(note).toBe(`${PLAN}State: ${i + 1}. She says: word0 is the last of it`);
		}
	});

	test('and the program saves a few times more before that, and nobody types meanwhile: what was typed last stays, for three times in all', () => {
		const { just, saved } = wrote();
		const note = `${PLAN}word0 is the last of it\n`;
		const lines = (n: number) => Array.from({ length: n }, (_, i) => `its line ${n - 1 - i}\n`).join('');
		for (let i = 1; i <= 4; i++) {
			const read = lines(i * 3 - 3) + PLAN;
			just.wrote('a', read, lines(i * 3 - 3) + note);
			expect(saved(`its line ${i * 3 - 3}\n${read}`, lines(i * 3 - 3) + note)).toBe(lines(i * 3 - 2) + (i <= 3 ? note : PLAN));
			// (These it makes of what it saved itself.)
			for (const n of [i * 3 - 1, i * 3]) expect(just.older('a', lines(n) + PLAN, lines(n - 1) + PLAN)).toBeNull();
		}
	});

	test('and it takes that out at every change, with something of its own each time: it goes in the end, whoever types meanwhile', () => {
		const out = (_: string, written: string, i: number) => written.replace('word0 is the last of it\n', '').replace(/^# Plan.*/, `# Plan, ${i} o'clock`);
		const { note, back } = turns(5, (i) => (i ? '' : 'word0 is the last of it\n'), out);
		expect(back).toBe(3);
		expect(note).toBe(PLAN.replace('# Plan', "# Plan, 4 o'clock"));
		// (She types on: whether it had read that is told by what came last.)
		expect(turns(3, (i) => (i ? typed(i) : 'word0 is the last of it\n'), out)).toMatchObject({ back: 1, note: `${PLAN.replace('# Plan', "# Plan, 2 o'clock")}${typed(1)}${typed(2)}` });
	});

	test('and it takes that out at every change, and saves once more each time, and she types on: it goes after the first time', () => {
		const { just, saved } = wrote();
		let [file, note, back] = [PLAN, PLAN, 0];
		for (let i = 0; i < 6; i++) {
			note += i ? `word${i} ` : 'a line of many words that is not to be here\n';
			just.wrote('a', file, note);
			const without = note.replace('a line of many words that is not to be here\n', '');
			file = without.replace(/^# Plan.*/, `# Plan, ${i} o'clock`);
			note = saved(file, note);
			if (note.includes('not to be here')) back++;
			// (The tab takes that in as a change of what it was told of last.)
			const again = file.replace(`${i} o'clock`, `${i} o'clock sharp`);
			note = note.replace(`${i} o'clock`, `${i} o'clock sharp`);
			file = again;
		}
		expect(back).toBe(1);
		expect(note).toBe(`${PLAN.replace('# Plan', "# Plan, 5 o'clock sharp")}${[1, 2, 3, 4, 5].map((i) => `word${i} `).join('')}`);
	});

	test('and she types the same word each time: every one of them stays', () => {
		expect(turns(6, () => 'very ', itsLine).note).toEndWith(`${PLAN}${'very '.repeat(6)}`);
	});

	test('and it is asked more than once before that: it’s one time all the same', () => {
		const { just, saved } = wrote();
		let [file, note] = [PLAN, `${PLAN}word0 is the last of it\n`];
		for (let i = 0; i < 3; i++) {
			just.wrote('a', file, note);
			file = `its line ${i}\n${file}`;
			const last = note;
			for (let asked = 0; asked < 3; asked++) note = saved(file, last);
			expect(note).toEndWith('word0 is the last of it\n');
		}
	});

	describe('and the program had read it, and puts something in its place each time: as often as it was put back before, its words are there', () => {
		/** The place that she types in: the end, above lines that begin as what the program writes does, and among others. */
		const PLACES = { 'at the end': ['# Log\n\n', ''], 'above other dates': ['# Log\n\n', '- 2026-12-26 swim\n- 2026-12-25 run\n'], 'among other links': ['- [Home](h.org)\n', '- [A shop](b.org)\n'], 'in an empty note': ['', ''] };
		const EDITS = { 'a date': ['- {{date}}\n', '- 2026-12-27\n'], 'a link with its title': ['- https://a.org/some/page\n', '- [A page of it](a.org)\n'], 'what is done': ['call the plumber about the kitchen tap and the old bath\n', 'Done: buy milk\n'] };
		const ALSO = { '': (text: string) => text, ', and counts at the top': (text: string, i: number) => `count: ${i}\n${text.replace(/^count: \d+\n/, '')}`, ', and adds a line at the end': (text: string, i: number) => `${text}log ${i}\n` };
		for (const [where, [above, below]] of Object.entries(PLACES))
			for (const [what, [typed, its]] of Object.entries(EDITS))
				for (const [also, does] of Object.entries(ALSO))
					test(`${what} ${where}${also}`, () => {
						const { just, saved } = wrote();
						let [file, note] = [above + below, above + typed + below];
						for (let i = 0; i < 5; i++) {
							just.wrote('a', file, note);
							if (!note.includes(typed)) break;
							[file, note] = [does(note.replace(typed, its), i), note];
							note = saved(file, note);
						}
						expect(note.split(its).length - 1).toBe(2);
						expect(note).not.toContain(typed);
					});

		for (const [what, typed, again] of [
			['and saves once more before that', '{{date}}\n', true],
			['where no line ends, so that both run together', 'call the plumber about the kitchen tap and the old bath upstairs', false]
		] as const)
			test(what, () => {
				const { just, saved } = wrote();
				let [file, note] = [PLAN, `${PLAN}${typed}\n\nthe end\n`];
				file = `${PLAN}\n\nthe end\n`;
				for (let i = 0; i < 5; i++) {
					just.wrote('a', file, note);
					if (!note.includes(typed.trim())) break;
					[file, note] = [note.replace(typed.trim(), '2026-12-27'), note];
					note = saved(file, note);
					if (again) [file, note] = [file, note].map((text) => `at ${i}\n${text.replace(/^at \d+\n/, '')}`);
				}
				expect(note.split('2026-12-27').length - 1).toBe(2);
			});

		for (const [where, puts] of Object.entries({
			'in a list above': (text: string, its: string) => text.replace('## Tasks\n', `## Tasks\n${its}`),
			'at the top': (text: string, its: string) => its + text,
			'at the end': (text: string, its: string) => text + its
		}))
			test(`not in its place, but ${where}`, () => {
				const [typed, its] = ['@ai what is the capital of France\n', '- [ ] Paris\n'];
				const { just, saved } = wrote();
				let [file, note] = ['## Tasks\n- [ ] eggs\n\n## Inbox\n- old\n\n## Notes\nmore\n', `## Tasks\n- [ ] eggs\n\n## Inbox\n${typed}- old\n\n## Notes\nmore\n`];
				for (let i = 0; i < 5; i++) {
					just.wrote('a', file, note);
					if (!note.includes(typed)) break;
					[file, note] = [puts(note.replace(typed, ''), its), note];
					note = saved(file, note);
				}
				expect(note.split(its).length - 1).toBe(2);
				expect(note).not.toContain(typed);
			});

		test('but it had only read what came before, and wrote elsewhere, the first time: its words are there once', () => {
			const { just, saved } = wrote(PLAN, `${PLAN}{{date}}\n`);
			const note = saved(`its line\n${PLAN}`);
			expect(note).toBe(`its line\n${PLAN}{{date}}\n`);
			just.wrote('a', `its line\n${PLAN}`, note);
			expect(saved(note.replace('{{date}}', '2026-12-27'), note)).toBe(`its line\n${PLAN}2026-12-27\n`);
		});
	});

	test('and it empties the note each time: the second time it is empty', () => {
		const { just, saved } = wrote(PLAN, `${PLAN}his words\n`);
		expect(saved('')).toBe(`${PLAN}his words\n`);
		just.wrote('a', '', `${PLAN}his words\n`);
		expect(just.older('a', '', `${PLAN}his words\n`)).toBeNull();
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

	test('nothing more is typed, and the program adds one again and again, right below hers: hers is put back each time, up to three times', () => {
		const { just } = wrote();
		const hers = cell('A2', 'hers');
		let [file, its, back] = [sheet(first), '', 0];
		for (let i = 0; i < 4; i++) {
			const last = sheet(first + hers + its);
			just.wrote('a', file, last);
			const now = sheet(first + its + cell(`A${i + 3}`, `its ${i}`));
			const older = just.older('a', now, last);
			if (older) expect(older.text).toBe(file);
			if (older) back++;
			its += cell(`A${i + 3}`, `its ${i}`);
			just.ofLast('a', { older, now, last }, () => sheet(first + hers + its));
			file = now;
		}
		expect(back).toBe(3);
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
