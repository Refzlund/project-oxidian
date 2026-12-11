import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { applyChange, fileOfKey, frontmatterEnd, joinTexts, layoutText, segmentKey, setSegmentsText } from './segments';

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
