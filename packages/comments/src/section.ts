import { parseLine, serializeLine, type CommentLine } from './lines';

/*
	The hidden `<!-- oxidian-comments … -->` sections in a note's text: finding them, reading their lines,
	and the edits that add or remove a line. See Docs/Comments (design).md → The section.

	→ KEY: every write is a small `{from, to, insert}` edit — one insert before a section's closing `-->`,
	  or one line's removal — never a rewrite of the section. Yjs merges two such inserts from two devices
	  into two lines; a rewrite would make one device's reply replace the other's.
	→ A note can hold any number of comments sections (two devices creating the first one at once gives
	  two). All are read; new lines go into the first; extra ones are left alone, since merging them would
	  be a rewrite.
	→ Sections inside fenced code blocks are examples, not sections.
*/

/** A change to a note's text: replace `from`…`to` (offsets in the text before any edit) with `insert`. */
export interface Edit {
	from: number;
	to: number;
	insert: string;
}

/** One line inside a comments section. */
export interface SectionLine {
	/** Where the line starts. */
	from: number;
	/** Where its text ends, before the line ending. */
	to: number;
	/** Where the next line starts (after the line ending). */
	end: number;
	/** The line's text, without the line ending. */
	raw: string;
	/** The comment line it holds, or null for junk and blank lines (skipped, left in place). */
	line: CommentLine | null;
}

/** One `<!-- oxidian-comments` … `-->` section. */
export interface CommentsSection {
	/** Where the opening line starts. */
	from: number;
	/** Where the closing `-->` line starts: new lines are inserted here. */
	closeFrom: number;
	/** Where the closing line's text ends (before its line ending). */
	to: number;
	/** The lines between the opening and closing lines. */
	lines: SectionLine[];
}

/** The line that opens a comments section. */
export const commentsOpener = '<!-- oxidian-comments';

const commentsStart = /^ {0,3}<!-- oxidian-comments\s*$/;
const formatStart = /^ {0,3}<!-- oxidian-format\s*$/;

/** The line that closes a section, once trimmed. */
export const sectionEnd = '-->';

/** Whether a line (its ending allowed) opens a comments section. */
export const opensCommentsSection = (line: string) => commentsStart.test(line);
const fenceOpen = /^ {0,3}(`{3,}|~{3,})/;

/** A line of the note's text with its offsets. */
interface TextLine {
	from: number;
	to: number;
	end: number;
	text: string;
}

/** Splits text into lines with their offsets; `\r\n` and `\n` endings both count. */
function textLines(text: string): TextLine[] {
	const lines: TextLine[] = [];
	let from = 0;
	while (from < text.length) {
		const newline = text.indexOf('\n', from);
		const end = newline < 0 ? text.length : newline + 1;
		const to = newline < 0 ? text.length : newline > from && text[newline - 1] === '\r' ? newline - 1 : newline;
		lines.push({ from, to, end, text: text.slice(from, to) });
		from = end;
	}
	return lines;
}

/** An Oxidian section of either kind, as line numbers into `textLines`. */
interface FoundSection {
	kind: 'comments' | 'format';
	first: number;
	last: number;
}

/**
 * Every closed Oxidian section (comments or format) outside fenced code, in order, from line `start` on
 * (lines above it aren't read at all). An opening line with no `-->` after it isn't a section.
 */
function oxidianSections(lines: readonly { text: string }[], start = 0): FoundSection[] {
	const found: FoundSection[] = [];
	let fence: string | null = null;
	for (let n = start; n < lines.length; n++) {
		const text = lines[n].text;
		if (fence) {
			const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
			if (close.test(text)) fence = null;
			continue;
		}
		const open = fenceOpen.exec(text);
		if (open) {
			fence = open[1];
			continue;
		}

		const kind = opensCommentsSection(text) ? 'comments' : formatStart.test(text) ? 'format' : null;
		if (!kind) continue;
		let last = n + 1;
		while (last < lines.length && lines[last].text.trim() !== sectionEnd) last++;
		if (last >= lines.length) continue;
		found.push({ kind, first: n, last });
		n = last;
	}
	return found;
}

/**
 * Whether the note ends inside a fenced code block that is never closed. A comments section written there
 * would be part of the code block, so no reader would find it, and every write would add another unreadable
 * section. Hosts refuse to write comments while this is true (`CommentHost.cannotWrite`).
 */
export function endsInsideCodeFence(text: string): boolean {
	let fence: string | null = null;
	for (const { text: line } of textLines(text)) {
		if (fence) {
			const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
			if (close.test(line)) fence = null;
			continue;
		}
		const open = fenceOpen.exec(line);
		if (open) fence = open[1];
	}
	return fence !== null;
}

/** Reads a found comments section's lines. */
function readSection(lines: readonly TextLine[], { first, last }: FoundSection): CommentsSection {
	const inner: SectionLine[] = [];
	for (let n = first + 1; n < last; n++) {
		const { from, to, end, text } = lines[n];
		inner.push({ from, to, end, raw: text, line: parseLine(text) });
	}
	return { from: lines[first].from, closeFrom: lines[last].from, to: lines[last].to, lines: inner };
}

/** Every comments section in the note, in order, ignoring ones inside fenced code blocks. */
export function findSections(text: string): CommentsSection[] {
	const lines = textLines(text);
	return oxidianSections(lines)
		.filter((section) => section.kind === 'comments')
		.map((section) => readSection(lines, section));
}

/** Every comment line from every comments section, in file order; junk lines are skipped. */
export function readLines(text: string): CommentLine[] {
	return findSections(text).flatMap((section) => section.lines.flatMap(({ line }) => (line ? [line] : [])));
}

/** The line ending the note already uses: `\r\n` if it has any, else `\n`. */
const eolOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n');

/**
 * Where the note's own text ends: just after its last non-blank line that comes before the stretch of
 * Oxidian sections (comments and format, in any order, separated only by blank lines) that ends the note.
 * 0 when the note has no text of its own.
 */
export function noteTextEnd(text: string): number {
	const lines = textLines(text);
	const stretch = trailingSections(lines, oxidianSections(lines))[0]?.first ?? lines.length;
	for (let n = stretch - 1; n >= 0; n--) if (lines[n].text.trim() !== '') return lines[n].end;
	return 0;
}

/** The sections (of `sections`, in order) that end the note with only blank lines between and after them. */
function trailingSections(lines: readonly { text: string }[], sections: readonly FoundSection[]): FoundSection[] {
	let after = lines.length;
	let s = sections.length;
	while (s > 0) {
		const { first, last } = sections[s - 1];
		const onlyBlankBetween = lines.slice(last + 1, after).every((line) => line.text.trim() === '');
		if (!onlyBlankBetween) break;
		after = first;
		s--;
	}
	return sections.slice(s);
}

/** The stretch of Oxidian sections that ends a note (see `oxidianStretch`). */
export interface OxidianStretch {
	/** The index (in the lines given) of its first line: the opening line of its first section. */
	firstLine: number;
	/** Where that line starts. */
	from: number;
	/** Whether it holds a comments section. */
	comments: boolean;
	/** Whether it holds a format section. */
	format: boolean;
}

/**
 * The stretch of Oxidian sections (comments and format, in any order, any number) that ends a note, with
 * only blank lines between and after them, and none inside a fenced code block: the part of the note an
 * editor hides and protects as one. Null when the note doesn't end with one.
 * @param lines - the note's lines, each with where it starts
 * @param start - the first line to read; lines above it aren't read, so a code fence still being written
 *   above a stretch the caller already knows can't hide it
 * @example oxidianStretch([{ text: 'a', from: 0 }, { text: '', from: 2 }, { text: '<!-- oxidian-format', from: 3 }, { text: '-->', from: 23 }])
 *   // { firstLine: 2, from: 3, comments: false, format: true }
 */
export function oxidianStretch(lines: readonly { text: string; from: number }[], start = 0): OxidianStretch | null {
	const trailing = trailingSections(lines, oxidianSections(lines, start));
	if (!trailing.length) return null;
	const { first } = trailing[0];
	return {
		firstLine: first,
		from: lines[first].from,
		comments: trailing.some((section) => section.kind === 'comments'),
		format: trailing.some((section) => section.kind === 'format')
	};
}

/**
 * The edit that creates a new comments section holding `lines`, where the note's own text ends (before any
 * Oxidian sections that end the note), with its own blank line before it. That blank line is the section's
 * own so that a format section removed elsewhere at the same moment can't leave it glued to the text.
 */
export function newSectionEdit(text: string, lines: readonly CommentLine[]): Edit {
	const eol = eolOf(text);
	const at = noteTextEnd(text);

	const parts: string[] = [];
	const lineEnded = at === 0 || text[at - 1] === '\n';
	if (!lineEnded) parts.push(eol);
	if (at > 0) parts.push(eol);
	parts.push(commentsOpener + eol);
	for (const line of lines) parts.push(serializeLine(line) + eol);
	parts.push(sectionEnd + eol);

	// A section right after (only when the note has no text of its own): keep a blank line between.
	const following = textLines(text).find((line) => line.from === at);
	if (following && following.text.trim() !== '') parts.push(eol);
	return { from: at, to: at, insert: parts.join('') };
}

/**
 * The single edit that adds `lines`: inserted just before the first comments section's closing `-->`, or,
 * when the note has none, a new section (`newSectionEdit`).
 */
export function appendLines(text: string, lines: readonly CommentLine[]): Edit {
	const first = findSections(text)[0];
	if (!first) return newSectionEdit(text, lines);
	const eol = eolOf(text);
	return { from: first.closeFrom, to: first.closeFrom, insert: lines.map((line) => serializeLine(line) + eol).join('') };
}

/** The edits that remove every line (in any comments section) whose id is in `ids`, line ending included. */
export function removeLines(text: string, ids: Iterable<string>): Edit[] {
	const wanted = new Set(ids);
	const edits: Edit[] = [];
	for (const section of findSections(text)) {
		for (const { from, end, line } of section.lines) if (line && wanted.has(line.id)) edits.push({ from, to: end, insert: '' });
	}
	return edits;
}

/**
 * The edits that rewrite a line (editing your own message): the first line with its id is replaced, and any
 * other lines with that id (left by offline edits) are removed. Empty when no line has the id any more, as
 * when the message was deleted on another device; the caller decides what to tell the user.
 */
export function replaceLine(text: string, line: CommentLine): Edit[] {
	const edits: Edit[] = [];
	for (const section of findSections(text)) {
		for (const found of section.lines) {
			if (found.line?.id !== line.id) continue;
			const first = edits.length === 0;
			// → GOTCHA: replace the whole line, ending included. Replacing only the text (`from…to`) lets two
			// concurrent edits of one message, or an edit racing "Delete thread", glue onto one line (or onto
			// the closing `-->`) under Yjs, hiding every thread in the section. Whole lines stay whole lines.
			edits.push(first ? { from: found.from, to: found.end, insert: serializeLine(line) + text.slice(found.to, found.end) } : { from: found.from, to: found.end, insert: '' });
		}
	}
	return edits;
}

/**
 * Applies edits made against the same text.
 * @throws Error when two edits overlap, which no function here produces
 */
export function applyEdits(text: string, edits: readonly Edit[]): string {
	const ordered = [...edits].sort((a, b) => b.from - a.from || b.to - a.to);
	let out = text;
	let limit = Infinity;
	for (const { from, to, insert } of ordered) {
		if (to > limit) throw new Error(`comments: overlapping edits at ${from}…${to}`);
		out = out.slice(0, from) + insert + out.slice(to);
		limit = from;
	}
	return out;
}
