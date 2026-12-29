import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { ownRecordLinesOf, recordLinesOf, recordOf, writeNoteText } from './records';
import { changesBetween, setSegmentsText } from './segments';

/** The changes a merged text makes, widened where they touch a record line (as a moved edit is written). */
const written = (from: string, to: string) => changesBetween(from, to, recordLinesOf(from));

describe('which changes are written whole lines at a time', () => {
	const sheet = '---\noxidian-sheet: true\n---\n```oxidian-sheet\n{"version":1}\n{"cell":"A1","v":40}\n{"cell":"A2","v":7}\n```\n<!-- oxidian-sheet-values -->\n| 40 |\n<!-- /oxidian-sheet-values -->\n';
	const drawing = '---\noxidian-drawing: true\n---\n```oxidian-drawing\n{"version":1}\n{"id":"e1","x":40}\n```\n<!-- oxidian-drawing-text -->\nlabel one\n<!-- /oxidian-drawing-text -->\n';

	test('a sheet: a cell line is replaced whole; its frontmatter and values section stay letters', () => {
		expect(written(sheet, sheet.replace('"v":40', '"v":25'))).toEqual([{ at: sheet.indexOf('{"cell":"A1"'), remove: 21, insert: '{"cell":"A1","v":25}\n' }]);
		expect(written(sheet, sheet.replace('| 40 |', '| 25 |'))).toEqual([{ at: sheet.indexOf('| 40 |') + 2, remove: 2, insert: '25' }]);
		expect(written(sheet, sheet.replace('sheet: true', 'sheet: yes'))).toEqual([{ at: sheet.indexOf('true'), remove: 4, insert: 'yes' }]);
	});

	test('a drawing: a shape line is replaced whole; its text section stays letters', () => {
		expect(written(drawing, drawing.replace('"x":40', '"x":41'))).toEqual([{ at: drawing.indexOf('{"id":"e1"'), remove: 19, insert: '{"id":"e1","x":41}\n' }]);
		expect(written(drawing, drawing.replace('label one', 'label two'))).toEqual([{ at: drawing.indexOf('one'), remove: 3, insert: 'two' }]);
	});

	test('the marks on a PDF: a mark’s line is replaced whole; the words below stay letters', () => {
		const marks = '```oxidian-pdf\n{"version":1}\n{"id":"m1","x":40}\n```\n<!-- oxidian-pdf-text -->\nwords one\n<!-- /oxidian-pdf-text -->\n';
		expect(written(marks, marks.replace('40', '41'))).toEqual([{ at: marks.indexOf('{"id":"m1"'), remove: 19, insert: '{"id":"m1","x":41}\n' }]);
		expect(written(marks, marks.replace('words one', 'words two'))).toEqual([{ at: marks.indexOf('one'), remove: 3, insert: 'two' }]);
	});

	test('a record added after the last one, before the closing fence, counts as the block’s', () => {
		const added = drawing.replace('"x":40}\n', '"x":40}\n{"id":"e2","x":1}\n');
		expect(recordLinesOf(drawing)(written(drawing, added)[0])).toBe(true);
	});

	test('Markdown prose, and JSON lines in a block of another language, are written letter by letter', () => {
		const prose = '# Title\n\nA paragraph that two people type in.\n';
		expect(written(prose, prose.replace('two people', 'four people'))).toEqual([{ at: prose.indexOf('two'), remove: 3, insert: 'four' }]);
		const code = '```json\n{"cell":"A1","v":40}\n```\n';
		expect(written(code, code.replace('40', '25'))).toEqual([{ at: code.indexOf('40'), remove: 2, insert: '25' }]);
	});

	test('a note mixing prose and an embedded sheet: only the block’s lines are records', () => {
		const mixed = `Notes before.\n\n${sheet.slice(sheet.indexOf('```'))}\nNotes after the sheet.\n`;
		const both = mixed.replace('"v":7', '"v":8').replace('Notes after', 'Text after');
		const [after, cell] = [...written(mixed, both)].sort((a, b) => b.at - a.at);
		expect(after).toEqual({ at: mixed.indexOf('Notes after'), remove: 5, insert: 'Text' });
		expect(cell).toEqual({ at: mixed.indexOf('{"cell":"A2"'), remove: 20, insert: '{"cell":"A2","v":8}\n' });
	});

	test('a comments section: a message line is replaced whole, a new one added before `-->` counts; prose stays letters', () => {
		const M1 = '{"id":"m1","type":"message","thread":"t1","by":"a","name":"A","at":"1","text":"hi"}';
		const note = `Some text.\n\n<!-- oxidian-comments\n{"id":"t1","type":"thread","by":"a","name":"A","at":"1"}\n${M1}\n-->\n`;
		const edited = M1.replace('"hi"', '"hi there"');
		expect(written(note, note.replace(M1, edited))).toEqual([{ at: note.indexOf(M1), remove: M1.length + 1, insert: `${edited}\n` }]);
		const reply = '{"id":"r1","type":"message","thread":"t1","by":"b","name":"B","at":"2","text":"yes"}\n';
		const added = note.replace('-->\n', `${reply}-->\n`);
		expect(recordLinesOf(note)(written(note, added)[0])).toBe(true);
		expect(written(note, note.replace('Some text', 'Any text'))).toEqual([{ at: 0, remove: 4, insert: 'Any' }]);
		// A section shown inside fenced code is an example, not a section.
		const example = '```\n<!-- oxidian-comments\n{"id":"t1","x":1}\n-->\n```\n';
		expect(written(example, example.replace('"x":1', '"x":2'))).toEqual([{ at: example.indexOf('1}'), remove: 1, insert: '2' }]);
	});

	test('a block never closed runs to the end of the note; one inside frontmatter is not a block', () => {
		const open = 'Text\n```oxidian-sheet\n{"cell":"A1","v":40}\n';
		expect(written(open, open.replace('40', '25'))).toEqual([{ at: open.indexOf('{'), remove: 21, insert: '{"cell":"A1","v":25}\n' }]);
		const front = '---\nx: |\n  ```oxidian-sheet\n  {"v":40}\n---\nbody\n';
		expect(written(front, front.replace('40', '25'))).toEqual([{ at: front.indexOf('40'), remove: 2, insert: '25' }]);
	});
});

describe('which lines are records of the note itself', () => {
	/** The lines of `text` that go in whole as they change, for a note at `path`. Null: none, in a note that is none of the three. */
	const whole = (path: string, text: string) => {
		const own = ownRecordLinesOf(path, text);
		let at = 0;
		return (
			own &&
			text.split('\n').filter((line) => {
				const from = at;
				at += line.length + 1;
				return line !== '' && own({ at: from, remove: 1, insert: '' });
			})
		);
	};
	const block = (language: string, ...lines: string[]) => `\`\`\`${language}\n${lines.join('\n')}\n\`\`\`\n`;
	const flagged = (properties: string) => `---\n${properties}\n---\n`;
	const comment = '{"id":"t1","type":"thread","by":"a","name":"A","at":"1"}';
	const comments = `\n<!-- oxidian-comments\n${comment}\n-->\n`;
	const [a, b] = ['{"id":"a","x":1}', '{"id":"b","x":2}'];

	test.each([
		['oxidian-drawing: true', 'Note.md', 'oxidian-drawing'],
		['oxidian-sheet: true', 'Note.md', 'oxidian-sheet'],
		['title: made up', 'Books/Paper.pdf.annotations.md', 'oxidian-pdf'],
		['title: made up', 'Books/Paper.pdf.annotations 51-100.md', 'oxidian-pdf']
	])('%s, at %s: those of its first block and of its comments', (properties, path, language) => {
		const text = `${flagged(properties)}Some words.\n${block('json', a)}${block(language, a, b)}\nWords.\n${block(language, a)}${comments}`;
		expect(whole(path, text)).toEqual([a, b, comment]);
	});

	test('a line put in first or last counts, and so does the first of an empty block', () => {
		for (const text of [`${flagged('oxidian-drawing: true')}${block('oxidian-drawing', a)}`, `${flagged('oxidian-drawing: true')}\`\`\`oxidian-drawing\n\`\`\`\n`]) {
			const own = ownRecordLinesOf('Note.md', text)!;
			const [first, last] = [text.indexOf('drawing\n') + 8, text.lastIndexOf('```')];
			expect([first - 1, first, last, last + 1].map((at) => own({ at, remove: 0, insert: `${b}\n` }))).toEqual([false, true, true, false]);
		}
	});

	test('a block of another kind than the note is stays letters', () => {
		const text = `${flagged('oxidian-drawing: true')}${block('oxidian-sheet', a)}${block('oxidian-pdf', a)}${block('oxidian-drawing', b)}`;
		expect(whole('Note.md', text)).toEqual([b]);
	});

	test('an ordinary note has none, whatever is in it', () => {
		const all = `${block('oxidian-drawing', a)}${block('oxidian-sheet', a)}${block('oxidian-pdf', a)}${comments}`;
		for (const text of [all, `${flagged('title: oxidian-drawing')}${all}`, `Words\n${flagged('oxidian-drawing: true')}${all}`]) expect(ownRecordLinesOf('Note.md', text)).toBeNull();
		for (const path of ['Paper.pdf.md', 'Paper.annotations.md', 'Paper.pdf.annotations.md/Note.md']) expect(ownRecordLinesOf(path, all)).toBeNull();
	});
});

describe('two who write a note elsewhere at the same moment', () => {
	const note = (properties: string, ...lines: string[]) => `---\n${properties}\n---\n\`\`\`oxidian-drawing\n{"version":1}\n${lines.join('\n')}\n\`\`\`\n`;
	/** What a note reads once both have the other's text, which each made of `text`; and in whose name each change came. */
	const both = (text: string, ...theirs: [string, string]) => {
		const first = new Y.Doc();
		first.getText('t').insert(0, text);
		const origins: unknown[] = [];
		const docs = theirs.map((to) => {
			const doc = new Y.Doc();
			Y.applyUpdate(doc, Y.encodeStateAsUpdate(first));
			doc.on('update', (_: Uint8Array, origin: unknown) => origins.push(origin));
			writeNoteText([doc.getText('t')], 'Note.md', to, 'disk');
			return doc;
		});
		const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
		for (const doc of docs) for (const update of updates) Y.applyUpdate(doc, update, 'other');
		const [one, other] = docs.map((doc) => doc.getText('t').toString());
		expect(other).toBe(one);
		return { text: one, origins: origins.filter((origin) => origin !== 'other') };
	};
	const drawing = 'oxidian-drawing: true';
	const [x1, x2] = ['{"id":"a","x":1}', '{"id":"a","x":2}'];

	test('one line of a drawing: a line of each, one after the other', () => {
		const { text, origins } = both(note(drawing, x1), note(drawing, '{"id":"a","x":55}'), note(drawing, '{"id":"a","x":1,"y":7}'));
		expect(text.split('\n').filter((line) => line.includes('"a"')).sort()).toEqual(['{"id":"a","x":1,"y":7}', '{"id":"a","x":55}']);
		expect(origins).toEqual(['disk', 'disk']);
	});

	test('the same line in an ordinary note: both changes in it', () => {
		const line = (x: number, words: string) => note('title: a', `{"id":"a","x":${x},"text":"${words}"}`);
		const { text, origins } = both(line(1, 'box'), line(155, 'box'), line(1, 'her box'));
		expect(text).toBe(line(155, 'her box'));
		expect(origins).toEqual(['disk', 'disk']);
	});

	test('a shape has two lines, and each takes out another one: the shape stays', () => {
		const { text } = both(note(drawing, x1, x2), note(drawing, x1), note(drawing, x2));
		expect(text).toContain('{"id":"a"');
	});
});

describe.each([
	{ what: 'a shape', kind: 'oxidian-drawing', line: (name: string, x: number) => `{"id":"${name}","x":${x}}`, records: recordOf },
	// (A spreadsheet's view names no records.)
	{ what: 'a cell', kind: 'oxidian-sheet', line: (name: string, x: number) => `{"sheet":"s1","cell":"${name}","input":${x}}`, records: undefined }
])('$what has two lines, and a text from elsewhere, in which another was changed, has only what the first says', ({ kind, line, records }) => {
	const note = (...lines: string[]) => `---\n${kind}: true\n---\n\`\`\`${kind}\n{"version":1}\n${lines.join('\n')}\n\`\`\`\n`;

	/**
	 * What the note reads once both have the other's: a text from elsewhere, and what its own view made of `before` at the same moment. The `ids`
	 * say whose line goes first.
	 */
	const beside = (before: string, elsewhere: string, view: string, ids: readonly number[]): string => {
		const first = new Y.Doc();
		first.getText('t').insert(0, before);
		const docs = ids.map((id) => {
			const doc = new Y.Doc();
			Y.applyUpdate(doc, Y.encodeStateAsUpdate(first));
			doc.clientID = id;
			return doc;
		});
		writeNoteText([docs[0].getText('t')], 'Note.md', elsewhere, 'disk');
		expect(docs[0].getText('t').toString()).toBe(elsewhere);
		setSegmentsText([docs[1].getText('t')], view, 'view', true, records);
		const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
		for (const doc of docs) for (const update of updates) Y.applyUpdate(doc, update);
		const [one, other] = docs.map((doc) => doc.getText('t').toString());
		expect(other).toBe(one);
		return one;
	};

	/** The note with `its` lines, and with `x` in the other one that is changed. */
	const below = (its: string[], x: number) => note(...its, line('B3', 1), line('B4', x));
	const above = (its: string[], x: number) => note(line('B1', x), ...its, line('B3', 1));
	const [shown, hidden, hers] = [line('B2', 1), line('B2', 2), line('B2', 7)];
	test.each([
		{ where: 'one below it was changed', text: below, second: hidden, ids: [10, 20] },
		{ where: 'one below it was changed', text: below, second: hidden, ids: [20, 10] },
		// (Two people had given it the same.)
		{ where: 'one above it was changed, and its lines are alike', text: above, second: shown, ids: [10, 20] },
		{ where: 'one above it was changed, and its lines are alike', text: above, second: shown, ids: [20, 10] }
	])('$where: what its view does to it at that moment stands ($ids)', ({ text, second, ids }) => {
		const [before, elsewhere] = [text([shown, second], 1), text([shown], 5)];
		expect(beside(before, elsewhere, text([hers], 1), ids)).toBe(text([hers], 5));
		expect(beside(before, elsewhere, text([], 1), ids)).toBe(text([], 5));
	});
});
