import { readYaml } from './frontmatter';
import { isPrivate, linesSayPrivate } from './private';
import type { FirstLines } from './state';

/*
	──────────────────────────────
	 Properties that aren't quite at the top
	──────────────────────────────
	Obsidian sees properties only in a block that begins the note: `---` alone on its very first line. One that says
	Private and stands a little off (a line typed above it, a space behind the `---`, a second block behind the first) is
	plain text to it, and Private to whoever wrote it. So these count as properties that can't be read and say Private,
	and their owner is told where they belong. Looked for in the note's text, behind a block that does begin it:

	- a first line that is nearly `---`: two dashes or more, spaces around them, empty lines above;
	- the same within the first LINES lines, with text above it, when another such line closes it;
	- no opening line at all: `private: true` as the note's first line, or below others that all look like properties, up to a
	  line of dashes.

	→ KEY: only for a line that says Private by itself, as a key at its beginning, and not in a block of code. A note with
	  rules, tables and headings underlined with dashes has none, and is read as ever.
	→ KEY: `read` is asked for every line until `isOver`: for most notes that is after LINES lines, and nothing is held then.
*/

/** How many of the text's lines may begin such a block. */
const LINES = 10;
/** The longest such block, in characters. */
const BLOCK_MAX = 16 << 10;
/** What is kept of a line: enough for one that says Private, and to tell what the others look like. */
const LINE_MAX = 256;

/** (A phone's keyboard makes one long dash of two.) */
const DASHES = /^(\s*)[-\u2013\u2014]{2,}\s*$/;
const SAYS = /^(\s*)["']?private["']?\s*:/i;
/** A line as properties have them: a key, an item of a list, one further in, or an empty one. */
const PROPERTY = /^(?:["']?[^\s"'>|`#[\]{}:-][^:]*:(?:\s|$)|-\s|\s)|^$/;

export const newFirstLines = (): FirstLines => ({ line: '', left: LINES });

/** A character of the text's lines, but for line breaks. */
export function firstLinesChar(lines: FirstLines, c: string): void {
	if (lines.line.length < LINE_MAX) lines.line += c;
	if (lines.block) lines.block.length++;
}

/** Whether no such block can begin any more, and none is open. */
export const isOver = (lines: FirstLines): boolean => lines.left <= 0 && !lines.block;

/**
 * Reads a line that is whole.
 * @param isCode - it's in a block of code
 * @returns whether it, or the block it closes, says that the note is Private
 */
export function readFirstLine(lines: FirstLines, isCode: boolean): boolean {
	const { line, block } = lines;
	lines.line = '';
	const isEmpty = !line.trim();
	const dashes = isCode ? null : DASHES.exec(line);
	const isFirst = !lines.begun;
	if (!isEmpty) lines.begun = true;
	if (lines.begun) lines.left--;

	if (block) {
		if (dashes || (!isCode && line.startsWith('---'))) {
			if (block.says) return true;
			delete lines.block;
		} else if (!isCode && says(line, block.indent)) {
			if (!block.isMixed) return true;
			block.says = true;
		} else if (isCode || !PROPERTY.test(line)) {
			block.isMixed = true;
			// (Without an opening line, a line that is none of a block's ends it.)
			if (block.isBare) delete lines.block;
		}
		if (++block.length > BLOCK_MAX) delete lines.block;
	} else if (isFirst && !lines.isBehind && !isEmpty && !dashes && !isCode) {
		if (says(line, 3)) return true;
		if (PROPERTY.test(line)) lines.block = { indent: 0, length: 0, isMixed: true, isBare: true };
		return false;
	}
	// The line that closes one may open the next.
	if (dashes && !lines.block && lines.left >= 0 && (isFirst || !/\t| {4}/.test(dashes[1]!))) lines.block = { indent: dashes[1]!.length, length: 0, ...(!isFirst && { isMixed: true }) };
	return false;
}

/** Whether a line says Private by itself, no further in than `indent`. */
function says(line: string, indent: number): boolean {
	const before = SAYS.exec(line)?.[1];
	if (before === undefined || before.length > indent) return false;
	const read = readYaml(line.trim());
	return read.ok ? !!read.value && typeof read.value === 'object' && isPrivate(read.value as Record<string, unknown>) : linesSayPrivate(line.trim());
}
