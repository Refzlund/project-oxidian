import { firstBreak, withBreaksOf } from '@oxidian/content';
import { frontmatterBlock } from '@oxidian/metadata';
import { readLine, settingsOf } from './line';
import { drawingVersion, emptyDrawing, hasWords, isChart, isComment, isElement, textsOf, withoutFormatting, type Drawing, type DrawingElement } from './model';
import { linesOver } from './record-lines';

// (Where they were first: the plugin's imports of them from here still work.)
export { hasWords, splitOwnRules, withoutFormatting } from './model';

/**
 * How drawings are saved in Markdown.
 *
 * A drawing is a fenced `oxidian-drawing` block holding one JSON object per line: first the drawing's
 * own fields (`{"version":1}`), then one line per element. One element per line keeps diffs small, and
 * a line that doesn't parse is kept as it is instead of losing the drawing.
 *
 * A drawing note is a note whose frontmatter has `oxidian-drawing: true`. Its first block is the
 * drawing; after it comes a text section listing the drawing's texts (in reading order), so Obsidian's
 * search, links and backlinks see them. That section is written by the plugin, and the Variables
 * scanner skips it (the block is what counts), so nothing is read twice.
 */

export const drawingLanguage = 'oxidian-drawing';
export const drawingProperty = 'oxidian-drawing';
export const textSectionStart = '<!-- oxidian-drawing-text -->';
export const textSectionEnd = '<!-- /oxidian-drawing-text -->';
export const textSectionPattern = /<!-- oxidian-drawing-text -->[\s\S]*?<!-- \/oxidian-drawing-text -->/g;

export interface ParsedDrawing extends Drawing {
	/** Lines of the block that didn't parse, written back unchanged. */
	broken?: string[];
}

export interface DrawingBlock {
	/** Start of the opening fence line. */
	from: number;
	/** End of the closing fence line (or of the note, if the block isn't closed). */
	to: number;
	/** The text between the fences. */
	source: string;
	/** Where `source` starts. */
	contentFrom: number;
	closed: boolean;
}

/** The `oxidian-drawing` blocks of a note, skipping frontmatter and other code blocks. */
export function findDrawingBlocks(text: string): DrawingBlock[] {
	const blocks: DrawingBlock[] = [];
	let offset = 0;
	let index = 0;
	let inFrontmatter = false;
	let fence: { marker: string; language: string; from: number; contentFrom: number } | null = null;

	for (const line of text.split('\n')) {
		const lineStart = offset;
		offset += line.length + 1;
		const content = line.replace(/\r$/, '');
		if (index++ === 0 && content === '---') {
			inFrontmatter = true;
			continue;
		}
		if (inFrontmatter) {
			if (content === '---' || content === '...') inFrontmatter = false;
			continue;
		}
		if (fence) {
			const close = new RegExp(`^\\s{0,3}${fence.marker[0] === '`' ? '`' : '~'}{${fence.marker.length},}\\s*$`);
			if (!close.test(content)) continue;
			if (fence.language === drawingLanguage) {
				blocks.push({
					from: fence.from,
					to: lineStart + content.length,
					source: text.slice(fence.contentFrom, Math.max(fence.contentFrom, lineStart - 1)),
					contentFrom: fence.contentFrom,
					closed: true
				});
			}
			fence = null;
			continue;
		}
		const open = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(content);
		if (open) fence = { marker: open[1], language: open[2].toLowerCase(), from: lineStart, contentFrom: Math.min(offset, text.length) };
	}
	if (fence?.language === drawingLanguage) {
		blocks.push({ from: fence.from, to: text.length, source: text.slice(fence.contentFrom), contentFrom: fence.contentFrom, closed: false });
	}
	return blocks;
}

/** An element's other lines in the block it was read from (`otherVersions`). */
const others = new WeakMap<DrawingElement, DrawingElement[]>();

/**
 * What the block had for this element besides what is shown: two people changed it at the same moment, which leaves a line of each.
 * They go with the next change of this element (`record-lines.ts`).
 */
export const otherVersions = (element: DrawingElement): readonly DrawingElement[] => others.get(element) ?? [];

/** Reads a block's content. Never throws: what can't be read is kept in `broken`. */
export function parseDrawing(source: string): ParsedDrawing {
	const drawing: ParsedDrawing = emptyDrawing();
	const broken: string[] = [];
	let sawHeader = false;
	for (const raw of source.split('\n')) {
		const line = raw.trim();
		if (!line) continue;
		let value: unknown;
		try {
			value = readLine(line);
		} catch {
			broken.push(raw.replace(/\r$/, ''));
			if (!sawHeader) Object.assign(drawing, settingsOf(line));
			continue;
		}
		if (isElement(value)) {
			drawing.elements.push(tidy(value));
		} else if (!sawHeader && typeof value === 'object' && value !== null && !Array.isArray(value) && 'version' in value) {
			sawHeader = true;
			const { elements: _ignored, ...header } = value as Record<string, unknown>;
			Object.assign(drawing, header);
			// A whole drawing on one line (`{"version":1,"elements":[...]}`) is read too.
			if (Array.isArray(_ignored)) for (const el of _ignored) if (isElement(el)) drawing.elements.push(tidy(el));
		} else {
			broken.push(raw.replace(/\r$/, ''));
		}
	}
	if (broken.length) drawing.broken = broken;
	// Later duplicates of an id would confuse selection; the first one wins, on every device (`otherVersions`).
	const shown = new Map<string, DrawingElement>();
	drawing.elements = drawing.elements.filter((el) => {
		const first = shown.get(el.id);
		if (first) others.set(first, [...otherVersions(first), el]);
		else shown.set(el.id, el);
		return !first;
	});
	return drawing;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** (An element of a kind that has no points may have anything there: a newer version's, or a mistake.) */
const isPointList = (value: unknown): value is number[][] => Array.isArray(value) && value.every((p) => Array.isArray(p) && p.every((n) => typeof n === 'number'));

/** Rounds coordinates so files stay small and stable. The same object when they are already. */
function tidy(el: DrawingElement): DrawingElement {
	const given = el as unknown as Record<string, unknown>;
	let out: Record<string, unknown> | null = null;
	for (const key of ['x', 'y', 'w', 'h', 'angle']) {
		const value = given[key];
		if (typeof value === 'number' && round(value) !== value) (out ??= { ...given })[key] = round(value);
	}
	if (isPointList(given.points)) {
		const points = given.points;
		if (points.some((p) => p.some((n) => round(n) !== n))) (out ??= { ...given }).points = points.map((p) => p.map(round));
	}
	if ((out ?? given).angle === 0) delete (out ??= { ...given }).angle;
	return (out ?? el) as DrawingElement;
}

/**
 * @description Elements as the file holds them once saved: their coordinates rounded. The same list, and the same objects, where
 *   nothing needs it.
 * → KEY: who changed or deleted what is told by comparing what an editor holds with what was read (`merge.ts`), so what it holds
 *   has to be this. A pen's 0.5371 beside the file's 0.54 counted as a change, and a stroke somebody had deleted came back.
 */
export function asSaved(elements: DrawingElement[]): DrawingElement[] {
	const saved = elements.map(tidy);
	return saved.every((el, i) => el === elements[i]) ? elements : saved;
}

/**
 * The block's content: the header line, then one line per element, then lines that didn't parse.
 * @param over - the block's content it is written over: other versions of an element that is unchanged stay in it (`otherVersions`)
 */
export function serializeDrawing(drawing: ParsedDrawing, over = ''): string {
	const { elements, broken, ...header } = drawing;
	const lines = [JSON.stringify({ ...header, version: header.version ?? drawingVersion })];
	for (const line of linesOver(elements, (el) => JSON.stringify(tidy(el)), over)) lines.push(line);
	if (broken) lines.push(...broken);
	return lines.join('\n');
}

export const drawingBlock = (drawing: ParsedDrawing, over?: string) => `\`\`\`${drawingLanguage}\n${serializeDrawing(drawing, over)}\n\`\`\``;

/**
 * Texts in reading order: by their saved top edge, then left to right. Tops within `rowTolerance` of the
 * first element of a row count as the same row, so nudging a box by a pixel doesn't swap two texts.
 * Only saved positions count, never positions worked out from variables, so values can't change the order
 * that produces them.
 */
export const rowTolerance = 10;

export function readingOrder<T extends { id: string; x: number; y: number }>(elements: readonly T[]): T[] {
	const byTop = [...elements].sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	const rows: T[][] = [];
	for (const el of byTop) {
		const row = rows.at(-1);
		if (row && el.y - row[0].y <= rowTolerance) row.push(el);
		else rows.push([el]);
	}
	return rows.flatMap((row) => row.sort((a, b) => a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
}

/** The elements with text, in reading order. */
export const orderedTexts = (drawing: Drawing) => readingOrder(textsOf(drawing));

/** Keeps a drawing's text from turning into headings or rules in the text section. */
function escapeLine(line: string): string {
	return /^\s*(#|=+\s*$|-{3,}\s*$|<!--)/.test(line) ? `\\${line.trimStart()}` : line;
}

/**
 * What a chart says in words, for the text section: its title, then its description (each on its own
 * line, when written). Empty for a chart with neither, and for anything that isn't a chart.
 */
export function chartWords(el: DrawingElement): string {
	if (!isChart(el)) return '';
	const words = [el.chart.title, el.chart.description].filter((t): t is string => typeof t === 'string' && t.trim() !== '');
	return words.map((t) => t.trim()).join('\n');
}

/**
 * The text section's entries in reading order: each text, and each chart's title and description (so
 * search finds charts too). Only the section reads charts: Variables still scans texts alone
 * (`orderedTexts`), since a chart's title is plain words, never a calculation. Pins are left out: their
 * threads' messages stay out of the note's generated text (`Comments (design).md` → Search).
 */
export function sectionTexts(drawing: Drawing): string[] {
	const words = new Map(drawing.elements.filter(isChart).map((el) => [el.id, chartWords(el)]));
	const entries = drawing.elements.filter((el) => !isComment(el) && (isChart(el) ? words.get(el.id) !== '' : hasWords(el.text)));
	return readingOrder(entries).map((el) => (isChart(el) ? words.get(el.id)! : (el.text as string)));
}

export function textSection(drawing: Drawing): string {
	const texts = sectionTexts(drawing).map((text) =>
		withoutFormatting(text)
			.split('\n')
			.map(escapeLine)
			.join('\n')
			.trim()
	);
	return [textSectionStart, '', ...texts.flatMap((t) => [t, '']), textSectionEnd].join('\n');
}

/** Whether the note's frontmatter (as text) marks it as a drawing note. */
export function hasDrawingFlag(frontmatter: Record<string, unknown> | null | undefined): boolean {
	if (!frontmatter) return false;
	const key = Object.keys(frontmatter).find((k) => k.toLowerCase() === drawingProperty);
	if (!key) return false;
	const value = frontmatter[key];
	return value !== false && value !== 'false' && value !== null && value !== undefined && value !== '';
}

/**
 * End of the frontmatter (after its closing line's line break), or 0 with none: where Obsidian, and the facts reader
 * that decides a note's privacy, find it (`frontmatterBlock`). A block put anywhere else could push the frontmatter
 * down, and its properties (`private` among them) would stop being read.
 */
export function frontmatterEnd(text: string): number {
	return frontmatterBlock(text).length;
}

export const newDrawingNote = () =>
	`---\n${drawingProperty}: true\n---\n${drawingBlock(emptyDrawing())}\n\n${textSection(emptyDrawing())}\n`;

/** The drawing of a drawing note: its first block, or an empty drawing. */
export function readDrawingNote(text: string): { drawing: ParsedDrawing; block: DrawingBlock | null } {
	const block = findDrawingBlocks(text)[0] ?? null;
	return { drawing: block ? parseDrawing(block.source) : emptyDrawing(), block };
}

/**
 * Writes the drawing into a drawing note: replaces its first block and its text section, and leaves
 * everything else (frontmatter, anything written around them) as it is.
 * @param over - the note whose other versions of unchanged elements stay (`serializeDrawing`), where that is another one
 */
export function writeDrawingNote(text: string, drawing: ParsedDrawing, over = text): string {
	const block = findDrawingBlocks(text)[0];
	textSectionPattern.lastIndex = 0;
	const hasSection = textSectionPattern.test(text);
	textSectionPattern.lastIndex = 0;
	// Each line keeps the line ending it has, so that nobody writes one anew that they didn't change (`withBreaksOf`).
	// → GOTCHA: but where the first line, the opening fence, has a Windows one: then all get plain ones, as every version writes them. An
	//   older plugin does so with its first change, and what was written beside it with the others was left above the fence it wrote anew,
	//   outside the block. So two people's first changes at once leave both drawings between the fences, one after the other: every
	//   shape is there, and those of the first are shown.
	const keeping = (there: string, written: string) => (firstBreak(there) === '\n' ? withBreaksOf(there, written) : written);
	const blockText = keeping(block ? text.slice(block.from, block.to) : '', drawingBlock(drawing, (over === text ? block : findDrawingBlocks(over)[0])?.source));
	const section = textSection(drawing);

	let out: string;
	if (block) {
		const before = text.slice(0, block.from);
		let after = text.slice(block.to);
		if (!block.closed) after = '';
		out = before + blockText + after;
	} else {
		const end = frontmatterEnd(text);
		const rest = text.slice(end);
		out = text.slice(0, end) + blockText + '\n' + (rest.startsWith('\n') || rest === '' ? '' : '\n') + rest;
	}
	// Only the first section is the drawing's (a note could quote another's), and one right after it: two people who gave the drawing
	// its first words at the same moment left one each.
	if (hasSection) return out.replace(new RegExp(`${textSectionPattern.source}(?:\\s*${textSectionPattern.source})*`), (there) => keeping(there, section));
	// No section yet: put it right after the block.
	// → GOTCHA: below the closing fence's own line ending, whichever it is. Put before a Windows one, it made that fence another line, and
	//   two people's first changes at once left a fence of each: a line written below the first of them was outside the block.
	const at = findDrawingBlocks(out)[0];
	const after = out.slice(at.to);
	const ending = /^\r?\n/.exec(after)?.[0] ?? '';
	return `${out.slice(0, at.to)}${ending || '\n'}\n${section}\n${after.slice(ending.length)}`;
}

/**
 * Finds a block in a note by its content, as a code block processor sees it (`source`). With several
 * identical blocks, the one starting nearest `near` (a line's offset, when known) is taken.
 */
export function locateBlock(text: string, source: string, near?: number): DrawingBlock | null {
	const wanted = source.replace(/\r/g, '').trim();
	const matches = findDrawingBlocks(text).filter((b) => b.source.replace(/\r/g, '').trim() === wanted);
	if (!matches.length) return null;
	if (near === undefined) return matches.length === 1 ? matches[0] : null;
	return matches.reduce((best, b) => (Math.abs(b.from - near) < Math.abs(best.from - near) ? b : best));
}

/** Offset of the start of line `line` (0-based). */
export function lineOffset(text: string, line: number): number {
	let offset = 0;
	for (let i = 0; i < line; i++) {
		const next = text.indexOf('\n', offset);
		if (next === -1) return text.length;
		offset = next + 1;
	}
	return offset;
}

/** The one stretch that differs between two texts: replace `before[from, to)` with `insert` to get `after`. */
export function changedRange(before: string, after: string): { from: number; to: number; insert: string } {
	let start = 0;
	const max = Math.min(before.length, after.length);
	while (start < max && before[start] === after[start]) start++;
	let end = 0;
	while (end < max - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
	return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

/** Replaces one block (found by its exact old text) in any note. Null when it can't be found any more. */
export function replaceBlock(text: string, block: Pick<DrawingBlock, 'from' | 'to'>, oldBlockText: string, drawing: ParsedDrawing): string | null {
	const next = drawingBlock(drawing, oldBlockText);
	if (text.slice(block.from, block.to) === oldBlockText) return text.slice(0, block.from) + next + text.slice(block.to);
	// The note changed around it: find the same block elsewhere, if it's there exactly once.
	const first = text.indexOf(oldBlockText);
	if (first === -1 || text.indexOf(oldBlockText, first + 1) !== -1) return null;
	return text.slice(0, first) + next + text.slice(first + oldBlockText.length);
}
