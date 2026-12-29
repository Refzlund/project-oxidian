import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { applyChange, changesBetween, fileOfKey, frontmatterEnd, joinTexts, layoutText, segmentKey, setSegmentsText } from './segments';

const sizes = { target: 100, splitAt: 200, hardCap: 400 };
const lines = (n: number, w = 19) => Array.from({ length: n }, (_, i) => `${String(i).padStart(4, '0')}${'x'.repeat(w - 4)}\n`).join('');

function segs(...pieces: string[]): Y.Text[] {
	return pieces.map((p) => {
		const d = new Y.Doc();
		const t = d.getText('content');
		t.insert(0, p);
		return t;
	});
}

test('keys', () => {
	expect(segmentKey('abc', 3)).toBe('abc~3');
	expect(fileOfKey('abc~3')).toBe('abc');
	expect(fileOfKey('abc')).toBe('abc');
});

test('a small note is one segment; a large one is cut at line starts near the target, and joins back exactly', () => {
	expect(layoutText('short', sizes)).toEqual(['short']);
	const text = lines(60);
	const pieces = layoutText(text, sizes)!;
	expect(pieces.join('')).toBe(text);
	expect(pieces.length).toBeGreaterThan(5);
	for (const p of pieces.slice(0, -1)) {
		expect(p.endsWith('\n')).toBe(true);
		expect(p.length).toBeGreaterThanOrEqual(sizes.target / 2);
		expect(p.length).toBeLessThanOrEqual(sizes.hardCap);
	}
});

test('frontmatter stays whole in the first segment; over the hard cap there is no layout', () => {
	const fm = `---\ntitle: x\nlong: ${'y'.repeat(150)}\n---\n`;
	const text = fm + lines(40);
	const pieces = layoutText(text, sizes)!;
	expect(pieces[0].startsWith(fm)).toBe(true);
	expect(frontmatterEnd(text)).toBe(fm.length);
	expect(layoutText(`---\nbig: ${'z'.repeat(500)}\n---\nbody`, sizes)).toBeNull();
});

test('cuts avoid code blocks when there is room, and fall back mid-line for one huge line', () => {
	const text = lines(4) + '```\n' + lines(6) + '```\n' + lines(20);
	for (const [i, p] of (layoutText(text, sizes) ?? []).entries()) {
		if (i === 0) continue;
		const before = layoutText(text, sizes)!.slice(0, i).join('');
		const opened = (before.match(/^```/gm) ?? []).length % 2;
		expect(opened).toBe(0);
		expect(p.length).toBeGreaterThan(0);
	}
	const blob = 'A'.repeat(1000);
	const pieces = layoutText(blob, sizes)!;
	expect(pieces.join('')).toBe(blob);
	expect(Math.max(...pieces.map((p) => p.length))).toBeLessThanOrEqual(sizes.hardCap);
	// Never inside a two-unit character or between \r and \n.
	const emoji = '😀'.repeat(400);
	for (const p of layoutText(emoji, sizes)!) expect(/^[\uDC00-\uDFFF]/.test(p)).toBe(false);
	const crlf = 'ab\r\n'.repeat(300);
	for (const p of layoutText(crlf, sizes)!) expect(p.startsWith('\n')).toBe(false);
});

test('an edit to the whole note lands in the right segments; at a boundary, the earlier one', () => {
	const t = segs('aaa\n', 'bbb\n', 'ccc\n');
	applyChange(t, 4, 4, 'X', 'test');
	expect(t.map((x) => x.toString())).toEqual(['aaa\nX', 'bbb\n', 'ccc\n']);
	// A deletion across a boundary takes from both, and the insertion goes where it starts.
	applyChange(t, 3, 7, 'Y', 'test');
	expect(t.map((x) => x.toString())).toEqual(['aaaY', 'b\n', 'ccc\n']);
	// Across three segments.
	applyChange(t, 2, 10, '', 'test');
	expect(joinTexts(t)).toBe('aa');
	// At the very end.
	applyChange(t, joinTexts(t).length, joinTexts(t).length, 'END', 'test');
	expect(joinTexts(t)).toBe('aaEND');
});

test('a whole new text (from the disk) becomes small edits in the segments it changes', () => {
	const t = segs('one\n', 'two\n', 'three\n');
	const docs = t.map((x) => x.doc!);
	let updates = 0;
	for (const d of docs) d.on('update', () => updates++);
	setSegmentsText(t, 'one\ntwo, edited\nthree\n', 'disk');
	expect(t.map((x) => x.toString())).toEqual(['one\n', 'two, edited\n', 'three\n']);
	expect(updates).toBe(1);
});

test('changing one emoji to another never splits a character (both halves of a pair go together)', () => {
	const pairs: [string, string][] = [
		['mood: \u{1F600}\n', 'mood: \u{1F603}\n'],
		['\u{1F600}', '\u{1F603}'],
		['a\u{1F600}\u{1F600}b', 'a\u{1F600}\u{1F603}b'],
		['\u{1F600} end', '\u{1F603} end'],
		['x\u{1F4C5}y', 'x\u{1F4C6}y']
	];
	for (const [from, to] of pairs) {
		const a = new Y.Doc();
		a.getText('t').insert(0, from);
		const b = new Y.Doc();
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
		a.on('update', (u: Uint8Array) => Y.applyUpdate(b, u));
		setSegmentsText([a.getText('t')], to, 'disk');
		expect(a.getText('t').toString()).toBe(to);
		expect(b.getText('t').toString()).toBe(to);
		expect(b.getText('t').toString()).not.toContain('\uFFFD');
	}
});

/** Two documents that start from the same `base`; each sees the other's updates only when `exchange` runs. */
function pair(base: string): { a: Y.Text; b: Y.Text; exchange: () => void } {
	const docA = new Y.Doc();
	docA.getText('content').insert(0, base);
	const docB = new Y.Doc();
	Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
	const exchange = () => {
		Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA, Y.encodeStateVector(docB)));
		Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA)));
	};
	return { a: docA.getText('content'), b: docB.getText('content'), exchange };
}

const commentedNote = ['# Title\n', 'line two\n', ...Array.from({ length: 20 }, (_, i) => `body ${i}\n`), '<!-- oxidian-comments\n', 'c1: first\n', 'c2: second\n', '-->\n'].join('');

test('a whole-file write that changed two distant places keeps a concurrent edit between them in place', () => {
	const { a, b, exchange } = pair(commentedNote);
	// A drawing view rewrites the file: line two changed, a comment appended before the closing -->.
	setSegmentsText([a], commentedNote.replace('line two\n', 'line two, edited\n').replace('-->\n', 'c3: from A\n-->\n'), 'disk');
	// Meanwhile another device replies to the first comment.
	const replyAt = b.toString().indexOf('c2: second');
	b.insert(replyAt, 'c1.1: reply from B\n');
	exchange();

	const expected = commentedNote.replace('line two\n', 'line two, edited\n').replace('c2: second\n-->\n', 'c1.1: reply from B\nc2: second\nc3: from A\n-->\n');
	expect(a.toString()).toBe(expected);
	expect(b.toString()).toBe(expected);
});

test('a whole-file write and a concurrent insert at the same place both survive, once each', () => {
	const { a, b, exchange } = pair(commentedNote);
	setSegmentsText([a], commentedNote.replace('line two\n', 'line two, edited\n').replace('-->\n', 'c3: from A\n-->\n'), 'disk');
	b.insert(b.toString().lastIndexOf('-->'), 'c3: from B\n');
	exchange();

	expect(a.toString()).toBe(b.toString());
	const result = a.toString();
	expect(result).toContain('line two, edited\n');
	expect(result.split('c3: from A\n').length - 1).toBe(1);
	expect(result.split('c3: from B\n').length - 1).toBe(1);
	expect(result.split('body 7\n').length - 1).toBe(1);
	expect(result.endsWith('-->\n')).toBe(true);
	// Everything but the three changed lines is the base, in order.
	expect(result.replace('line two, edited\n', 'line two\n').replace('c3: from A\n', '').replace('c3: from B\n', '')).toBe(commentedNote);
});

test('a single small edit is one minimal delete and insert', () => {
	const doc = new Y.Doc();
	const t = doc.getText('content');
	t.insert(0, commentedNote);
	const deltas: unknown[] = [];
	t.observe((e) => deltas.push(e.delta));
	setSegmentsText([t], commentedNote.replace('body 7\n', 'body 8\n'), 'disk');
	const at = commentedNote.indexOf('body 7') + 'body '.length;
	expect(deltas).toEqual([[{ retain: at }, { delete: 1 }, { insert: '8' }]]);
});

test('two changed runs in different segments: one update per changed document, none for the others', () => {
	// Two runs in the first segment, one in the last.
	const t = segs('one\ntwo\nthree\n', 'four\nfive\n', 'six\nseven\n');
	const updates = t.map(() => 0);
	t.forEach((x, i) => x.doc!.on('update', () => updates[i]++));
	setSegmentsText(t, 'ONE\ntwo\nTHREE\nfour\nfive\nsix\nSEVEN\n', 'disk');
	expect(t.map((x) => x.toString())).toEqual(['ONE\ntwo\nTHREE\n', 'four\nfive\n', 'six\nSEVEN\n']);
	expect(updates).toEqual([1, 0, 1]);
});

test('changesBetween: one change per changed run of lines, in order, in offsets of the old text', () => {
	expect(changesBetween('a\nb\nc\nd\n', 'a\nB\nc\nD\n')).toEqual([
		{ at: 2, remove: 1, insert: 'B' },
		{ at: 6, remove: 1, insert: 'D' }
	]);
	// Lines added and removed, no trailing newline, CRLF.
	expect(changesBetween('a\r\nb\r\nc', 'a\r\nx\r\nb\r\n')).toEqual([
		{ at: 3, remove: 0, insert: 'x\r\n' },
		{ at: 6, remove: 1, insert: '' }
	]);
	expect(changesBetween('same', 'same')).toEqual([]);
	expect(changesBetween('', 'new\n')).toEqual([{ at: 0, remove: 0, insert: 'new\n' }]);
});

test('every changed run applies exactly, whatever the texts (randomised)', () => {
	let seed = 7;
	const rnd = (n: number) => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return seed % n;
	};
	const pool = ['a\n', 'b\n', 'c\n', '\n', 'x', '\u{1F600}\n', 'r\r\n'];
	const make = () => Array.from({ length: rnd(12) }, () => pool[rnd(pool.length)]).join('');
	for (let round = 0; round < 3000; round++) {
		const from = make();
		const to = make();
		let cut = rnd(from.length + 1);
		// Segments never split a two-unit character.
		if (cut > 0 && cut < from.length && /[\uDC00-\uDFFF]/.test(from[cut])) cut--;
		const t = segs(from.slice(0, cut), from.slice(cut));
		setSegmentsText(t, to, 'disk');
		expect(joinTexts(t)).toBe(to);
	}
});

test('a line written whole takes the empty line along that it ends with, so nothing lands behind it', () => {
	const { a, b, exchange } = pair('```\nold\n\nwords\n');
	setSegmentsText([a], '```\nnew\nwords\n', 'view', true);
	setSegmentsText([b], '```\nold\nwords\n', 'view', true);
	exchange();
	expect(a.toString()).toBe(b.toString());
	expect(a.toString()).not.toContain('newwords');
});

for (const eol of ['\n', '\r\n'])
	test(`an empty line taken out leaves the line before it alone (${eol === '\n' ? 'plain' : 'Windows'} line endings)`, () => {
		const lines = (...all: string[]) => all.map((line) => line + eol).join('');
		const { a, b, exchange } = pair(lines('```', 'one', 'two', 'three', '', '```'));
		setSegmentsText([a], lines('```', 'ONE', 'two', 'three', '```'), 'view', true);
		setSegmentsText([b], lines('```', 'one', 'TWO', 'three', '```'), 'view', true);
		exchange();
		expect(a.toString()).toBe(b.toString());
		expect(a.toString()).toBe(lines('```', 'ONE', 'TWO', 'three', '```'));
	});

test('a line whose line ending alone changes, with an empty line taken out after it, is still a line of its own', () => {
	const { a, b, exchange } = pair('```\none\r\n\n```\n');
	for (const text of [a, b]) setSegmentsText([text], '```\none\n```\n', 'view', true);
	exchange();
	expect(a.toString()).toBe('```\none\none\n```\n');
	expect(b.toString()).toBe(a.toString());
});

test('empty lines with other line endings than the lines around them: what is changed above is no change of the line before them', () => {
	// (The end of the closing fence's line, `\n`, is that of an empty line further down, too.)
	expect(changesBetween('one\n```\r\n<!-- a -->\n\n\n<!-- a -->\n', 'one\ntwo\n```\r\n<!-- a -->\n', true)).toEqual([
		{ at: 4, remove: 0, insert: 'two\n' },
		{ at: 9, remove: 13, insert: '' }
	]);
});

test('lines too different to diff cheaply still apply, as one replacement', () => {
	const from = Array.from({ length: 1500 }, (_, i) => `old ${i}\n`).join('');
	const to = Array.from({ length: 1500 }, (_, i) => `new ${i}\n`).join('');
	expect(changesBetween(from, to)).toHaveLength(1);
	const t = segs(from);
	setSegmentsText(t, to, 'disk');
	expect(joinTexts(t)).toBe(to);
});

test('changesBetween with whole lines: each changed line is replaced whole, never edited inside', () => {
	const from = '{"id":"a","x":40}\n{"id":"b","x":1}\n';
	expect(changesBetween(from, from.replace('40', '25'), true)).toEqual([{ at: 0, remove: 18, insert: '{"id":"a","x":25}\n' }]);
	// Whole lines added or removed stay as they are.
	expect(changesBetween(from, from + '{"id":"c"}\n', true)).toEqual([{ at: 35, remove: 0, insert: '{"id":"c"}\n' }]);
	expect(changesBetween(from, '{"id":"b","x":1}\n', true)).toEqual([{ at: 0, remove: 18, insert: '' }]);
	// The last line without a line ending.
	expect(changesBetween('a\nb', 'a\nbc', true)).toEqual([{ at: 2, remove: 1, insert: 'bc' }]);
	// Two lines changed far apart: two replacements, the line between untouched.
	expect(changesBetween('a1\nb\nc1\n', 'a2\nb\nc2\n', true)).toEqual([
		{ at: 0, remove: 3, insert: 'a2\n' },
		{ at: 5, remove: 3, insert: 'c2\n' }
	]);
});

test('two documents replacing the same line at once each keep a whole line, never mixed letters', () => {
	const a = new Y.Doc();
	a.getText('t').insert(0, 'x=40\ny=1\n');
	const b = new Y.Doc();
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
	setSegmentsText([a.getText('t')], 'x=25\ny=1\n', 'view', true);
	setSegmentsText([b.getText('t')], 'x=70\ny=1\n', 'view', true);
	Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
	Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
	const lines = a.getText('t').toString().split('\n');
	expect(a.getText('t').toString()).toBe(b.getText('t').toString());
	expect(lines.filter((l) => l.startsWith('x=')).sort()).toEqual(['x=25', 'x=70']);
});

describe('a record with several lines, after people changed it at the same moment', () => {
	const recordOf = (line: string) => /^(\w+)=/.exec(line)?.[1] ?? null;
	/** Devices with the same text, each writing what `writes` says before it hears of the others; the text they all have afterwards. */
	function together(text: string, writes: string[]): string {
		const start = new Y.Doc();
		start.getText('t').insert(0, text);
		const docs = writes.map((to) => {
			const doc = new Y.Doc();
			Y.applyUpdate(doc, Y.encodeStateAsUpdate(start));
			setSegmentsText([doc.getText('t')], to, 'view', true, recordOf);
			expect(doc.getText('t').toString()).toBe(to);
			return doc;
		});
		const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
		for (const doc of docs) for (const update of updates) Y.applyUpdate(doc, update);
		expect(new Set(docs.map((doc) => doc.getText('t').toString())).size).toBe(1);
		return docs[0].getText('t').toString();
	}

	test('each leaves another line of it: it isn’t gone', () => {
		expect(together('v\nx=1\nx=2\ny=1\n', ['v\nx=1\ny=1\n', 'v\nx=2\ny=1\n'])).toMatch(/^v\n(x=1\nx=2|x=2\nx=1)\ny=1\n$/);
		// With another record between, too, and at the end of a text without a last line ending.
		expect(together('x=1\ny=1\nx=2\n', ['x=1\ny=1\n', 'y=1\nx=2\n'])).toMatch(/x=[12]/);
		expect(together('x=1\nx=2\nx=3', ['x=1', 'x=2\n', 'x=3'])).toMatch(/x=[123]/);
	});

	test('deleted by all, it’s gone', () => {
		expect(together('x=1\nx=2\ny=1\n', ['y=1\n', 'y=1\n'])).toBe('y=1\n');
	});

	test('only a record that loses a line is written anew', () => {
		const from = 'x=1\nx=2\ny=1\ny=2\nz=1\n';
		// (y keeps both of its lines, and z its one.)
		expect(changesBetween(from, 'x=1\ny=1\ny=2\nz=1\n', true, recordOf)).toEqual([{ at: 0, remove: 8, insert: 'x=1\n' }]);
		expect(changesBetween(from, 'x=2\ny=1\ny=2\nz=1\n', true, recordOf)).toEqual([{ at: 0, remove: 8, insert: 'x=2\n' }]);
		expect(changesBetween(from, 'x=1\nx=2\ny=1\ny=2\nz=2\n', true, recordOf)).toEqual([{ at: 16, remove: 4, insert: 'z=2\n' }]);
		expect(changesBetween('x=1\ny=1\nx=2\n', 'x=1\ny=1\n', true, recordOf)).toEqual([
			{ at: 0, remove: 4, insert: 'x=1\n' },
			{ at: 8, remove: 4, insert: '' }
		]);
	});

	test('in a text that may just lack lines, a record counts as changed when its first line says something else', () => {
		const from = 'x=1\nx=2\nx=3\ny=1\n';
		const changes = (to: string) => changesBetween(from, to, true, recordOf, true);
		expect(changes('x=1\ny=1\n')).toEqual([{ at: 4, remove: 8, insert: '' }]);
		expect(changes('x=1\ny=2\n')).toEqual([{ at: 4, remove: 12, insert: 'y=2\n' }]);
		expect(changes('x=2\ny=1\n')).toEqual([{ at: 0, remove: 12, insert: 'x=2\n' }]);
		// (Of two alike, below one that changed, the first goes with that one's line.)
		expect(changesBetween('y=1\nx=1\nx=1\nz=1\n', 'y=2\nx=1\nz=1\n', true, recordOf, true)).toEqual([{ at: 0, remove: 8, insert: 'y=2\n' }]);
	});

	test('only within a block: a copy of it further down keeps its own line', () => {
		const note = (a: string, b: string) => `\`\`\`oxidian-drawing\n${a}\`\`\`\nBetween\n\`\`\`oxidian-drawing\n${b}\`\`\`\n`;
		expect(changesBetween(note('x=1\n', 'x=1\n'), note('x=2\n', 'x=1\n'), true, recordOf)).toEqual([{ at: 19, remove: 4, insert: 'x=2\n' }]);
		expect(together(note('x=1\n', 'x=1\n'), [note('x=2\n', 'x=1\n'), note('x=1\n', 'x=3\n')])).toBe(note('x=2\n', 'x=3\n'));
		// (And one line in each block is one line, for tidying up too.)
		expect(together(note('x=1\nx=2\n', 'x=1\n'), [note('x=1\n', 'x=1\n'), note('x=2\n', 'x=1\n')])).toMatch(/^```oxidian-drawing\n(x=1\nx=2|x=2\nx=1)\n```\nBetween\n```oxidian-drawing\nx=1\n```\n$/);
		// A block put in with it, too.
		const two = '```\nx=1\nx=2\n```\n';
		expect(changesBetween(two, '```\nx=1\n```\n```\nx=1\n```\n', true, recordOf)).toEqual([{ at: 4, remove: 8, insert: 'x=1\n```\n```\nx=1\n' }]);
	});

	test('two whole drawings that were left one in the other are one block', () => {
		// (Told apart by the second opening line, each took out the line that the other left.)
		const both = '```oxidian-drawing\nx=1\n```oxidian-drawing\nx=2\ny=1\n```\n';
		const one = (...lines: string[]) => ['```oxidian-drawing', ...lines, '```', ''].join('\n');
		expect(together(both, [one('x=1', 'y=1'), one('x=2', 'y=1')])).toMatch(/^```oxidian-drawing\n(x=1\nx=2|x=2\nx=1)\ny=1\n```\n$/);
	});

	test('lines that everybody leaves side by side don’t become more', () => {
		// (Neither is taken for the other: a third, say, that can't be read.)
		let text = 'x=1\nx=old\ny=1\n';
		for (let i = 2; i < 8; i++) {
			text = together(text, [text.replace(/^x=\d+$/m, `x=${i}`), text.replace(/^x=\d+$/m, `x=${i}0`)]);
			// (Each shows the first and the old one.)
			const first = /^x=\d+$/m.exec(text)![0];
			text = `${first}\n${text.split('\n').filter((line) => !/^x=\d/.test(line)).join('\n')}`;
			expect(text.match(/x=old/g)).toHaveLength(1);
		}
	});

	test('two people who each change very many records leave the lines of all others alone, and lose none put in', () => {
		// (Too many for the diff that finds the least: 501 of 1,600 each, all over the text.)
		const records = Array.from({ length: 1600 }, (_, i) => `r${i}=0\n`);
		const writes = [0, 1].map((who) => records.map((line, i) => (i % 3 === who && i < 1503 ? `r${i}=${who + 1}\n` : line)).join('') + `new${who}=0\n`);
		const text = together(records.join(''), writes);
		const lines = text.trimEnd().split('\n');
		expect(new Set(lines).size).toBe(1602);
		expect(lines).toHaveLength(1602);
		expect(lines.filter((line) => line.endsWith('=1'))).toHaveLength(501);
		expect(lines.filter((line) => line.endsWith('=2'))).toHaveLength(501);
	});

	test('ordinary text around records is written as it always was', () => {
		// (Lines that look like a record's, but aren't among those written whole.)
		const from = 'x=1 is so\nx=2\nsome text\n```\ny=1\ny=2\n```\n';
		const to = 'x=2\nsome other text\n```\ny=3\n```\n';
		const inBlock = (c: { at: number }) => c.at >= from.indexOf('y=1');
		const outside = (changes: { at: number }[]) => changes.filter((c) => !inBlock(c));
		expect(outside(changesBetween(from, to, inBlock, recordOf))).toEqual(outside(changesBetween(from, to, inBlock)));

		// What each sends is the same, to the byte.
		const sent = (records?: typeof recordOf) => {
			const doc = new Y.Doc();
			doc.clientID = 7;
			doc.getText('t').insert(0, 'x=1 is so\nsome text\n');
			setSegmentsText([doc.getText('t')], 'x=5 is\nsome other text\n', 'rebase', () => false, records);
			return Y.encodeStateAsUpdate(doc);
		};
		expect(sent(recordOf)).toEqual(sent());
	});

	test('changed by one and deleted by the other at the same moment, it stays', () => {
		expect(together('x=1\ny=1\n', ['x=2\ny=1\n', 'y=1\n'])).toBe('x=2\ny=1\n');
		expect(together('x=1\nx=2\ny=1\n', ['x=2\ny=1\n', 'y=1\n'])).toBe('x=2\ny=1\n');
		// (One line, which the other leaves alone: deleted.)
		expect(together('x=1\ny=1\n', ['x=1\ny=2\n', 'y=1\n'])).toBe('y=2\n');
	});

	test('whatever they write in turn and at once, a record nobody deletes is always there', () => {
		let seed = 5;
		const rnd = (n: number) => Math.floor(((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32) * n);
		for (let round = 0; round < 2000; round++) {
			const docs = [0, 1, 2].map(() => new Y.Doc());
			docs[0].getText('t').insert(0, 'x=0\ny=0\n');
			const share = (from: Y.Doc, to: Y.Doc) => Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
			for (const doc of docs) share(docs[0], doc);
			for (let step = 0; step < 24; step++) {
				const doc = docs[rnd(3)];
				if (rnd(2)) {
					share(docs[rnd(3)], doc);
					continue;
				}
				// (As a view does: it shows the first line of each, changes one or neither, and writes one line for each.)
				const shown = new Map<string, string>();
				for (const line of doc.getText('t').toString().split('\n')) if (line && !shown.has(line[0])) shown.set(line[0], line);
				if (rnd(3)) shown.set('x', `x=${rnd(3)}`);
				const to = [...shown.values()].map((line) => `${line}\n`).join('');
				setSegmentsText([doc.getText('t')], to, 'view', true, recordOf);
				expect(doc.getText('t').toString()).toBe(to);
			}
			for (const from of docs) for (const to of docs) share(from, to);
			for (const to of docs) share(docs[2], to);
			const text = docs[2].getText('t').toString();
			expect(text).toMatch(/x=\d/);
			expect(text).toMatch(/y=\d/);
		}
	});
});

test('the frontmatter ends where Obsidian, and the facts reader, find it', () => {
	expect(frontmatterEnd('\uFEFF---\na: 1\n---\nbody')).toBe('\uFEFF---\na: 1\n---\n'.length);
	expect(frontmatterEnd('---\na: 1\n----\nbody')).toBe('---\na: 1\n----\n'.length);
	expect(frontmatterEnd('---\na: 1\n---x\nbody')).toBe('---\na: 1\n---x\n'.length);
	expect(frontmatterEnd('---\ra: 1\r---\rbody')).toBe('---\ra: 1\r---\r'.length);
	// `...` closes nothing, and `--- ` opens nothing.
	expect(frontmatterEnd('---\na: 1\n...\nbody')).toBeNull();
	expect(frontmatterEnd('--- \na: 1\n---\nbody')).toBe(0);
	// Laid out, a frontmatter closed by `----` stays whole in the first piece.
	const fm = `---\ntitle: x\nlong: ${'y'.repeat(150)}\n----\n`;
	expect(layoutText(fm + lines(40), sizes)![0].startsWith(fm)).toBe(true);
});
