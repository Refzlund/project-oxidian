/*
	──────────────────────────────
	  Obsidian's markdown link, in one pass
	──────────────────────────────
	Obsidian 1.15.1 reads a frontmatter text as a markdown link with this pattern (its `ia`; the address is group 5):

	    ^(!?\[)(.*?)(]\(\s*)((<[^>]*?>|[^ "]+?)(\s+([^ ]+|"[^"]+"|'[^']+'|\([^']+\)))?)?(\s*\))$

	A run of spaces, tabs or line breaks can be shared out between `\s*`, `[^ "]+?`, `\s+`, `[^ ]+` and `\s*` in
	every way, and the pattern backtracks through them all: one short text takes it minutes. `markdownLinkAddress`
	gives the same answer by walking the same choices in the same order, each made in constant time from tables of
	what follows each position.

	→ KEY: the order is the pattern's: the first `](` (no line break before it) that leads to a match, then the most
	  space after it, then `<…>` before a plain address, the shortest plain address, the address before none.
	→ NOTE: the tests check it against the pattern itself on many short texts (markdown-link.test.ts).
*/

/** JavaScript's `\s`, for one UTF-16 unit. */
const SPACE = /\s/;
/** What `.` doesn't match: a line break. */
const LINE_BREAK = /[\n\r\u2028\u2029]/;

/**
 * @description The address of a markdown link `[text](address "title")` as Obsidian's pattern finds it (see the
 *   banner): the same text, in time growing with the text's length alone.
 * @param s - a text
 * @returns the address as written (`<…>` kept); null when the text matches with no address (group 5 unset,
 *   which Obsidian's reader throws on); undefined when it is no such link
 * @example markdownLinkAddress('[a](Some%20Note.md "t")') // 'Some%20Note.md'
 * @example markdownLinkAddress('[a]()') // null
 * @example markdownLinkAddress('[a] (b)') // undefined
 */
export function markdownLinkAddress(s: string): string | null | undefined {
	const L = s.length;
	const open = s[0] === '!' ? 1 : 0;
	if (s[open] !== '[' || s[L - 1] !== ')') return undefined;

	// The end, `\s*\)$`, matches from v exactly when z <= v <= L - 1: z starts the spaces before the last `)`.
	let z = L - 1;
	while (z > 0 && SPACE.test(s[z - 1]!)) z--;
	const end = (v: number) => v >= z && v <= L - 1;

	// What follows each position: runs of spaces, of anything but a space (`[^ ]`), of anything but a space or `"`
	// (`[^ "]`), and the next `>`, `"` and `'`. Index L is past the end.
	const spaces = new Int32Array(L + 1);
	const notSpace = new Int32Array(L + 1);
	const plain = new Int32Array(L + 1);
	const nextGt = new Int32Array(L + 1).fill(-1);
	const nextDq = new Int32Array(L + 1).fill(-1);
	const nextSq = new Int32Array(L + 1).fill(-1);
	for (let i = L - 1; i >= 0; i--) {
		const c = s[i]!;
		spaces[i] = SPACE.test(c) ? spaces[i + 1]! + 1 : 0;
		notSpace[i] = c !== ' ' ? notSpace[i + 1]! + 1 : 0;
		plain[i] = c !== ' ' && c !== '"' ? plain[i + 1]! + 1 : 0;
		nextGt[i] = c === '>' ? i : nextGt[i + 1]!;
		nextDq[i] = c === '"' ? i : nextDq[i + 1]!;
		nextSq[i] = c === "'" ? i : nextSq[i + 1]!;
	}

	// A title (`[^ ]+`, `"…"`, `'…'` or `(…)`) starting at t, then the end.
	const title = (t: number): boolean => {
		const c = s[t];
		if (notSpace[t]! >= 1 && Math.max(t + 1, z) <= Math.min(t + notSpace[t]!, L - 1)) return true;
		if (c === '"' || c === "'") {
			const close = (c === '"' ? nextDq : nextSq)[t + 1]!;
			if (close >= t + 2 && end(close + 1)) return true;
		}
		// `\([^']+\)` then the end: its `)` can only be the one just before the closing spaces.
		const noQuoteUntil = nextSq[t + 1] === -1 || nextSq[t + 1]! > z - 2;
		return c === '(' && z - 1 >= t + 2 && s[z - 1] === ')' && noQuoteUntil;
	};
	// From each position u: the end, or spaces then a title (`(\s+ title)?` then the end). nextTitle and nextRest
	// give the first position from there on where each holds.
	const nextTitle = new Float64Array(L + 2).fill(Infinity);
	for (let t = L - 1; t >= 0; t--) nextTitle[t] = title(t) ? t : nextTitle[t + 1]!;
	const rest = (u: number) => end(u) || (spaces[u]! >= 1 && nextTitle[u + 1]! <= u + spaces[u]!);
	const nextRest = new Float64Array(L + 2).fill(Infinity);
	for (let u = L; u >= 0; u--) nextRest[u] = rest(u) ? u : nextRest[u + 1]!;

	for (let p = open + 1; p < L - 1; p++) {
		// `(.*?)` reads no line break.
		if (LINE_BREAK.test(s[p]!)) break;
		if (s[p] !== ']' || s[p + 1] !== '(') continue;
		const q = p + 2;
		for (let c = spaces[q]!; c >= 0; c--) {
			const r = q + c;
			if (s[r] === '<') {
				const g = nextGt[r + 1] ?? -1;
				if (g !== -1 && rest(g + 1)) return s.slice(r, g + 1);
			}
			if (plain[r]! >= 1) {
				const u = nextRest[r + 1]!;
				if (u <= r + plain[r]!) return s.slice(r, u);
			}
			// No address: a match, but nothing to link to.
			if (end(r)) return null;
		}
	}
	return undefined;
}
