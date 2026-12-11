/*
	──────────────────────────────
	       Handwriting notes
	──────────────────────────────
	One note per day with handwriting on the calendar: `<Ink Folder>/<YYYY-MM-DD>.md`, holding
	`Start`, `Ink: true` and `oxidian-drawing: true` in its frontmatter, then an ordinary
	`oxidian-drawing` block whose header records the shape of the day it was written in:
	`{"version":1,"day":[100,243]}`. A day is 100 units wide, its height in the same unit.

	Shared by the plugin's writing screen, the server's `ink` command and (ported) the phone app, so
	all of them add, remove and size-check strokes the same way.

	→ KEY: the block is parsed with `parseDrawing`, so other elements, unknown header fields and lines
	  that don't parse survive every rewrite: an Ink note is an ordinary drawing and may be edited as one.
	→ KEY: strokes are matched by id. Adding a stroke whose id is already there replaces it (a moved
	  stroke), never duplicates it.
	→ GOTCHA: "the day is full" is measured on the whole note's UTF-8 bytes, the way the server counts
	  them, never on the string's length (an emoji in text under the block is 4 bytes, 2 UTF-16 units).
*/

import { drawingBlock, drawingProperty, findDrawingBlocks, frontmatterEnd, parseDrawing, serializeDrawing, textSectionPattern, type ParsedDrawing } from './format';
import { drawingVersion, emptyDrawing, isStroke, type StrokeElement } from './model';

/** How wide a day is, in the units its strokes are written in. */
export const inkDayWidth = 100;

/** The most a day's note may hold, in bytes; past it the writing screen says the day is full. */
export const inkNoteLimit = 256 * 1024;

/** The shape recorded when a note doesn't say: a square day (older or hand-made notes). */
const fallbackDay: [number, number] = [inkDayWidth, inkDayWidth];

/** A day's handwriting, read from its note. */
export interface InkDay {
	/** The shape of the day it was written in: `[100, height]`, in day units. */
	day: [number, number];
	/** Its pen strokes, in day units (relative to the day's top-left corner). */
	strokes: StrokeElement[];
	/**
	 * The whole block as read: other elements, header fields and unparsed lines. Writes keep all of it,
	 * replacing only the strokes.
	 */
	drawing: ParsedDrawing;
}

/**
 * Whether a value is a usable recorded day shape: two positive finite numbers.
 * @param value - the header's `day` field, as parsed from JSON
 */
function isDayShape(value: unknown): value is [number, number] {
	return Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0);
}

/**
 * Reads a day's handwriting from its note's text (the first `oxidian-drawing` block). Never throws: a
 * note without a block reads as an empty day of the fallback shape.
 * @param noteText - the whole note, frontmatter included
 * @returns the day's shape, its strokes in block order, and the parsed block to write back through
 */
export function parseInkDay(noteText: string): InkDay {
	const block = findDrawingBlocks(noteText)[0];
	const drawing = block ? parseDrawing(block.source) : emptyDrawing();
	const day: [number, number] = isDayShape(drawing.day) ? [drawing.day[0], drawing.day[1]] : [fallbackDay[0], fallbackDay[1]];
	return { day, strokes: drawing.elements.filter(isStroke), drawing };
}

/**
 * The block's content (the lines between the fences) for a day: its header with `day`, the strokes in
 * place of the old ones, then everything else the block held.
 * @param ink - the day; `ink.strokes` replaces every stroke in `ink.drawing`
 */
export function serializeInkDay(ink: InkDay): string {
	return serializeDrawing(drawingOf(ink));
}

/**
 * The drawing a day writes: the block's other elements first in their order, the strokes after them.
 * → Strokes go last so writing stays on top of anything drawn on the day in the drawing editor.
 */
function drawingOf(ink: InkDay): ParsedDrawing {
	const others = ink.drawing.elements.filter((el) => !isStroke(el));
	return { ...ink.drawing, version: ink.drawing.version ?? drawingVersion, day: [ink.day[0], ink.day[1]], elements: [...others, ...ink.strokes] };
}

/**
 * A new Ink note for a day: frontmatter, then the block.
 * @param date - the day, `YYYY-MM-DD`; becomes `Start`
 * @param ink - its handwriting
 */
export function newInkNote(date: string, ink: InkDay): string {
	return `---\nStart: ${date}\nInk: true\noxidian-drawing: true\n---\n${drawingBlock(drawingOf(ink))}\n`;
}

/**
 * Writes a day's handwriting into its existing note, replacing only the first block (or, with none,
 * putting one right after the frontmatter). Frontmatter, text and anything else in the note stay.
 * @param noteText - the note as it is now
 * @param ink - the day to write
 * @returns the note's new text
 */
export function writeInkDay(noteText: string, ink: InkDay): string {
	const block = findDrawingBlocks(noteText)[0];
	const text = drawingBlock(drawingOf(ink));
	if (block) return noteText.slice(0, block.from) + text + (block.closed ? noteText.slice(block.to) : '\n');
	const end = frontmatterEnd(noteText);
	const rest = noteText.slice(end);
	return noteText.slice(0, end) + text + '\n' + (rest === '' || rest.startsWith('\n') ? '' : '\n') + rest;
}

/**
 * The day with strokes added; a stroke whose id is already there replaces it in place.
 * @param ink - the day (not changed)
 * @param strokes - strokes in this day's units
 */
export function addStrokes(ink: InkDay, strokes: readonly StrokeElement[]): InkDay {
	const incoming = new Map(strokes.map((s) => [s.id, s]));
	const kept = ink.strokes.map((s) => incoming.get(s.id) ?? s);
	const known = new Set(ink.strokes.map((s) => s.id));
	const added = strokes.filter((s) => !known.has(s.id));
	return { ...ink, strokes: [...kept, ...added] };
}

/**
 * The day without the strokes of the given ids (ids it doesn't have are ignored).
 * @param ink - the day (not changed)
 * @param ids - ids of strokes to drop
 */
export function removeStrokes(ink: InkDay, ids: Iterable<string>): InkDay {
	const gone = new Set(ids);
	return { ...ink, strokes: ink.strokes.filter((s) => !gone.has(s.id)) };
}

/** The properties an Ink note is made with (`newInkNote`), lower-cased: a note with only these added nothing. */
const INK_NOTE_KEYS = new Set(['start', 'ink', drawingProperty.toLowerCase()]);

/**
 * Whether a note's frontmatter holds only the properties an Ink note is made with (any capitals).
 * Read line by line rather than as YAML: a top-level line that is not a plain `key:` (a key we don't
 * know, or anything unreadable) counts as something the person added, so the note is kept.
 * @param noteText - the whole note
 */
function onlyInkProperties(noteText: string): boolean {
	const end = frontmatterEnd(noteText);
	if (!end) return true;
	const lines = noteText.slice(0, end).split(/\r?\n/).slice(1);
	// The closing `---` (or `...`), and the empty string after its newline.
	while (lines.length && /^(?:---|\.\.\.)?[ \t]*$/.test(lines[lines.length - 1])) lines.pop();
	return lines.every((line) => {
		// Blank lines, comments, and indented lines (the value of the key above) say nothing about which keys there are.
		if (!line.trim() || /^\s/.test(line) || line.startsWith('#')) return true;
		const key = /^(["']?)([^"':#]+)\1\s*:(?:\s|$)/.exec(line)?.[2];
		return key !== undefined && INK_NOTE_KEYS.has(key.trim().toLowerCase());
	});
}

/**
 * Whether a day's note should be deleted rather than written: its block holds nothing at all (no
 * strokes, no other elements, no unparsed lines), its frontmatter holds only `Start`, `Ink` and
 * `oxidian-drawing`, and the note holds nothing besides that frontmatter, that block and an empty text
 * section.
 * → Text written under the writing turns the note into a proper note, so it's kept even when the last
 *   stroke goes; so is a block holding shapes drawn in the drawing editor, and so is a note given other
 *   properties in Obsidian (`tags`, a `Location`): deleting it would lose them without a word.
 * @param noteText - the note as it is now (before writing)
 * @param ink - the day as it will be written
 */
export function isInkNoteDisposable(noteText: string, ink: InkDay): boolean {
	if (ink.strokes.length || ink.drawing.elements.some((el) => !isStroke(el)) || ink.drawing.broken?.length) return false;
	if (!onlyInkProperties(noteText)) return false;
	const block = findDrawingBlocks(noteText)[0];
	let rest = noteText.slice(frontmatterEnd(noteText));
	if (block) rest = noteText.slice(frontmatterEnd(noteText), block.from) + noteText.slice(block.to);
	// An empty text section, as the drawing editor writes one, counts as nothing.
	rest = rest.replace(new RegExp(textSectionPattern.source, 'g'), (section) => (section.replace(/<!--[\s\S]*?-->/g, '').trim() ? section : ''));
	return rest.trim() === '';
}

/**
 * A text's size as the limit counts it: UTF-8 bytes.
 * @param text - the whole note
 */
export function inkNoteBytes(text: string): number {
	return new TextEncoder().encode(text).length;
}

/**
 * Whether a note's text is within the per-day limit (`inkNoteLimit`).
 * @param text - the whole note as it would be written
 */
export const fitsInkLimit = (text: string): boolean => inkNoteBytes(text) <= inkNoteLimit;

/**
 * The path of a day's Ink note.
 * @param folder - the Calendars note's Ink Folder (`Calendar/Ink`); slashes around it are ignored
 * @param date - the day, `YYYY-MM-DD`
 */
export function inkNotePath(folder: string, date: string): string {
	const clean = folder.replace(/^\/+|\/+$/g, '');
	return clean ? `${clean}/${date}.md` : `${date}.md`;
}
