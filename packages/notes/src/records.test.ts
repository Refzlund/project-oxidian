import { describe, expect, test } from 'bun:test';
import { recordLinesOf } from './records';
import { changesBetween } from './segments';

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
