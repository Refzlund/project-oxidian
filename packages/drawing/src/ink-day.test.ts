import { describe, expect, test } from 'bun:test';
import { findDrawingBlocks, parseDrawing, serializeDrawing } from './format';
import { readFacts } from '@oxidian/metadata';
import { mergeDrawings } from './merge';
import {
	addStrokes,
	fitsInkLimit,
	inkNoteBytes,
	inkNoteLimit,
	inkNotePath,
	isInkNoteDisposable,
	newInkNote,
	parseInkDay,
	removeStrokes,
	serializeInkDay,
	writeInkDay,
	type InkDay
} from './ink-day';
import { emptyDrawing, type StrokeElement } from './model';

/**
 * A short stroke in day units.
 * @param id - its id
 * @param x - its left edge
 */
function stroke(id: string, x = 10): StrokeElement {
	return { id, type: 'stroke', x, y: 20, w: 10, h: 5, points: [[0, 0, 0.5], [10, 5, 0.5]], size: 1.5, stroke: 'default' };
}

/** An empty day of the given height. */
const emptyDay = (height: number): InkDay => ({ day: [100, height], strokes: [], drawing: emptyDrawing() });

describe('reading and writing a day', () => {
	test('a new note has the frontmatter and records the day shape on the first line', () => {
		const text = newInkNote('2026-12-10', addStrokes(emptyDay(243), [stroke('a')]));
		expect(text.startsWith('---\nStart: 2026-12-10\nInk: true\noxidian-drawing: true\n---\n```oxidian-drawing\n')).toBe(true);
		const block = findDrawingBlocks(text)[0];
		expect(block.source.split('\n')[0]).toBe('{"version":1,"day":[100,243]}');
		const back = parseInkDay(text);
		expect(back.day).toEqual([100, 243]);
		expect(back.strokes.map((s) => s.id)).toEqual(['a']);
	});

	test('a note without a block, or without a day shape, reads as an empty square day', () => {
		expect(parseInkDay('---\nStart: 2026-12-10\n---\n')).toMatchObject({ day: [100, 100], strokes: [] });
		expect(parseInkDay('```oxidian-drawing\n{"version":1,"day":[0,"x"]}\n```').day).toEqual([100, 100]);
	});

	test('rewriting keeps unknown lines, unknown header fields and other elements', () => {
		const source = [
			'{"version":1,"day":[100,150],"theme":"dark"}',
			'{"id":"r1","type":"rectangle","x":0,"y":0,"w":10,"h":10}',
			JSON.stringify(stroke('a')),
			'{"future":true,"type":"hologram"}',
			'not json at all'
		].join('\n');
		const note = `---\nStart: 2026-12-10\nInk: true\n---\n\`\`\`oxidian-drawing\n${source}\n\`\`\`\n\nWritten under it.\n`;
		const ink = addStrokes(parseInkDay(note), [stroke('b', 40)]);
		const out = writeInkDay(note, ink);
		expect(out).toContain('Written under it.');
		expect(out.startsWith('---\nStart: 2026-12-10\nInk: true\n---\n')).toBe(true);
		const lines = findDrawingBlocks(out)[0].source.split('\n');
		expect(JSON.parse(lines[0])).toEqual({ version: 1, day: [100, 150], theme: 'dark' });
		expect(lines).toContain('{"future":true,"type":"hologram"}');
		expect(lines).toContain('not json at all');
		const back = parseInkDay(out);
		expect(back.drawing.elements.map((el) => el.id)).toEqual(['r1', 'a', 'b']);
	});

	test('serializeInkDay is the block content, and round-trips through the format', () => {
		const ink = addStrokes(emptyDay(80), [stroke('a'), stroke('b')]);
		const content = serializeInkDay(ink);
		expect(serializeDrawing(parseDrawing(content))).toBe(content);
	});

	test('a note with no block gets one right after the frontmatter', () => {
		const out = writeInkDay('---\nStart: 2026-12-10\n---\nHello\n', addStrokes(emptyDay(100), [stroke('a')]));
		expect(out).toMatch(/^---\nStart: 2026-12-10\n---\n```oxidian-drawing\n[\s\S]*\n```\n\nHello\n$/);
	});

	test('the frontmatter is found where Obsidian finds it, so the block never pushes it down', () => {
		const ink = addStrokes(emptyDay(100), [stroke('a')]);
		// A BOM, and a closing line that starts `---`: the block goes after; its properties (private) still read.
		for (const head of ['\uFEFF---\nprivate: true\n---\n', '---\nprivate: true\n----\n']) {
			expect(writeInkDay(head + 'Hello\n', ink).startsWith(head + '```oxidian-drawing\n')).toBe(true);
			expect(readFacts('n.md', writeInkDay(head + 'Hello\n', ink))).toMatchObject({ ok: true, value: { properties: { private: true } } });
		}
		// `...` closes no frontmatter: the note has none, and the block goes first.
		expect(writeInkDay('---\na: 1\n...\nHello\n', ink).startsWith('```oxidian-drawing\n')).toBe(true);
	});
});

describe('adding and removing strokes', () => {
	test('adding appends new ids and replaces known ones in place', () => {
		const ink = addStrokes(emptyDay(100), [stroke('a'), stroke('b')]);
		const moved = addStrokes(ink, [stroke('a', 70), stroke('c')]);
		expect(moved.strokes.map((s) => [s.id, s.x])).toEqual([['a', 70], ['b', 10], ['c', 10]]);
		// The day it came from is untouched.
		expect(ink.strokes.map((s) => s.x)).toEqual([10, 10]);
	});

	test('removing drops the given ids and ignores unknown ones', () => {
		const ink = addStrokes(emptyDay(100), [stroke('a'), stroke('b'), stroke('c')]);
		expect(removeStrokes(ink, ['b', 'zzz']).strokes.map((s) => s.id)).toEqual(['a', 'c']);
	});
});

describe('erasing the last stroke', () => {
	const note = newInkNote('2026-12-10', addStrokes(emptyDay(120), [stroke('a')]));

	test('a note left with nothing is deleted', () => {
		expect(isInkNoteDisposable(note, removeStrokes(parseInkDay(note), ['a']))).toBe(true);
	});

	test('an empty text section the drawing editor wrote still counts as nothing', () => {
		const withSection = note + '\n<!-- oxidian-drawing-text -->\n\n<!-- /oxidian-drawing-text -->\n';
		expect(isInkNoteDisposable(withSection, removeStrokes(parseInkDay(withSection), ['a']))).toBe(true);
	});

	test('a note with strokes left, text under it, or other shapes is kept', () => {
		const two = newInkNote('2026-12-10', addStrokes(emptyDay(120), [stroke('a'), stroke('b')]));
		expect(isInkNoteDisposable(two, removeStrokes(parseInkDay(two), ['a']))).toBe(false);
		const withText = note + '\nRemember the milk.\n';
		expect(isInkNoteDisposable(withText, removeStrokes(parseInkDay(withText), ['a']))).toBe(false);
		const withShape = writeInkDay(note, { ...parseInkDay(note), drawing: { ...parseInkDay(note).drawing, elements: [{ id: 'r', type: 'rectangle', x: 0, y: 0, w: 5, h: 5 }] } });
		expect(isInkNoteDisposable(withShape, removeStrokes(parseInkDay(withShape), ['a']))).toBe(false);
	});

	test('a note given other properties in Obsidian is kept; the Ink note\'s own, in any capitals, are not enough', () => {
		const withProperty = (lines: string) => note.replace('oxidian-drawing: true\n', `oxidian-drawing: true\n${lines}`);
		const disposable = (text: string) => isInkNoteDisposable(text, removeStrokes(parseInkDay(text), ['a']));
		expect(note.startsWith('---\nStart: 2026-12-10\nInk: true\noxidian-drawing: true\n---\n')).toBe(true);
		expect(disposable(withProperty('tags:\n  - journal\n'))).toBe(false);
		expect(disposable(withProperty('Location: Aarhus\n'))).toBe(false);
		expect(disposable(withProperty('"Weird key": x\n'))).toBe(false);
		// A top-level line that isn't a plain key is something the person wrote, so the note stays.
		expect(disposable(withProperty('[not a key]\n'))).toBe(false);
		// Only the Ink note's own properties, capitals changed, a comment and a blank line: still nothing added.
		const own = '---\nSTART: 2026-12-10\n# made by the phone\n\nink: true\nOxidian-Drawing: true\n---\n' + note.slice(note.indexOf('---\n', 4) + 4);
		expect(disposable(own)).toBe(true);
	});
});

describe('the 256 KB limit', () => {
	test('is counted in UTF-8 bytes, so it is exact at the edge', () => {
		expect(inkNoteLimit).toBe(262144);
		expect(fitsInkLimit('x'.repeat(inkNoteLimit))).toBe(true);
		expect(fitsInkLimit('x'.repeat(inkNoteLimit + 1))).toBe(false);
		// An emoji is 2 UTF-16 units but 4 bytes: a length check would let this through.
		const emojis = '😀'.repeat(inkNoteLimit / 4 + 1);
		expect(emojis.length).toBeLessThanOrEqual(inkNoteLimit);
		expect(inkNoteBytes(emojis)).toBeGreaterThan(inkNoteLimit);
		expect(fitsInkLimit(emojis)).toBe(false);
	});

	test('a day of many strokes outgrows it', () => {
		let ink = emptyDay(200);
		const long: StrokeElement = { ...stroke('x'), points: Array.from({ length: 400 }, (_, i) => [i / 4, (i * 7) % 50, 0.5] as [number, number, number]) };
		for (let i = 0; i < 60; i++) ink = addStrokes(ink, [{ ...long, id: `s${i}` }]);
		expect(fitsInkLimit(newInkNote('2026-12-10', ink))).toBe(false);
		expect(fitsInkLimit(newInkNote('2026-12-10', { ...ink, strokes: ink.strokes.slice(0, 5) }))).toBe(true);
	});
});

test('the note path joins the Ink Folder and the date', () => {
	expect(inkNotePath('Calendar/Ink', '2026-12-10')).toBe('Calendar/Ink/2026-12-10.md');
	expect(inkNotePath('/Calendar/Ink/', '2026-12-10')).toBe('Calendar/Ink/2026-12-10.md');
	expect(inkNotePath('', '2026-12-10')).toBe('2026-12-10.md');
});

test('two devices writing on the same day keep both sets of strokes (merge)', () => {
	const base = parseInkDay(newInkNote('2026-12-10', addStrokes(emptyDay(120), [stroke('a')])));
	const ours = addStrokes(base, [stroke('phone')]);
	const theirs = addStrokes(base, [stroke('desktop', 50)]);
	const merged = mergeDrawings(parseDrawing(serializeInkDay(base)), parseDrawing(serializeInkDay(ours)), parseDrawing(serializeInkDay(theirs)));
	expect(merged.conflicts).toEqual([]);
	expect(merged.drawing.elements.map((el) => el.id).sort()).toEqual(['a', 'desktop', 'phone']);
	expect(merged.drawing.day).toEqual([100, 120]);
});
