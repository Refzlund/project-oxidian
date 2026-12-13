import { parseLine } from '@oxidian/comments/lines';
import { opensCommentsSection, sectionEnd } from '@oxidian/comments/section';

/** Lines with their endings kept, so joining them gives the text back exactly. */
export function splitLines(text: string): string[] {
	if (text === '') return [];
	return text.split(/(?<=\n)/);
}

/**
 * Matches between two line lists along a longest common subsequence (Myers' O(ND) diff).
 * Returns, for each index of `a`, the matched index in `b`, or -1. Null when the texts differ too much to diff
 * cheaply (`maxEdits`), so callers fall back to a conflict copy rather than burn memory.
 */
export function matchLines(a: readonly string[], b: readonly string[], maxEdits = 4000): Int32Array | null {
	const result = new Int32Array(a.length).fill(-1);
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) {
		result[start] = start;
		start++;
	}
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
		result[endA] = endB;
	}
	const n = endA - start;
	const m = endB - start;
	if (n === 0 || m === 0) return result;

	const max = Math.min(n + m, maxEdits);
	const offset = max + 1;
	const v = new Int32Array(2 * max + 3);
	const trace: Int32Array[] = [];
	let found = -1;
	for (let d = 0; d <= max && found < 0; d++) {
		trace.push(v.slice());
		for (let k = -d; k <= d; k += 2) {
			let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
			let y = x - k;
			while (x < n && y < m && a[start + x] === b[start + y]) {
				x++;
				y++;
			}
			v[offset + k] = x;
			if (x >= n && y >= m) {
				found = d;
				break;
			}
		}
	}
	if (found < 0) return null;

	let x = n;
	let y = m;
	for (let d = found; d > 0; d--) {
		const prev = trace[d];
		const k = x - y;
		const prevK = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]) ? k + 1 : k - 1;
		const prevX = prev[offset + prevK];
		const prevY = prevX - prevK;
		while (x > prevX && y > prevY) {
			x--;
			y--;
			result[start + x] = start + y;
		}
		x = prevX;
		y = prevY;
	}
	while (x > 0 && y > 0) {
		x--;
		y--;
		result[start + x] = start + y;
	}
	return result;
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, i) => line === b[i]);
const isBlank = (line: string) => line.trim() === '';

/**
 * Whether an insertion is made only of comment lines: whole JSON lines of a comments section (`thread`,
 * `message`, `resolve`, `reopen`), whole `<!-- oxidian-comments` … `-->` sections holding only such lines,
 * and blank lines between them. Not when it is blank lines alone.
 */
function isCommentInsertion(lines: readonly string[]): boolean {
	let found = false;
	for (let i = 0; i < lines.length; i++) {
		if (isBlank(lines[i])) continue;
		found = true;
		if (parseLine(lines[i])) continue;
		if (!opensCommentsSection(lines[i])) return false;
		i++;
		while (i < lines.length && lines[i].trim() !== sectionEnd) {
			if (!isBlank(lines[i]) && !parseLine(lines[i])) return false;
			i++;
		}
		if (i === lines.length) return false;
	}
	return found;
}

/**
 * The line-by-line three-way merge behind `merge3`. Null on a conflict. `commentRule` says whether two
 * insertions at one place were kept side by side because one was made of comment lines.
 */
function mergeLines(base: string, ours: string, theirs: string): { text: string; commentRule: boolean } | null {
	const o = splitLines(base);
	const a = splitLines(ours);
	const b = splitLines(theirs);
	const ma = matchLines(o, a);
	const mb = matchLines(o, b);
	if (!ma || !mb) return null;

	const out: string[] = [];
	let commentRule = false;
	let i = 0;
	let j = 0;
	let k = 0;
	while (i < o.length || j < a.length || k < b.length) {
		if (i < o.length && ma[i] === j && mb[i] === k) {
			out.push(o[i]);
			i++;
			j++;
			k++;
			continue;
		}
		let s = i;
		while (s < o.length && !(ma[s] >= j && mb[s] >= k)) s++;
		const ja = s < o.length ? ma[s] : a.length;
		const kb = s < o.length ? mb[s] : b.length;
		const baseC = o.slice(i, s);
		const aC = a.slice(j, ja);
		const bC = b.slice(k, kb);
		if (same(aC, baseC)) out.push(...bC);
		else if (same(bC, baseC) || same(aC, bC)) out.push(...aC);
		else {
			const kept = baseC.length === 0 ? keepBothInsertions(aC, bC) : (keepCommentsAround(baseC, aC, bC) ?? keepCommentsAround(baseC, bC, aC) ?? keepBothCommentChanges(baseC, aC, bC));
			if (!kept) return null;
			out.push(...kept);
			commentRule = true;
		}
		i = s;
		j = ja;
		k = kb;
	}
	return { text: out.join(''), commentRule };
}

/**
 * Two different insertions at one place, kept side by side when either is made only of comment lines:
 * the comment lines go after the other side's insertion (so a comments section stays below new note text),
 * and two comment insertions go ours first. Null when neither is comments, which stays a conflict.
 */
function keepBothInsertions(ours: string[], theirs: string[]): string[] | null {
	const oursComments = isCommentInsertion(ours);
	if (oursComments && !isCommentInsertion(theirs)) return [...theirs, ...ours];
	if (oursComments || isCommentInsertion(theirs)) return [...ours, ...theirs];
	return null;
}

/**
 * When both sides changed only comment lines in one place (one message edited on two offline devices, or edited
 * on one and its thread deleted on the other): every changed line from both sides, ours first, each once.
 * Folding keeps the later of two lines with one id, and a reply whose thread is gone brings the thread back, so
 * nothing either side wrote is lost and no conflict copy is made. Null when anything but comment lines changed.
 */
function keepBothCommentChanges(base: string[], ours: string[], theirs: string[]): string[] | null {
	const commentsOnly = (lines: string[]) => lines.length === 0 || isCommentInsertion(lines);
	if (!isCommentInsertion(base) || !commentsOnly(ours) || !commentsOnly(theirs)) return null;
	const kept: string[] = [];
	for (const line of [...ours, ...theirs]) if (!kept.includes(line)) kept.push(line);
	return kept;
}

/**
 * When one side only added comment lines just before and/or after a stretch of lines the other side changed
 * (a reply below a message edited elsewhere, a first comments section below a last paragraph edited
 * elsewhere): the other side's change, with the comment lines around it. Null otherwise.
 * @param base - the stretch as it was
 * @param commented - the side that may have only added comment lines around it
 * @param changed - the other side's version of the stretch
 */
function keepCommentsAround(base: string[], commented: string[], changed: string[]): string[] | null {
	for (let at = 0; at + base.length <= commented.length; at++) {
		if (!same(commented.slice(at, at + base.length), base)) continue;
		const before = commented.slice(0, at);
		const after = commented.slice(at + base.length);
		const commentsOnly = (lines: string[]) => lines.length === 0 || isCommentInsertion(lines);
		if (commentsOnly(before) && commentsOnly(after)) return [...before, ...changed, ...after];
	}
	return null;
}

const endsLine = (text: string) => text === '' || text.endsWith('\n');
const withLineEnd = (text: string) => (endsLine(text) ? text : `${text}\n`);

/**
 * Three-way line merge: changes from both sides apply when they touch different lines; overlapping different
 * changes are a conflict, and the caller keeps a conflict copy. Identical changes on both sides merge.
 *
 * The comments rule: when both sides insert different lines at one place and either insertion is made only of
 * comment lines or whole comments sections, both are kept (see `keepBothInsertions`), so replies and first
 * comments made on two devices never conflict. Comment lines one side added right beside lines the other side
 * changed are kept too (`keepCommentsAround`). See Docs/Comments (design).md → Sync and merging.
 *
 * → GOTCHA: a note whose last line has no line ending gains one when a comments section is added below it,
 *   which line by line is a change to that last line. So a conflict is retried with a line ending on every
 *   text, and that retry is used only when the comments rule is what made it merge, leaving every other
 *   merge exactly as before. Whether the result ends with a line ending is then merged like a line.
 */
export function merge3(base: string, ours: string, theirs: string): { text: string } | { conflict: true } {
	if (ours === theirs) return { text: ours };
	if (base === ours) return { text: theirs };
	if (base === theirs) return { text: ours };

	const merged = mergeLines(base, ours, theirs);
	if (merged) return { text: merged.text };

	const unended = [base, ours, theirs].some((text) => !endsLine(text));
	const ended = unended ? mergeLines(withLineEnd(base), withLineEnd(ours), withLineEnd(theirs)) : null;
	if (!ended?.commentRule) return { conflict: true };

	const oursEnds = endsLine(ours);
	const keepsEnd = oursEnds === endsLine(theirs) ? oursEnds : oursEnds === endsLine(base) ? endsLine(theirs) : oursEnds;
	return { text: keepsEnd ? ended.text : ended.text.replace(/\n$/, '') };
}
