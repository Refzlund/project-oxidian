import { describe, expect, test } from 'bun:test';
import type { CommentLine, MessageLine } from './lines';
import { appendLines, applyEdits, endsInsideCodeFence, findSections, newSectionEdit, noteTextEnd, oxidianStretch, readLines, removeLines, replaceLine } from './section';

const T = '{"id":"t1","type":"thread","by":"a","name":"A","at":"1"}';
const M = '{"id":"m1","type":"message","thread":"t1","by":"a","name":"A","at":"1","text":"x"}';
const reply: MessageLine = { id: 'm2', type: 'message', thread: 't1', by: 'b', name: 'B', at: '2', text: 'y' };
const R = '{"id":"m2","type":"message","thread":"t1","by":"b","name":"B","at":"2","text":"y"}';
const thread: CommentLine = { id: 't9', type: 'thread', by: 'c', name: 'C', at: '9' };
const T9 = '{"id":"t9","type":"thread","by":"c","name":"C","at":"9"}';

const lines = (...l: string[]) => l.join('\n');
const format = lines('<!-- oxidian-format', 'o-1: red', '-->');

describe('findSections and readLines', () => {
	test('finds a section, with its offsets and lines; junk lines are kept as null', () => {
		const note = lines('Hi', '', '<!-- oxidian-comments', T, 'junk', M, '-->', '');
		const [section] = findSections(note);
		expect(section.from).toBe(4);
		expect(note.slice(section.closeFrom, section.to)).toBe('-->');
		expect(section.lines.map((l) => l.raw)).toEqual([T, 'junk', M]);
		expect(section.lines.map((l) => l.line?.id ?? null)).toEqual(['t1', null, 'm1']);
		expect(readLines(note).map((l) => l.id)).toEqual(['t1', 'm1']);
	});

	test('any number of sections are read, in order', () => {
		const note = lines('Hi', '', '<!-- oxidian-comments', T, '-->', '', format, '', '<!-- oxidian-comments', M, '-->');
		expect(findSections(note)).toHaveLength(2);
		expect(readLines(note).map((l) => l.id)).toEqual(['t1', 'm1']);
	});

	test('a section inside a fenced code block is an example, not a section', () => {
		for (const fence of ['```', '~~~~']) {
			const note = lines(fence + 'md', '<!-- oxidian-comments', T, '-->', fence, '', '<!-- oxidian-comments', M, '-->');
			expect(readLines(note).map((l) => l.id)).toEqual(['m1']);
		}
	});

	test('an opening line with no --> is not a section; nor is an indented code line', () => {
		expect(findSections(lines('<!-- oxidian-comments', T))).toEqual([]);
		expect(findSections(lines('    <!-- oxidian-comments', T, '-->'))).toEqual([]);
	});

	test('CRLF text: offsets exclude the \\r', () => {
		const note = 'Hi\r\n\r\n<!-- oxidian-comments\r\n' + T + '\r\n-->\r\n';
		const [section] = findSections(note);
		expect(section.lines[0].raw).toBe(T);
		expect(section.lines[0].line?.id).toBe('t1');
	});
});

describe('noteTextEnd', () => {
	test('just after the last line of text before the sections that end the note', () => {
		expect(noteTextEnd(lines('Hi', '', format))).toBe(3);
		expect(noteTextEnd(lines('Hi', 'there', '', '', '<!-- oxidian-comments', T, '-->', '', format, ''))).toBe(9);
		expect(noteTextEnd('Hi\n\n\n')).toBe(3);
		expect(noteTextEnd('Hi')).toBe(2);
		expect(noteTextEnd('')).toBe(0);
		expect(noteTextEnd(format)).toBe(0);
	});

	test('a section with text after it is not part of the stretch', () =>
		expect(noteTextEnd(lines('Hi', '', format, 'more', ''))).toBe(lines('Hi', '', format, 'more', '').length));
});

describe('oxidianStretch', () => {
	/** A note's lines with their offsets, as an editor gives them. */
	const withOffsets = (text: string) => {
		let from = 0;
		return text.split('\n').map((line) => {
			const out = { text: line, from };
			from += line.length + 1;
			return out;
		});
	};
	const stretch = (text: string, start?: number) => oxidianStretch(withOffsets(text), start);
	const comments = lines('<!-- oxidian-comments', T, '-->');

	test('each section alone ends the note', () => {
		expect(stretch(lines('Hi', '', format))).toEqual({ firstLine: 2, from: 4, comments: false, format: true });
		expect(stretch(lines('Hi', '', comments, ''))).toEqual({ firstLine: 2, from: 4, comments: true, format: false });
	});

	test('both, in either order, are one stretch from the first', () => {
		expect(stretch(lines('Hi', '', comments, '', format))).toEqual({ firstLine: 2, from: 4, comments: true, format: true });
		expect(stretch(lines('Hi', '', format, '', '', comments))).toEqual({ firstLine: 2, from: 4, comments: true, format: true });
	});

	test('a section followed by text is not in it; one inside a code block is not a section', () => {
		expect(stretch(lines('Hi', '', format, 'more'))).toBeNull();
		expect(stretch(lines('Hi', '', format, 'more', '', comments))).toEqual({ firstLine: 7, from: lines('Hi', '', format, 'more', '').length + 1, comments: true, format: false });
		expect(stretch(lines('```', format, '```'))).toBeNull();
		expect(stretch('Hi')).toBeNull();
	});

	test('read from a given line, a fence still open above the stretch cannot hide it', () => {
		const note = lines('Hi', '```', 'code', '', comments);
		expect(stretch(note)).toBeNull();
		expect(stretch(note, 4)).toEqual({ firstLine: 4, from: lines('Hi', '```', 'code', '').length + 1, comments: true, format: false });
	});
});

describe('appendLines', () => {
	test('one insert into the first section, just before its -->', () => {
		const note = lines('Hi', '', '<!-- oxidian-comments', T, '-->', '', '<!-- oxidian-comments', M, '-->', '');
		const edit = appendLines(note, [reply]);
		expect(edit).toEqual({ from: note.indexOf('-->'), to: note.indexOf('-->'), insert: R + '\n' });
		expect(applyEdits(note, [edit])).toBe(lines('Hi', '', '<!-- oxidian-comments', T, R, '-->', '', '<!-- oxidian-comments', M, '-->', ''));
	});

	test('several lines in one insert, with the note\'s CRLF endings', () => {
		const note = 'Hi\r\n\r\n<!-- oxidian-comments\r\n' + T + '\r\n-->\r\n';
		expect(applyEdits(note, [appendLines(note, [reply, thread])])).toBe('Hi\r\n\r\n<!-- oxidian-comments\r\n' + T + '\r\n' + R + '\r\n' + T9 + '\r\n-->\r\n');
	});

	test('with no section: a new one where the note\'s text ends, with its own blank line', () => {
		expect(applyEdits('Hi\n', [appendLines('Hi\n', [thread])])).toBe(lines('Hi', '', '<!-- oxidian-comments', T9, '-->', ''));
		expect(applyEdits('Hi', [appendLines('Hi', [thread])])).toBe(lines('Hi', '', '<!-- oxidian-comments', T9, '-->', ''));
		expect(applyEdits('', [appendLines('', [thread])])).toBe(lines('<!-- oxidian-comments', T9, '-->', ''));
		expect(applyEdits('Hi\n\n\n', [appendLines('Hi\n\n\n', [thread])])).toBe(lines('Hi', '', '<!-- oxidian-comments', T9, '-->', '', '', ''));
	});

	test('a new section goes before a format section that ends the note', () => {
		const note = lines('Hi', '', format, '');
		const edit = newSectionEdit(note, [thread]);
		expect(edit.from).toBe(3);
		expect(applyEdits(note, [edit])).toBe(lines('Hi', '', '<!-- oxidian-comments', T9, '-->', '', format, ''));
	});

	test('a note that is only a format section: the new section goes first, with a blank line between', () =>
		expect(applyEdits(format, [newSectionEdit(format, [thread])])).toBe(lines('<!-- oxidian-comments', T9, '-->', '', format)));

	test('the new section keeps its own blank line when the format section is removed elsewhere', () => {
		const note = lines('Hi', '', format, '');
		const withSection = applyEdits(note, [newSectionEdit(note, [thread])]);
		// The other device removes the format section with the blank line above it: `\n` + format + `\n`.
		const formatAt = withSection.indexOf(format);
		const removed = withSection.slice(0, formatAt - 1) + withSection.slice(formatAt + format.length + 1);
		expect(removed).toBe(lines('Hi', '', '<!-- oxidian-comments', T9, '-->', ''));
	});
});

describe('removeLines and replaceLine', () => {
	const note = lines('Hi', '', '<!-- oxidian-comments', T, M, '-->', '', '<!-- oxidian-comments', R, M, '-->', '');

	test('removes every line with a given id, in every section, line ending included', () => {
		const edits = removeLines(note, ['m1']);
		expect(edits).toHaveLength(2);
		expect(applyEdits(note, edits)).toBe(lines('Hi', '', '<!-- oxidian-comments', T, '-->', '', '<!-- oxidian-comments', R, '-->', ''));
		expect(removeLines(note, ['nope'])).toEqual([]);
	});

	test('rewriting a line replaces the first with that id and removes the others', () => {
		const edited: MessageLine = { id: 'm1', type: 'message', thread: 't1', by: 'a', name: 'A', at: '1', text: 'z', edited: '5' };
		const E = '{"id":"m1","type":"message","thread":"t1","by":"a","name":"A","at":"1","text":"z","edited":"5"}';
		expect(applyEdits(note, replaceLine(note, edited))).toBe(lines('Hi', '', '<!-- oxidian-comments', T, E, '-->', '', '<!-- oxidian-comments', R, '-->', ''));
		expect(replaceLine(note, { ...edited, id: 'gone' })).toEqual([]);
	});

	test('applyEdits refuses overlapping edits', () =>
		expect(() => applyEdits('abcdef', [{ from: 1, to: 4, insert: '' }, { from: 3, to: 5, insert: '' }])).toThrow('overlapping'));
});

test('endsInsideCodeFence: an unclosed fence at the end refuses comments; closed fences and examples do not', () => {
	expect(endsInsideCodeFence('Text\n```js\nconst a = 1\n')).toBe(true);
	expect(endsInsideCodeFence('Text\n~~~~\ncode\n~~~\n')).toBe(true);
	expect(endsInsideCodeFence('Text\n```js\nconst a = 1\n```\n')).toBe(false);
	expect(endsInsideCodeFence('Text\n~~~~\ncode\n~~~~~\n')).toBe(false);
	expect(endsInsideCodeFence('Just text\n')).toBe(false);
});
