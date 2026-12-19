import { expect, test } from 'bun:test';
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
