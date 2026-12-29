import * as Y from 'yjs';
import { matchAlike, matchLines, splitLines } from '@oxidian/content';
import { frontmatterBlock } from '@oxidian/metadata';

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * Large notes are an ordered list of segments, each its own Yjs document of about 256 KB of text. A note with one
 * segment uses its file id as the segment's key (layout 0), so small notes look exactly as before. Later
 * segments get keys `<fileId>~<n>`, with `n` never reused for a note.
 */
export const segmentKey = (fileId: string, n: number): string => `${fileId}~${n}`;
export const fileOfKey = (key: string): string => key.split('~')[0];

export interface Layout {
	/** Raised on every layout change; never repeats for a note. */
	layout: number;
	keys: string[];
}

export const singleLayout = (fileId: string): Layout => ({ layout: 0, keys: [fileId] });

export interface SegmentSizes {
	target: number;
	splitAt: number;
	hardCap: number;
}

/**
 * Where frontmatter ends (the offset after its closing line), or 0 when the note has none. Null: it opens and never
 * closes (to Obsidian, then, there is none). Found where the facts reader finds it (`frontmatterBlock`), so a cut
 * after it never splits the frontmatter the reader reads.
 */
export function frontmatterEnd(text: string): number | null {
	const block = frontmatterBlock(text);
	if (block) return block.length;
	return /^\uFEFF?---(?:\r\n|\r|\n)/.test(text) ? null : 0;
}

/** A position never inside a two-unit character or between `\r` and `\n`. */
function safeCut(text: string, at: number): number {
	let p = Math.max(1, Math.min(at, text.length - 1));
	const code = text.charCodeAt(p);
	if (code >= 0xdc00 && code <= 0xdfff) p--;
	if (text[p - 1] === '\r' && text[p] === '\n') p--;
	return p;
}

/**
 * Lays text out in segments: the first holds the whole frontmatter (alone, when it's large); then cuts at line
 * starts near the target size, outside code blocks where possible; with no such place within the hard cap, a cut
 * mid-line at the target. Returns the pieces; joined, they're exactly the text. Null when the frontmatter itself
 * is over the hard cap (such a note syncs as a whole file).
 */
export function layoutText(text: string, sizes: SegmentSizes, first = true): string[] | null {
	// Only a note's first segment can hold frontmatter; a later one that happens to start with --- doesn't.
	const fm = first ? frontmatterEnd(text) : 0;
	if (fm === null ? text.length > sizes.hardCap : fm > sizes.hardCap) return null;
	if (text.length <= sizes.splitAt) return [text];
	const pieces: string[] = [];
	let start = 0;
	// The frontmatter alone when it's big; otherwise it opens the first segment.
	if (fm && fm > sizes.target / 2) {
		pieces.push(text.slice(0, fm));
		start = fm;
	}
	const fences = fenceRanges(text);
	const inFence = (p: number) => fences.some(([a, b]) => p > a && p < b);
	while (text.length - start > sizes.splitAt || (start === 0 && fm && text.length - start > sizes.target && fm > sizes.target)) {
		const ideal = start + sizes.target;
		const min = Math.max(start + 1, start === 0 && fm ? fm : start + 1, start + Math.floor(sizes.target / 2));
		const max = Math.min(text.length - 1, start + sizes.hardCap);
		let cut = -1;
		// The line start nearest the target (after it first, then before), outside a code block.
		for (let p = text.indexOf('\n', ideal - 1); p !== -1 && p + 1 <= max; p = text.indexOf('\n', p + 1)) {
			if (!inFence(p + 1)) {
				cut = p + 1;
				break;
			}
		}
		if (cut === -1) {
			for (let p = text.lastIndexOf('\n', ideal - 1); p !== -1 && p + 1 >= min; p = text.lastIndexOf('\n', p - 1)) {
				if (!inFence(p + 1)) {
					cut = p + 1;
					break;
				}
			}
		}
		// Any line start, even inside a block (the parser state carries across); then mid-line.
		if (cut === -1) {
			const p = text.indexOf('\n', ideal - 1);
			cut = p !== -1 && p + 1 <= max ? p + 1 : safeCut(text, ideal);
		}
		if (cut <= start) cut = safeCut(text, ideal);
		pieces.push(text.slice(start, cut));
		start = cut;
	}
	pieces.push(text.slice(start));
	return pieces;
}

/** Code blocks as [start, end) offsets, by fence lines. */
function fenceRanges(text: string): [number, number][] {
	const out: [number, number][] = [];
	const re = /^[ \t]{0,3}(`{3,}|~{3,})/gm;
	let open: { at: number; fence: string } | null = null;
	for (let m = re.exec(text); m; m = re.exec(text)) {
		if (!open) open = { at: m.index, fence: m[1] };
		else if (m[1][0] === open.fence[0] && m[1].length >= open.fence.length) {
			out.push([open.at, m.index + m[0].length]);
			open = null;
		}
	}
	if (open) out.push([open.at, text.length]);
	return out;
}

export const joinTexts = (texts: readonly Y.Text[]): string => texts.map((t) => t.toString()).join('');

/**
 * Applies one change to the whole note (replace `from`..`to` with `insert`, in offsets of the joined text) to its
 * segments. Deletions take what they cover from each segment; an insertion goes into the segment where it falls,
 * and exactly at a boundary into the end of the earlier one, as on every device and the server alike. Each
 * segment is changed in its own document's transaction, with `origin`.
 */
export function applyChange(texts: readonly Y.Text[], from: number, to: number, insert: string, origin: unknown): void {
	let offset = 0;
	let inserted = !insert;
	for (let i = 0; i < texts.length; i++) {
		const t = texts[i];
		const len = t.length;
		const segStart = offset;
		const segEnd = offset + len;
		offset = segEnd;
		const delFrom = Math.max(from, segStart);
		const delTo = Math.min(to, segEnd);
		// The first segment whose range holds the position: exactly at a boundary, that's the earlier one.
		const insertHere = !inserted && from >= segStart && from <= segEnd;
		if (delTo <= delFrom && !insertHere) continue;
		t.doc!.transact(() => {
			if (delTo > delFrom) t.delete(delFrom - segStart, delTo - delFrom);
			if (insertHere) {
				t.insert(from - segStart, insert);
				inserted = true;
			}
		}, origin);
	}
	// Past the end of every segment (an empty note): into the last one.
	if (!inserted && texts.length) texts[texts.length - 1].doc!.transact(() => texts[texts.length - 1].insert(texts[texts.length - 1].length, insert), origin);
}

/** The change that turns `from` into `to` (common start and end kept), or null when they're equal. */
export function changeBetween(from: string, to: string): { at: number; remove: number; insert: string } | null {
	if (from === to) return null;
	let start = 0;
	const max = Math.min(from.length, to.length);
	while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++;
	// Never inside a character made of two UTF-16 units (most emoji): Yjs would turn the lone half into U+FFFD.
	if (start > 0 && isHigh(from.charCodeAt(start - 1))) start--;
	let end = 0;
	while (end < max - start && from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)) end++;
	if (end > 0 && isLow(from.charCodeAt(from.length - end))) end--;
	return { at: start, remove: from.length - start - end, insert: to.slice(start, to.length - end) };
}

/** One replacement in a text: `remove` characters at `at` become `insert`. */
export interface TextChange {
	at: number;
	remove: number;
	insert: string;
}

/**
 * How many line edits (a changed line is two: out and in) the line diff may cost before a whole-text change
 * falls back to one replacement. The diff keeps an array of 2 × this numbers per edit, so this bounds it to
 * about 8 MB; a write that changes more than about 500 separate lines gets the single replacement. But for lines that are
 * records (`lineChanges`).
 */
const MAX_LINE_EDITS = 1000;

/**
 * The changes that turn `from` into `to`: one per changed run of lines (by a longest common subsequence of
 * lines), each trimmed to the characters that differ. Ordered by position, in offsets of `from`, and
 * non-overlapping. Empty when the texts are equal; a single replacement when the lines differ too much to diff
 * cheaply.
 *
 * → KEY: a whole-file writer that changed two distant places must not replace everything between them, or a
 *   concurrent edit by another device in that stretch is lost or duplicated when the updates meet.
 * @param wholeLines - widen every change to whole lines (`toWholeLines`), or only those this test picks (say, the
 *   ones that touch a record line: `recordLinesOf`)
 * @param recordOf - for text that has a line for each record: a record that loses one gets one (`writtenAnew`)
 * @param tidies - `to` may lack lines of records that nobody changed in it: one that shows the same line as before gets none
 */
export function changesBetween(from: string, to: string, wholeLines: boolean | ((change: TextChange) => boolean) = false, recordOf?: RecordOf, tidies = false): TextChange[] {
	const changes = lineChanges(from, to, recordOf !== undefined);
	if (!wholeLines) return changes;
	const widened = changes.map((c) => (wholeLines === true || wholeLines(c) ? toWholeLines(from, c) : c));
	if (!recordOf) return widened;
	// (Ordinary text is no record, whatever it looks like.)
	const isWhole = (at: number, remove: number) => wholeLines === true || wholeLines({ at, remove, insert: '' });
	const recordAt = (line: string, at: number, remove: number) => {
		const record = recordOf(line);
		return record !== null && isWhole(at, remove) ? record : null;
	};
	return writtenAnew(from, widened, recordAt, tidies);
}

/** Which record a line is: the same for every line of one. Null for a line that is none (a fence, a header, prose). */
export type RecordOf = (line: string) => string | null;

/**
 * Changes of whole lines, for text that has a line for each record. Two people who change one record at the same moment leave a line
 * each, and whoever changes it next takes them out. If they leave one, as it says just what they want, it is taken out too, and written anew.
 *
 * → KEY: so nobody takes a line of a record out without putting one in, unless they delete the record, and whatever people do at the
 *   same moment, one stays: the last one put in, which nobody had seen to take out. When a line could just be left standing, two people
 *   each left another one and took out the rest, and a shape was gone for everybody though nobody had deleted it.
 * → GOTCHA: only a record that has one line after `changes`. Lines a writer leaves side by side (a good one, and one that can't be read)
 *   would double each time two people write at the same moment. And only within a block: the next one can be a copy of this one.
 * → GOTCHA: it's for whoever changes the record: a line written anew by somebody who changed another one brings back what others delete, or
 *   change, at that moment. A view that has this done leaves all lines of a record it didn't change where they are. A text from elsewhere
 *   doesn't say what was changed in it, and may lack a line that isn't shown for no other reason than that (`tidies`). There a record counts
 *   as changed only if the line that everybody sees, its first, says something else after. (By what it says: which of two alike goes is the
 *   diff's choice.) Nothing is put in for a line that is only tidied away, so several who do that at once can still take out every line. So can one
 *   who does, and a sheet's own view that at that moment leaves only the line that wasn't shown, as somebody typed there what it says.
 * @param changes - in order, turning `from` into the new text, as the ones returned do
 * @param recordAt - the record of a line of `from` that starts at `at` and is `remove` long, or of one put in at `at` (`remove` is 0)
 * @param tidies - see `changesBetween`
 */
function writtenAnew(from: string, changes: TextChange[], recordAt: (line: string, at: number, remove: number) => string | null, tidies: boolean): TextChange[] {
	const losing = new Set<string | null>();
	for (const c of changes) eachLine(from, c.at, c.at + c.remove, (line, at) => losing.add(recordAt(line, at, line.length)));
	losing.delete(null);
	if (!losing.size) return changes;

	/** By block and record: its first line, whether one of it goes, how many it has after, and those of them that just stand. */
	const records = new Map<string, { first?: string; goes: boolean; left: number; standing: TextChange[] }>();
	const of = (block: string, record: string) => {
		const name = `${block} ${record}`;
		if (!records.has(name)) records.set(name, { goes: false, left: 0, standing: [] });
		return records.get(name)!;
	};
	let fences = 0;
	let at = 0;
	for (const c of [...changes, { at: from.length, remove: 0, insert: '' }]) {
		eachLine(from, at, c.at, (line, start) => {
			if (isFence(line, fences)) fences++;
			const record = recordAt(line, start, line.length);
			if (record === null || !losing.has(record)) return;
			const known = of(`${fences}`, record);
			known.first ??= line;
			known.left++;
			known.standing.push({ at: start, remove: line.length, insert: line });
		});
		// (Put in with a fence before it, it's in a block of its own.)
		let own = 0;
		eachLine(c.insert, 0, c.insert.length, (line) => {
			if (isFence(line, fences + own)) own++;
			const record = recordAt(line, c.at, 0);
			if (record !== null) of(own ? `${fences}+${c.at}+${own}` : `${fences}`, record).left++;
		});
		eachLine(from, c.at, c.at + c.remove, (line, start) => {
			if (isFence(line, fences)) fences++;
			const record = recordAt(line, start, line.length);
			if (record === null) return;
			const known = of(`${fences}`, record);
			known.first ??= line;
			known.goes = true;
		});
		at = c.at + c.remove;
	}

	const anew = [...records.values()].flatMap(({ first, goes, left, standing }) => (goes && left === 1 && !(tidies && standing[0]?.insert === first) ? standing : []));
	if (!anew.length) return changes;
	const all: TextChange[] = [];
	for (const c of [...changes, ...anew].sort((a, b) => a.at - b.at || a.remove - b.remove)) {
		const last = all.at(-1);
		if (last && last.at + last.remove === c.at) all[all.length - 1] = { at: last.at, remove: last.remove + c.remove, insert: last.insert + c.insert };
		else all.push(c);
	}
	return all;
}

/**
 * Whether a line opens or closes a fenced block, with `before` such lines above it.
 * → GOTCHA: within a block that is open, a line that opens one is none. Two people who each write a whole drawing anew at the same moment
 *   leave one in the other, and a shape has a line in both parts: told apart as two blocks, all its lines went.
 */
const isFence = (line: string, before: number): boolean => line[0] !== '{' && (before % 2 ? /^\s{0,3}(?:`{3,}|~{3,})\s*$/ : /^\s{0,3}(?:`{3}|~{3})/).test(line);

/** Calls `each` with every line between two places in `text` (its line ending included) and where it starts. */
function eachLine(text: string, from: number, to: number, each: (line: string, at: number) => void): void {
	for (let at = from; at < to; ) {
		const next = text.indexOf('\n', at) + 1;
		const end = next === 0 || next > to ? to : next;
		each(text.slice(at, end), at);
		at = end;
	}
}

/**
 * Widens a change to the whole lines of `from` it touches: the lines it changes are replaced, never edited inside.
 *
 * → KEY: for text where each line is one record (a spreadsheet's cells, a drawing's shapes, one JSON object a
 *   line). Two devices changing the same record at once then each replace the line whole, so the merged text
 *   holds both versions as two complete lines, never the letters of both mixed into one (`"x":40` and `"x":25`
 *   making `"x":4025`).
 */
function toWholeLines(from: string, c: TextChange): TextChange {
	const end = c.at + c.remove;
	const start = c.at === 0 ? 0 : from.lastIndexOf('\n', c.at - 1) + 1;
	// Lines taken out with the line ending before them, and an empty line after them: the same as those lines with their own ending. The
	// line before stays as it is; written anew without its ending, it would have the next one on it when somebody else does the same.
	const eol = from.startsWith('\r\n', c.at) ? '\r\n' : '\n';
	if (c.insert === '' && c.remove && start !== c.at && from[end - 1] === '\n' && from.startsWith(eol, c.at) && from.startsWith(eol, end)) return { at: c.at + eol.length, remove: c.remove, insert: '' };
	// Whole lines already (an insert or removal of complete lines at a line start): nothing to widen.
	// (What is put in without its line ending goes on in the line after it, an empty one mostly. That line goes along: taken out by
	// somebody else at that moment, it would leave the one after it on this very line. So does a line that merely gets the plain line
	// ending of an empty one below it for its Windows one: with only its letters written anew, two people's stood on one line.)
	const put = from.slice(start, c.at) + c.insert;
	const goesOn = put !== '' && !put.endsWith('\n');
	const endsLine = end === from.length || (end > start && from[end - 1] === '\n' && !goesOn) || (c.remove === 0 && c.insert.endsWith('\n'));
	if (start === c.at && endsLine) return c;
	const next = from.indexOf('\n', end);
	const stop = end > c.at && from[end - 1] === '\n' && !goesOn ? end : next === -1 ? from.length : next + 1;
	return { at: start, remove: stop - start, insert: put + from.slice(end, stop) };
}

/**
 * `changesBetween` without widening: each change trimmed to the characters that differ.
 * @param records - the text has a line for each record. However many of them change, a line that doesn't is left where it is
 *   (`matchAlike`). Replaced as one stretch, every line in it was put in anew: by each of two people who changed many shapes at once,
 *   so that each shape between had twice as many lines after every such moment.
 */
function lineChanges(from: string, to: string, records: boolean): TextChange[] {
	const whole = changeBetween(from, to);
	if (!whole) return [];

	// Line-diff only the stretch that differs, widened to whole lines (both ends lie in common text).
	// → GOTCHA: lastIndexOf treats a negative position as 0, so it would find a newline at 0 for a change at 0.
	const start = whole.at === 0 ? 0 : from.lastIndexOf('\n', whole.at - 1) + 1;
	const removedEnd = whole.at + whole.remove;
	// (Not between the \r and \n of a line of `to`: the common text begins there where `from` has an empty line with a plain line ending. That
	// line of `to`, a closing fence say, then differed from its own in `from`, and two people each wrote it anew.)
	const cutsEnding = whole.insert.endsWith('\r') && from[removedEnd] === '\n';
	const atLineStart = removedEnd === 0 || removedEnd === from.length || (from[removedEnd - 1] === '\n' && !cutsEnding);
	const nextNewline = from.indexOf('\n', removedEnd);
	const endFrom = atLineStart ? removedEnd : nextNewline === -1 ? from.length : nextNewline + 1;
	const endTo = to.length - (from.length - endFrom);
	const oldLines = splitLines(from.slice(start, endFrom));
	const newLines = splitLines(to.slice(start, endTo));
	const matched = matchLines(oldLines, newLines, MAX_LINE_EDITS) ?? (records ? matchAlike(oldLines, newLines) : null);
	if (!matched) return [whole];

	const changes: TextChange[] = [];
	let i = 0;
	let j = 0;
	let offset = start;
	while (i < oldLines.length || j < newLines.length) {
		if (i < oldLines.length && matched[i] === j) {
			offset += oldLines[i].length;
			i++;
			j++;
			continue;
		}
		let nextI = i;
		while (nextI < oldLines.length && matched[nextI] === -1) nextI++;
		const nextJ = nextI < oldLines.length ? matched[nextI] : newLines.length;
		const oldRun = oldLines.slice(i, nextI).join('');
		const c = changeBetween(oldRun, newLines.slice(j, nextJ).join(''));
		if (c) changes.push({ at: offset + c.at, remove: c.remove, insert: c.insert });
		offset += oldRun.length;
		i = nextI;
		j = nextJ;
	}
	return changes;
}

/**
 * Applies a whole-text change (from the disk, say) to a note's segments as small edits: one per changed run of
 * lines, all in one transaction per segment document, with `origin`. With `wholeLines`, each changed line is
 * replaced whole (see `toWholeLines`); given a test, only in the changes it picks (`changesBetween`, which has `recordOf` too).
 */
export function setSegmentsText(texts: readonly Y.Text[], to: string, origin: unknown, wholeLines: boolean | ((change: TextChange) => boolean) = false, recordOf?: RecordOf): void {
	applyChanges(texts, changesBetween(joinTexts(texts), to, wholeLines, recordOf), origin);
}

/** Applies the changes that `changesBetween` found for the whole note to its segments, all in one transaction per segment document, with `origin`. */
export function applyChanges(texts: readonly Y.Text[], changes: readonly TextChange[], origin: unknown): void {
	if (!changes.length) return;
	// Last first, so each change's offsets still hold when it applies.
	const applyAll = () => {
		for (let k = changes.length - 1; k >= 0; k--) {
			const c = changes[k];
			applyChange(texts, c.at, c.at + c.remove, c.insert, origin);
		}
	};
	// Nested, so the per-segment transactions applyChange opens join one per document.
	const docs = [...new Set(texts.map((t) => t.doc!))];
	docs.reduceRight<() => void>((inner, doc) => () => doc.transact(inner, origin), applyAll)();
}
