import type * as Y from 'yjs';
import { findSections } from '@oxidian/comments/section';
import { frontmatterBlock, readFacts } from '@oxidian/metadata';
import { pdfNoteLanguage, pdfOfNote } from './pdf-notes';
import { applyChanges, changesBetween, joinTexts, type RecordOf, type TextChange } from './segments';

/*
	──────────────────────────────
	     Record lines in notes
	──────────────────────────────
	A spreadsheet, a drawing and the marks on a PDF are saved as a fenced block of one JSON object per line
	(`oxidian-sheet`, `oxidian-drawing`, `oxidian-pdf`): a cell, a shape, a mark, a header. A sheet's or drawing's
	block is the first one of its own note, or sits among prose in any other note; marks are in a PDF's annotations
	note. A note's comments are JSON lines too, one thread or message each, in its `<!-- oxidian-comments … -->`
	sections. Prose is written letter by letter, so two people typing in one paragraph line keep both edits in it.
	Whoever writes a merged text into a note asks here which of its changes are which.

	→ KEY: two who change one record's line at the same moment both write it whole, or both by letters. Whole, two whole
	  lines are left. By letters, both changes are in the one line. If one writes it whole and the other by letters, the
	  letters stay when the old line goes, in front of the next line, and nobody can read that one any more.
	→ KEY: so it depends on who else writes there. A note that is a drawing, a spreadsheet or a PDF's annotations itself
	  is open in its own view, which writes whole lines (`LiveText`): so does whoever else writes it (`ownRecordLinesOf`), a
	  program's save, the server, and its block edited in place where it is open as Markdown (the plugin's `BlockNote`). A
	  block among prose is edited in place by letters, as the note's text editor writes.
	→ GOTCHA: letters typed into such a line, in a note open as Markdown, stay letters, and so does the change of a block that
	  goes with a comment there. And edits moved onto a note's new segments go in whole in a block among prose, too
	  (`recordLinesOf`). There a line can still be left that nobody can read.
	→ KEY: only the blocks' and sections' lines are records. Frontmatter, a sheet's generated values section, a
	  drawing's text section and prose around them stay letters, in the same note.
	→ NOTE: the fence scan is the one `findDrawingBlocks` (`@oxidian/drawing`) and the plugin's `findSheetBlocks`
	  make, for all languages at once; this package can depend on neither.
*/

/** The properties that say of a note that it is a spreadsheet or a drawing itself. Its block's language has the same name. */
const NOTE_FLAGS = ['oxidian-sheet', 'oxidian-drawing'] as const;

/** The fenced blocks whose every line is one record: a spreadsheet's, a drawing's, and the marks on a PDF. */
export const RECORD_BLOCKS = [...NOTE_FLAGS, pdfNoteLanguage] as const;

/**
 * @description Which changes to a note's text touch a record line: a line inside an `oxidian-sheet`, `oxidian-drawing`
 *   or `oxidian-pdf` block, or inside a comments section (`findSections`, which skips fenced code). Those are
 *   written whole lines at a time (`setSegmentsText`'s `wholeLines`), the rest letter by letter. An insertion at
 *   either end of the record lines (one added first or last) counts.
 * @param text - the note's text the changes are made to; changes are in its offsets
 * @returns the test, for `setSegmentsText`
 * @example setSegmentsText(texts, merged, 'rebase', recordLinesOf(joinTexts(texts)))
 */
export function recordLinesOf(text: string): (change: TextChange) => boolean {
	const blocks = fencedLines(text).filter(({ language }) => (RECORD_BLOCKS as readonly string[]).includes(language));
	return within([...blocks, ...commentLines(text)]);
}

/**
 * @description As `recordLinesOf`, for a note that is a drawing, a spreadsheet or a PDF's annotations itself: the lines of
 *   the block that its own view shows (the first of its kind) and of its comments. Any other block in it is edited as in
 *   ordinary notes.
 * → KEY: `text` is what the note is before the change, for that is what the others have open. A save that makes a note a
 *   drawing goes by letters, and one that makes it an ordinary note again still by whole lines.
 * @param path - the note's path: it says which are a PDF's annotations
 * @param text - the note's text the changes are made to
 * @returns the test; null for any other note, all of which is written letter by letter
 */
export function ownRecordLinesOf(path: string, text: string): ((change: TextChange) => boolean) | null {
	const kinds = kindsOf(path, text);
	if (!kinds.length) return null;
	const blocks = fencedLines(text);
	return within([...kinds.flatMap((kind) => blocks.find(({ language }) => language === kind) ?? []), ...commentLines(text)]);
}

/**
 * @description The changes that make a note read `to`, for a note that is a drawing, a spreadsheet or a PDF's annotations itself
 *   and a text that isn't from its own view: the lines of its records whole (`ownRecordLinesOf`).
 * → KEY: such a text doesn't say which records were changed in it, and one that nobody changed can lack a line in it: a
 *   spreadsheet's saves and a day's handwriting keep only the line of each that is shown. So a record counts as changed when
 *   that line says something else (`changesBetween`'s `tidies`). What others do to any other one at that moment stands.
 * @param path - the note's path
 * @param from - the note's text now
 * @returns the changes, in order; null for any other note, which is written letter by letter
 */
export function ownChangesBetween(path: string, from: string, to: string): TextChange[] | null {
	const own = ownRecordLinesOf(path, from);
	return own && changesBetween(from, to, own, recordOf, true);
}

/**
 * @description Makes a note's document read `text`, which somebody wrote elsewhere: a program that saved its file, Oxidian
 *   where the note isn't open (a drawing changed where another note shows it), or the server (an earlier version brought
 *   back, an agent's edit, handwriting from a phone). Letter by letter, so that what two people change in one line both
 *   stays; the lines of a drawing, a spreadsheet or a PDF's annotations whole (`ownChangesBetween`), as their own views
 *   write them.
 * @param texts - the texts of the note's segments, in order
 * @param path - the note's path
 * @param origin - who does it, for whoever listens to the documents
 */
export function writeNoteText(texts: readonly Y.Text[], path: string, text: string, origin: unknown): void {
	const from = joinTexts(texts);
	applyChanges(texts, ownChangesBetween(path, from, text) ?? changesBetween(from, text), origin);
}

/** What a note is itself, by the language of its own block: from its name, as PDFs find theirs, and its properties, as Obsidian reads them. */
function kindsOf(path: string, text: string): string[] {
	const kinds: string[] = pdfOfNote(path) === null ? [] : [pdfNoteLanguage];
	const frontmatter = frontmatterBlock(text);
	// (Most notes name none, and aren't read any further.)
	if (!NOTE_FLAGS.some((flag) => frontmatter.toLowerCase().includes(flag))) return kinds;
	const facts = readFacts(path, frontmatter);
	return facts.ok ? [...kinds, ...NOTE_FLAGS.filter((flag) => isFlagged(facts.value.properties, flag))] : kinds;
}

/**
 * Whether a note's properties say it is what `flag` names: set to anything but false or empty, in any case.
 * → NOTE: the rule that Oxidian opens such a note in its own view by (`hasDrawingFlag`, `hasSheetFlag`).
 */
function isFlagged(properties: Readonly<Record<string, unknown>>, flag: string): boolean {
	const name = Object.keys(properties).find((key) => key.toLowerCase() === flag);
	return name !== undefined && ![false, 'false', null, undefined, ''].includes(properties[name] as never);
}

/** A stretch of whole lines in a note's text: from where the first one starts to where the line after the last does. */
interface Stretch {
	from: number;
	to: number;
}

/** Which changes touch one of `stretches`, one put in at either end of it as well. */
const within = (stretches: readonly Stretch[]) => (c: TextChange) => stretches.some(({ from, to }) => (c.remove === 0 ? c.at >= from && c.at <= to : c.at < to && c.at + c.remove > from));

/** The lines of a note's comments sections. */
const commentLines = (text: string): Stretch[] => findSections(text).map(({ lines, closeFrom }) => ({ from: lines[0]?.from ?? closeFrom, to: closeFrom }));

/**
 * Which record a line of a drawing, a PDF's marks, a spreadsheet's cells or a comments section is, for `changesBetween`: the
 * start of the line that names it. Null for a line that names none, one cut short, and a cell's not written as Oxidian writes it.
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
 * The lines of a note's fenced blocks, in order: from the line after the opening fence to the start of the closing
 * fence line (the note's end, for a block never closed). Skips frontmatter. `language` is in lower case.
 */
function fencedLines(text: string): (Stretch & { language: string })[] {
	const blocks: (Stretch & { language: string })[] = [];
	let offset = 0;
	let inFrontmatter = false;
	let fence: { marker: string; language: string; contentFrom: number } | null = null;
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
			blocks.push({ language: fence.language, from: fence.contentFrom, to: lineStart });
			fence = null;
			continue;
		}
		const open = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(content);
		if (open) fence = { marker: open[1], language: open[2].toLowerCase(), contentFrom: Math.min(offset, text.length) };
	}
	if (fence) blocks.push({ language: fence.language, from: fence.contentFrom, to: text.length });
	return blocks;
}
