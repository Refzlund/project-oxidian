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

/**
 * Matches between two line lists that differ too much for `matchLines`, in little more time than reading them takes: lines that are the
 * same, the second of two alike with the second, and of those the most that stand in the same order. Fewer than there could be only
 * where many lines are alike.
 */
export function matchAlike(a: readonly string[], b: readonly string[]): Int32Array {
	const result = new Int32Array(a.length).fill(-1);
	const places = new Map<string, number[]>();
	b.forEach((line, j) => {
		const known = places.get(line);
		if (known) known.push(j);
		else places.set(line, [j]);
	});
	const seen = new Map<string, number>();
	const pairs = a.flatMap((line, i): [number, number][] => {
		const nth = seen.get(line) ?? 0;
		seen.set(line, nth + 1);
		const j = places.get(line)?.[nth];
		return j === undefined ? [] : [[i, j]];
	});
	const inOrder = longestRising(pairs.map(([, j]) => j));
	for (const [i, j] of pairs) if (inOrder.has(j)) result[i] = j;
	return result;
}

/** The most of `numbers` (each once) that rise from first to last, the rest left out. The highest comes first. */
export function longestRising(numbers: readonly number[]): Set<number> {
	// By length less one: the lowest number a rising run of that length ends in so far. And what each number followed.
	const ends: number[] = [];
	const before = new Map<number, number | undefined>();
	for (const number of numbers) {
		let [low, high] = [0, ends.length];
		while (low < high) {
			const middle = (low + high) >> 1;
			if (ends[middle] < number) low = middle + 1;
			else high = middle;
		}
		before.set(number, ends[low - 1]);
		ends[low] = number;
	}
	const rising = new Set<number>();
	for (let at = ends.at(-1); at !== undefined; at = before.get(at)) rising.add(at);
	return rising;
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
const hasLineEnd = (lines: readonly string[]) => !!lines.at(-1)?.endsWith('\n');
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
	return { text: endedLike(ended.text, base, ours, theirs) };
}

/**
 * @description A merge made with a line ending added to every text, with its final line ending merged like a line:
 *   kept when both sides agree on it, otherwise as the side that changed it from the base has it.
 * @param ended - the merged text, ending with a line ending
 */
function endedLike(ended: string, base: string, ours: string, theirs: string): string {
	const oursEnds = endsLine(ours);
	const keepsEnd = oursEnds === endsLine(theirs) ? oursEnds : oursEnds === endsLine(base) ? endsLine(theirs) : oursEnds;
	return keepsEnd ? ended : ended.replace(/\n$/, '');
}

/*
	──────────────────────────────
	   Moving one side's edits
	──────────────────────────────
	`rebaseLines` carries one side's edits onto the other side's newer text, where `merge3` reconciles two equal
	sides: a device's edits the server never got, moved onto segments the server rebuilt from text meanwhile. It
	clashes only where both sides changed the same lines, as Yjs would have mixed letters there.

	→ KEY: `merge3` (diff3) also clashes when the two sides changed NEIGHBOURING lines, since no unchanged line
	  separates the changes. Two people typing in one paragraph do exactly that, and the rebase used to turn it
	  into a conflict copy every time. Here each side's changes are runs of base lines, and two runs clash only
	  when they share a line.
*/

/** A run of base lines `[from, to)` that one side replaced with `lines` (an insertion when `from === to`). */
interface LineRun {
	from: number;
	to: number;
	lines: string[];
}

/**
 * @description One side's changes to the base, as runs of base lines replaced, in order. Two runs of one side are
 *   always separated by at least one base line the side kept.
 * @param base - the base's lines
 * @param side - the side's lines
 * @param matched - for each base line, its line in `side` (`matchLines`), or -1
 */
function runsOf(base: readonly string[], side: readonly string[], matched: Int32Array): LineRun[] {
	const runs: LineRun[] = [];
	let i = 0;
	let j = 0;
	while (i < base.length || j < side.length) {
		if (i < base.length && matched[i] === j) {
			i++;
			j++;
			continue;
		}
		let to = i;
		while (to < base.length && matched[to] === -1) to++;
		const end = to < base.length ? matched[to] : side.length;
		runs.push({ from: i, to, lines: side.slice(j, end) });
		i = to;
		j = end;
	}
	return runs;
}

/**
 * Whether run `a` lies wholly before run `b` in the base. Runs that only touch (one ends where the other starts) are
 * apart; two insertions at one place are not (which goes first is for `resolveClash`).
 */
const isBefore = (a: LineRun, b: LineRun) => a.to < b.from || (a.to === b.from && !(a.from === a.to && b.from === b.to));

/** A stretch of base lines `[from, to)` with each side's runs inside it applied: that side's version of the stretch. */
function applyRuns(base: readonly string[], from: number, to: number, runs: readonly LineRun[]): string[] {
	const out: string[] = [];
	let at = from;
	for (const run of runs) {
		out.push(...base.slice(at, run.from), ...run.lines);
		at = run.to;
	}
	out.push(...base.slice(at, to));
	return out;
}

/**
 * @description What a stretch where both sides changed the base becomes, or null when it's a real clash: the same
 *   change on both sides is taken once; two different insertions at one place are both kept (theirs first, or the one
 *   without a line ending last, as the other would go on in its line; comment lines last, as `keepBothInsertions`); comment lines beside the other side's change are kept around it.
 */
function resolveClash(base: string[], ours: string[], theirs: string[]): string[] | null {
	if (same(ours, theirs)) return ours;
	if (base.length === 0) return keepBothInsertions(ours, theirs) ?? (hasLineEnd(ours) && !hasLineEnd(theirs) ? [...ours, ...theirs] : [...theirs, ...ours]);
	return keepCommentsAround(base, ours, theirs) ?? keepCommentsAround(base, theirs, ours) ?? keepBothCommentChanges(base, ours, theirs);
}

/** How a stretch that both sides changed is resolved, piece by piece; null: it's a clash. */
type Resolves = (base: string[], ours: string[], theirs: string[]) => string[] | null;
/** So many words of one stretch may be different for it to be compared word by word. */
const WORD_EDITS = 400;

/** `rebaseLines` over whole lines, or other pieces: the merged text, or null on a clash (or texts too different to diff cheaply). */
function rebaseRuns(base: string, ours: string, theirs: string, resolve: Resolves = resolveClash, split = splitLines, maxEdits?: number): string | null {
	const o = split(base);
	const a = split(ours);
	const b = split(theirs);
	const ma = matchLines(o, a, maxEdits);
	const mb = matchLines(o, b, maxEdits);
	if (!ma || !mb) return null;
	const mine = runsOf(o, a, ma);
	const others = runsOf(o, b, mb);

	const out: string[] = [];
	let at = 0;
	const put = (from: number, to: number, lines: readonly string[]) => {
		out.push(...o.slice(at, from), ...lines);
		at = to;
	};
	let x = 0;
	let y = 0;
	while (x < mine.length || y < others.length) {
		const m = mine[x];
		const t = others[y];
		if (!m || (t && isBefore(t, m))) {
			put(t.from, t.to, t.lines);
			y++;
			continue;
		}
		if (!t || isBefore(m, t)) {
			put(m.from, m.to, m.lines);
			x++;
			continue;
		}
		// Both sides changed this stretch: gather every run of either side that reaches into it.
		const stretch: LineRun = { from: Math.min(m.from, t.from), to: Math.max(m.to, t.to), lines: [] };
		const ours = [m];
		const theirsRuns = [t];
		x++;
		y++;
		const reaches = (run: LineRun | undefined) => !!run && !isBefore(stretch, run) && !isBefore(run, stretch);
		for (;;) {
			if (reaches(mine[x])) ours.push(mine[x++]);
			else if (reaches(others[y])) theirsRuns.push(others[y++]);
			else break;
			stretch.to = Math.max(stretch.to, ours[ours.length - 1].to, theirsRuns[theirsRuns.length - 1].to);
		}
		const lines = resolve(o.slice(stretch.from, stretch.to), applyRuns(o, stretch.from, stretch.to, ours), applyRuns(o, stretch.from, stretch.to, theirsRuns));
		if (!lines) return null;
		put(stretch.from, stretch.to, lines);
	}
	out.push(...o.slice(at));
	return out.join('');
}

/**
 * Moves `ours`' changes to `base` onto `theirs` (`base` with the other side's changes), line by line: changes to
 * different lines never clash, neighbouring lines included, and two insertions at one place are both kept. Only
 * both sides changing one line differently is a conflict, which the caller keeps as a copy. Comment lines follow
 * `merge3`'s comments rule. See the section note above.
 *
 * → GOTCHA: a last line without a line ending that one side appends to is, line by line, a change to that line. As
 *   in `merge3`, a clash is retried with a line ending on every text, and the result's final line ending merged like
 *   a line; here that retry is taken whenever it merges.
 * @example rebaseLines('a\nb\nc\n', 'a\nB\nc\n', 'a\nb\nC\n') // { text: 'a\nB\nC\n' }, where merge3 clashes
 */
export function rebaseLines(base: string, ours: string, theirs: string): { text: string } | { conflict: true } {
	return rebase(base, ours, theirs, resolveClash);
}

/**
 * As `rebaseLines`, and where both sides changed one line differently, theirs stays: only that of ours goes for it, and nothing else.
 * @example rebaseOver('a\nb\nc\nd\n', 'a\nX\nc\nD\n', 'a\nY\nc\nd\n') // 'a\nY\nc\nD\n'
 */
export function rebaseOver(base: string, ours: string, theirs: string): string {
	const clean = rebaseLines(base, ours, theirs);
	const merged = 'text' in clean ? clean : rebase(base, ours, theirs, (from, a, b) => resolveClash(from, a, b) ?? b);
	return 'text' in merged ? merged.text : theirs;
}

/**
 * As `rebaseLines`, and where both sides changed one line, word by word: only one word that both changed differently, or that one changed and the
 * other took out, is a conflict. Two additions at one place are the same one where theirs begins with ours: that side had more of it.
 * @example rebaseWords('- [ ] milk\n', '- [x] milk\n', '- [ ] milk and bread\n') // { text: '- [x] milk and bread\n' }
 */
export function rebaseWords(base: string, ours: string, theirs: string): { text: string } | { conflict: true } {
	// (The very end that ours was added at, and theirs went on from: no line of it has an ending yet.)
	if (ours.startsWith(base) && /[\p{L}\p{N}]/u.test(ours.slice(base.length)) && theirs.startsWith(ours)) return { text: theirs };

	const byWords: Resolves = (from, a, b) => {
		const lines = resolveOnce(from, a, b);
		if (lines) return lines;
		const text = rebaseRuns(from.join(''), a.join(''), b.join(''), resolveOnce, splitWords, WORD_EDITS);
		return text === null ? null : splitLines(text);
	};
	const byLines = rebase(base, ours, theirs, resolveOnce);
	return 'text' in byLines ? byLines : rebase(base, ours, theirs, byWords);
}

/**
 * `resolveClash`, and of two additions theirs, where it begins with ours: it's what ours is a part of. (Not of a mere "- ": that is any line's beginning.)
 * → GOTCHA: not the other way round. Theirs may be the first letter of what somebody only begins to type, which ours begins with by chance: their words
 *   would go on inside that line.
 */
const resolveOnce: Resolves = (base, ours, theirs) => {
	const [a, b] = [ours.join(''), theirs.join('')];
	return !base.length && /[\p{L}\p{N}]/u.test(a) && b.startsWith(a) ? theirs : resolveClash(base, ours, theirs);
};

/** Words, and each thing between them by itself. */
const splitWords = (text: string): string[] => text.match(/[\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]/gu) ?? [];

function rebase(base: string, ours: string, theirs: string, resolve: Resolves): { text: string } | { conflict: true } {
	if (ours === theirs) return { text: ours };
	if (base === ours) return { text: theirs };
	if (base === theirs) return { text: ours };

	const asTheyAre = () => rebaseRuns(base, ours, theirs, resolve);
	const withEnds = () => {
		if ([base, ours, theirs].every(endsLine)) return null;
		const ended = rebaseRuns(withLineEnd(base), withLineEnd(ours), withLineEnd(theirs), resolve);
		return ended === null ? null : endedLike(ended, base, ours, theirs);
	};
	// (Neither side's last line has an ending: one of two that were added there would go on in the other.)
	const isOpen = !endsLine(ours) && !endsLine(theirs);
	const text = isOpen ? (withEnds() ?? asTheyAre()) : (asTheyAre() ?? withEnds());
	return text === null ? { conflict: true } : { text };
}
