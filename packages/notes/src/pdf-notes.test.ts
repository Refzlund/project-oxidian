import { describe, expect, test } from 'bun:test';
import { applyEdits } from '@oxidian/comments/section';
import { idsIn, joinPdfNotes, pdfOfNote } from './pdf-notes';

/** A header's fields, and what an annotations note may hold beside its marks. */
interface Parts {
	header?: Record<string, unknown> | null;
	/** Lines of the block after its header: marks as objects, others as they are. */
	lines?: (Record<string, unknown> | string)[];
	/** The text section's pages. */
	words?: [string, string][];
	/** Properties beside the PDF's, as lines. */
	properties?: string[];
	/** What stands after the text section. */
	after?: string;
}

const hash = 'a'.repeat(64);
const mark = (id: string, more: Record<string, unknown> = {}) => ({ id, type: 'stroke', page: 1, map: 0, x: 1, ...more });
const comment = (id: string, type: string, more: Record<string, unknown> = {}) => JSON.stringify({ id, type, by: 'p1', name: 'Ann', at: '2026-01-01T00:00:00.000Z', ...more });
const comments = (...lines: string[]) => `\n<!-- oxidian-comments\n${lines.join('\n')}\n-->\n`;

/** An annotations note as the plugin writes one. */
function note({ header = { version: 1, pageMap: 0, remaps: [] }, lines = [], words = [], properties = [], after = '' }: Parts = {}): string {
	const block = [...(header ? [header] : []), ...lines].map((line) => (typeof line === 'string' ? line : JSON.stringify(line)));
	const section = ['<!-- oxidian-pdf-text -->', '', ...words.flatMap(([label, text]) => [label, '', text, '']), '<!-- /oxidian-pdf-text -->'];
	return ['---', 'oxidian-pdf: "[[Paper.pdf]]"', ...properties, '---', '```oxidian-pdf', ...block, '```', '', ...section, ''].join('\n') + after;
}

/** The joined text, once it is sure that the edits give it, and that joining again, or the other way round, changes nothing. */
function joined(into: string, from: string, gone = new Set<string>()): string {
	const deleted = { ids: gone, complete: true };
	const result = joinPdfNotes(into, from, deleted)!;
	expect(result).not.toBeNull();
	expect(result.edits.reduce((text, edit) => applyEdits(text, [edit]), into)).toBe(result.text);
	expect(joinPdfNotes(result.text, from, deleted)).toMatchObject({ text: result.text, edits: [] });
	expect(joinPdfNotes(result.text, into, deleted)!.edits).toEqual([]);
	return result.text;
}

describe('two annotations notes of one PDF', () => {
	test('become one with every mark once, the note that stays first', () => {
		expect(joined(note({ lines: [mark('a'), mark('b')] }), note({ lines: [mark('c'), mark('b'), mark('d')] }))).toBe(note({ lines: [mark('a'), mark('b'), mark('c'), mark('d')] }));
	});

	test('three join in any order to the same marks', () => {
		const notes = ['a', 'b', 'c'].map((id) => note({ lines: [mark(id)] }));
		for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
			const [first, second, third] = order.map((n) => notes[n]);
			expect([...idsIn(joined(joined(first, second), third))].sort()).toEqual(['a', 'b', 'c']);
		}
	});

	test('a mark both have differently stays as the note that stays has it, the other version unseen after the marks', () => {
		const into = note({ lines: [mark('a', { x: 1 }), mark('b')] });
		const text = joined(into, note({ lines: [mark('a', { x: 2 }), mark('c')] }));
		expect(text).toBe(note({ lines: [mark('a', { x: 1 }), mark('b'), mark('c'), mark('a', { x: 2 })] }));
	});

	test('says whether a mark of the other is kept out of sight, which one that was deleted is not', () => {
		const into = note({ lines: [mark('a', { x: 1 })] });
		const hides = (other: string, deleted?: Parameters<typeof joinPdfNotes>[2]) => joinPdfNotes(into, other, deleted)!.hides;
		expect(hides(note({ lines: [mark('a', { x: 2 })] }))).toBe(true);
		expect(hides(note({ lines: [mark('a', { x: 1 }), mark('b')] }), { ids: new Set(['b']), complete: true })).toBe(false);
		expect(hides(note({ after: '\nWords.\n' }))).toBe(false);
	});

	test('the same mark with its fields in another order is the same', () => {
		const into = note({ lines: ['{"id":"a","type":"stroke","page":1,"at":{"x":1,"y":2}}'] });
		expect(joined(into, note({ lines: ['{"type":"stroke","at":{"y":2,"x":1},"id":"a","page":1}'] }))).toBe(into);
	});

	test('a mark deleted from the note that stays is not put back, nor are its words', () => {
		const into = note({ lines: [mark('b')] });
		const from = note({ lines: [mark('a'), mark('c')], words: [['p. 1', 'the deleted one']] });
		expect(joined(into, from, new Set(['a']))).toBe(note({ lines: [mark('b'), mark('c')] }));
	});

	test('a mark deleted and then put back by its maker is there once', () => {
		const into = note({ lines: [mark('a')] });
		expect(joined(into, into, new Set(['a']))).toBe(into);
	});

	test('new marks go before lines nobody can read, which are kept once', () => {
		const into = note({ lines: [mark('a'), 'half a li'] });
		const from = note({ lines: [mark('b'), 'half a li', '{"cut":'] });
		expect(joined(into, from)).toBe(note({ lines: [mark('a'), mark('b'), 'half a li', '{"cut":'] }));
	});

	test('what the header lacks is taken over, and what it has stays', () => {
		const into = note({ header: { version: 1, look: 'sepia', pageMap: 0, remaps: [] }, lines: [mark('a')] });
		const from = note({ header: { version: 1, sha256: hash, pages: 3, look: 'theme', pageMap: 0, remaps: [] }, lines: [mark('b')] });
		expect(joined(into, from)).toBe(note({ header: { version: 1, look: 'sepia', pageMap: 0, remaps: [], sha256: hash, pages: 3 }, lines: [mark('a'), mark('b')] }));
	});

	test('a header that stands below a mark, and one that is missing', () => {
		const header = { version: 1, pageMap: 0, remaps: [] };
		const from = note({ header: { ...header, pages: 3 }, lines: [mark('b')] });
		expect(joined(note({ header: null, lines: [mark('a'), header] }), from)).toBe(note({ header: null, lines: [mark('a'), mark('b'), { ...header, pages: 3 }] }));
		expect(joined(note({ header: null, lines: [mark('a')] }), from)).toBe(note({ header: { ...header, pages: 3 }, lines: [mark('a'), mark('b')] }));
		expect(joined(note({ header: null }), from)).toBe(from);
	});

	test('a note made for comments first gets the block of the other', () => {
		const into = '---\noxidian-pdf: "[[Paper.pdf]]"\n---\n' + comments(comment('t1', 'thread'));
		const from = note({ lines: [mark('a')], words: [['p. 1', 'word']] });
		const text = joined(into, from);
		expect(text).toBe(note({ lines: [mark('a')], words: [['p. 1', 'word']], after: comments(comment('t1', 'thread')) }));
		expect(joined(from, into)).toBe(text);
	});

	test('a note with Windows line endings keeps them', () => {
		const crlf = (text: string) => text.replace(/\n/g, '\r\n');
		const [into, from] = [note({ lines: [mark('a')], words: [['p. 1', 'one']] }), note({ lines: [mark('b')], words: [['p. 2', 'two']], after: `\nmine\n${comments(comment('t1', 'thread'))}` })];
		const text = joined(into, from);
		expect(joined(crlf(into), from)).toBe(crlf(text));
		expect(joined(into, crlf(from))).toBe(text);
	});
});

describe('the words search finds', () => {
	test('go under their page, in the order of the pages', () => {
		const into = note({ lines: [mark('a')], words: [['p. 2', '> two'], ["Couldn't place", '> lost']] });
		const from = note({ lines: [mark('b')], words: [['p. 1', '> one'], ['p. 2', '> two\n\nand a note'], ['p. 10', 'ten'], ["Couldn't place", '> gone']] });
		expect(joined(into, from)).toBe(
			note({ lines: [mark('a'), mark('b')], words: [['p. 1', '> one'], ['p. 2', '> two\n\n> two\n\nand a note'], ['p. 10', 'ten'], ["Couldn't place", '> lost\n\n> gone']] })
		);
	});

	test('are left as they were when a mark of the other note is not shown', () => {
		const into = note({ lines: [mark('a', { x: 1 })], words: [['p. 1', 'mine']] });
		const from = note({ lines: [mark('a', { x: 2 }), mark('b')], words: [['p. 1', 'theirs']] });
		expect(joined(into, from)).toBe(note({ lines: [mark('a', { x: 1 }), mark('b'), mark('a', { x: 2 })], words: [['p. 1', 'mine']] }));
	});
});

describe('what else the notes hold', () => {
	test('comments are joined line by line, both versions of an edited one', () => {
		const first = [comment('t1', 'thread'), comment('m1', 'message', { thread: 't1', text: 'hi' })];
		const edited = comment('m1', 'message', { thread: 't1', text: 'hi there', edited: '2026-01-02T00:00:00.000Z' });
		const into = note({ after: comments(...first) });
		expect(joined(into, note({ after: comments(first[0], edited, 'a newer line') }))).toBe(note({ after: comments(...first, edited, 'a newer line') }));
		expect(joined(note(), into)).toBe(into);
	});

	test('a deleted thread stays deleted, its replies too', () => {
		const into = note({ after: comments(comment('t2', 'thread')) });
		const from = note({ after: comments(comment('t1', 'thread'), comment('m1', 'message', { thread: 't1', text: 'hi' }), comment('m2', 'message', { thread: 't2', text: 'yes' })) });
		expect(joined(into, from, new Set(['t1']))).toBe(note({ after: comments(comment('t2', 'thread'), comment('m2', 'message', { thread: 't2', text: 'yes' })) }));
	});

	test('what a person wrote in the note is carried over once', () => {
		const into = note({ lines: [mark('a')], after: '\nMy words.\n' + comments(comment('t1', 'thread')) });
		const text = joined(into, note({ after: '\nTheirs.\n\nMore.\n' }));
		expect(text).toBe(note({ lines: [mark('a')], after: '\nMy words.\n\nTheirs.\n\nMore.\n' + comments(comment('t1', 'thread')) }));
	});

	test('words of theirs that are a part of others, or a mark’s, are carried over too', () => {
		const marked = { lines: [mark('a', { text: '#exam' })], words: [['p. 1', '#exam']] as [string, string][] };
		const into = note({ ...marked, after: '\n#exam-2026 for the course\n' });
		const after = '\n#exam-2026 for the course\n\n#exam\n';
		expect(joined(into, note({ after: '\n#exam\n' }))).toBe(note({ ...marked, after }));
		expect(joined(note({ after }), note({ after: '\n#exam\n' }))).toBe(note({ after }));
	});

	test('properties of the same names and values are no hindrance, and ones the other lacks stay', () => {
		const into = note({ lines: [mark('a')], properties: ['tags:', '  - x'] });
		const both = note({ lines: [mark('a'), mark('b')], properties: ['tags:', '  - x'] });
		expect(joined(into, note({ lines: [mark('b')], properties: ['tags:', '  - x'] }))).toBe(both);
		expect(joined(into, note({ lines: [mark('b')] }))).toBe(both);
	});
});

describe('two notes that can’t be one', () => {
	const plain = note({ lines: [mark('a')] });
	const cases: [string, string, string][] = [
		['marks placed on another version of the PDF', note({ header: { version: 1, sha256: hash, pageMap: 0, remaps: [] } }), note({ header: { version: 1, sha256: 'b'.repeat(64), pageMap: 0, remaps: [] } })],
		['a PDF with another number of pages', note({ header: { version: 1, pages: 3 } }), note({ header: { version: 1, pages: 4 } })],
		['pages numbered anew in one', plain, note({ header: { version: 1, pageMap: 1, remaps: [{ id: 'r' }] } })],
		['two parts of a note cut by its size', note({ header: { version: 1, part: '1-50' } }), note({ header: { version: 1, part: '51-100' } })],
		['a block that never ends', plain, plain.replace('\n```\n', '\n')],
		['a block that never ends in the one that stays', plain.replace('\n```\n', '\n'), plain],
		['a second block', plain, plain + '\n```oxidian-pdf\n{"version":1}\n```\n'],
		['another property', plain, note({ properties: ['tags: x'] })],
		['formatted text', plain, note({ after: '\nred\n\n<!-- oxidian-format\n{}\n-->\n' })],
		['a line that would end the block', plain, plain.replace('```oxidian-pdf', '````oxidian-pdf').replace('\n```\n', '\n~~~\n```\n````\n')],
		['a code block left open at the end', plain + '\n```js\n', note({ after: comments(comment('t1', 'thread')) })]
	];
	for (const [what, into, from] of cases) test(what, () => expect(joinPdfNotes(into, from)).toBeNull());
});

describe('where not every deletion is known', () => {
	const into = note({ lines: [mark('a'), mark('b')] });

	test('notes with nothing in common are joined', () => {
		expect(joinPdfNotes(into, note({ lines: [mark('c')] }))!.text).toBe(note({ lines: [mark('a'), mark('b'), mark('c')] }));
	});

	test('a mark that may have been deleted keeps the two apart', () => {
		const from = note({ lines: [mark('a'), mark('c')] });
		expect(joinPdfNotes(into, from)).toBeNull();
		expect(joinPdfNotes(into, from, { ids: new Set(['x']), complete: false })).toBeNull();
		expect(joinPdfNotes(into, from, { ids: new Set(['c']), complete: false })!.text).toBe(into);
	});

	test('a comment too', () => {
		const talk = (...ids: string[]) => note({ after: comments(...ids.map((id) => comment(id, 'thread'))) });
		expect(joinPdfNotes(talk('t1'), talk('t1', 't2'))).toBeNull();
		expect(joinPdfNotes(talk('t1'), talk('t2'))!.text).toBe(talk('t1', 't2'));
	});

	test('one that has nothing the other lacks changes nothing', () => {
		expect(joinPdfNotes(into, note({ lines: [mark('a')] }))).toEqual({ text: into, edits: [], hides: false });
	});
});

test('the PDF an annotations note belongs to', () => {
	expect(pdfOfNote('Papers/Paper.pdf.annotations.md')).toBe('Papers/Paper.pdf');
	expect(pdfOfNote('Paper.PDF.annotations 51-100.md')).toBe('Paper.PDF');
	for (const path of ['Paper.pdf', 'Paper.annotations.md', 'Paper.pdf.annotations (Ann).md', 'Paper.pdf.annotations.md.bak']) expect(pdfOfNote(path)).toBeNull();
});
