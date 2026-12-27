import { findSections } from '@oxidian/comments/section';
import type { RecordOf, TextChange } from './segments';

/*
	──────────────────────────────
	     Record lines in notes
	──────────────────────────────
	A spreadsheet and a drawing are saved as a fenced block of one JSON object per line (`oxidian-sheet`,
	`oxidian-drawing`): a cell, a shape, a header. A block is the whole of a sheet's or drawing's own note, or sits
	among prose in any other note. A note's comments are JSON lines too, one thread or message each, in its
	`<!-- oxidian-comments … -->` sections. Their writers change each line whole, so two devices changing one
	record at once keep two whole lines; prose is written letter by letter, so two people typing in one paragraph
	line keep both edits in it. Whoever writes a merged text into a note asks here which of its changes are which.

	→ KEY: only the blocks' and sections' lines are records. Frontmatter, a sheet's generated values section, a
	  drawing's text section and prose around them stay letters, in the same note.
	→ NOTE: the fence scan is the one `findDrawingBlocks` (`@oxidian/drawing`) and the plugin's `findSheetBlocks`
	  make, for both languages at once; this package can depend on neither.
*/

/** The fenced blocks whose every line is one record: a spreadsheet's and a drawing's. */
export const RECORD_BLOCKS = ['oxidian-sheet', 'oxidian-drawing'] as const;

/**
 * @description Which changes to a note's text touch a record line: a line inside an `oxidian-sheet` or
 *   `oxidian-drawing` block, or inside a comments section (`findSections`, which skips fenced code). Those are
 *   written whole lines at a time (`setSegmentsText`'s `wholeLines`), the rest letter by letter. An insertion at
 *   either end of the record lines (one added first or last) counts.
 * @param text - the note's text the changes are made to; changes are in its offsets
 * @returns the test, for `setSegmentsText`
 * @example setSegmentsText(texts, merged, 'rebase', recordLinesOf(joinTexts(texts)))
 */
export function recordLinesOf(text: string): (change: TextChange) => boolean {
	const comments = findSections(text).map(({ lines, closeFrom }): [number, number] => [lines[0]?.from ?? closeFrom, closeFrom]);
	const stretches = [...recordBlocks(text), ...comments];
	return (c) => stretches.some(([from, to]) => (c.remove === 0 ? c.at >= from && c.at <= to : c.at < to && c.at + c.remove > from));
}

/**
 * Which record a line of a drawing, a spreadsheet's cells or a comments section is, for `changesBetween`: the start of the line that
 * names it. Null for a line that names none, one cut short, and a cell's not written as Oxidian writes it.
 * → NOTE: a spreadsheet's other lines (tabs, charts, names) are for its view to tell apart: their fields are its own.
 */
export const recordOf: RecordOf = (line) => {
	if (!/\}\s*$/.test(line.slice(-8))) return null;
	const written = /^\{(?:"id":"[^"\\]+"|"sheet":"(?:[^"\\]|\\.)*","cell":"[A-Z]+\d+")/.exec(line);
	if (written) return written[0];
	// (An `id` further on, as in a drawing another program wrote. A stroke's thousand points are read only then.)
	if (!line.startsWith('{') || !line.includes('"id"') || line.startsWith('{"sheet"')) return null;
	try {
		const { id } = JSON.parse(line) as { id?: unknown };
		return typeof id === 'string' && id !== '' ? `{"id":${JSON.stringify(id)}` : null;
	} catch (error) {
		// (Broken by a merge, or typed in by hand.)
		if (error instanceof SyntaxError) return null;
		throw error;
	}
};

/**
 * The lines of a note's record blocks, as `[from, to)` offsets: from the line after the opening fence to the start
 * of the closing fence line (the note's end, for a block never closed). Skips frontmatter, and blocks of any other
 * language.
 */
function recordBlocks(text: string): [number, number][] {
	const blocks: [number, number][] = [];
	let offset = 0;
	let inFrontmatter = false;
	let fence: { marker: string; records: boolean; contentFrom: number } | null = null;
	const lines = text.split('\n');
	for (let index = 0; index < lines.length; index++) {
		const lineStart = offset;
		offset += lines[index].length + 1;
		const content = lines[index].replace(/\r$/, '');
		if (index === 0 && content === '---') {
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
			if (fence.records) blocks.push([fence.contentFrom, lineStart]);
			fence = null;
			continue;
		}
		const open = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(content);
		if (open) fence = { marker: open[1], records: (RECORD_BLOCKS as readonly string[]).includes(open[2].toLowerCase()), contentFrom: Math.min(offset, text.length) };
	}
	if (fence?.records) blocks.push([fence.contentFrom, text.length]);
	return blocks;
}
