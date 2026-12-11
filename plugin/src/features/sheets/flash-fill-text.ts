/*
	──────────────────────────────
	    Flash Fill: text pieces
	──────────────────────────────
	What a Flash Fill program can point at inside a cell's text: tokens (words, runs of letters,
	runs of digits, numbers, runs of letters and digits), positions between characters named by a
	token or by a punctuation mark, and the case changes an extracted piece can get.

	→ KEY: letters are Unicode letters plus combining marks (`\p{L}\p{M}`), so æ, ø, å, é and a
	  decomposed å (`a` + combining ring) all count as letters.
	→ GOTCHA: positions and lengths are UTF-16 code units, as `String.slice` counts them; a
	  character outside the Basic Multilingual Plane (most emoji) is two of them.
*/

/**
 * The kinds of token a position or an atom can count:
 * - `word`: a run of anything but white space (`3/7/1982` is one word);
 * - `letters`: a run of letters;
 * - `digits`: a run of digits;
 * - `number`: digits with an optional decimal part (`3.5`, `3,5`), with a minus sign when no letter
 *   or digit touches it on the left (`-4`; but `1982-07` is `1982` and `07`, not `-07`);
 * - `alnum`: a run of letters and digits.
 */
export const tokenClasses = ['word', 'letters', 'digits', 'number', 'alnum'] as const

/** One of `tokenClasses`. */
export type TokenClass = (typeof tokenClasses)[number]

/** Each token class as a global pattern; read with `matchAll`, which copies it, so `lastIndex` is never shared. */
const tokenPatterns: Record<TokenClass, RegExp> = {
	word: /\S+/gu,
	letters: /[\p{L}\p{M}]+/gu,
	digits: /\p{Nd}+/gu,
	number: /(?:(?<![\p{L}\p{M}\p{N}])-)?\p{Nd}+(?:[.,]\p{Nd}+)?/gu,
	alnum: /[\p{L}\p{M}\p{N}]+/gu
}

/** A letter, digit or combining mark: what a punctuation mark is not. */
const wordChar = /[\p{L}\p{M}\p{N}]/u

/** A letter or combining mark, for title case. */
const letterChar = /[\p{L}\p{M}]/u

/** A token's first character with any combining marks on it, for initials. */
const initialPattern = /^.\p{M}*/su

/** Where a token sits in its text: `text.slice(start, end)` is the token. */
export interface Span {
	/** The token's first code unit. */
	start: number
	/** One past the token's last code unit. */
	end: number
}

/**
 * A cell's text with its tokens and marks found on first use and kept, since a program reads the
 * same cell's tokens for several atoms and positions.
 */
export class Scan {
	/** The cell's shown text. */
	readonly text: string
	/** Tokens found so far, per class. */
	readonly #tokens = new Map<TokenClass, Span[]>()
	/** Where each punctuation mark occurs, first to last, once any is asked for. */
	#marks: Map<string, number[]> | null = null

	/** @param text - The cell's shown text; nothing is read from it until asked. */
	constructor(text: string) {
		this.text = text
	}

	/** The tokens of a class, first to last. The array is shared: don't change it. */
	tokens(cls: TokenClass): Span[] {
		let spans = this.#tokens.get(cls)
		if (!spans) {
			spans = []
			for (const match of this.text.matchAll(tokenPatterns[cls])) spans.push({ start: match.index, end: match.index + match[0].length })
			this.#tokens.set(cls, spans)
		}
		return spans
	}

	/** Where each occurrence of a punctuation mark (one code unit) sits, first to last; `[]` when it never does. */
	marks(mark: string): number[] {
		if (!this.#marks) {
			this.#marks = new Map()
			for (let at = 0; at < this.text.length; at++) {
				const char = this.text[at]
				if (!isMark(char)) continue
				const list = this.#marks.get(char)
				if (list) list.push(at)
				else this.#marks.set(char, [at])
			}
		}
		return this.#marks.get(mark) ?? []
	}
}

/**
 * Whether a code unit is a punctuation mark, a symbol or white space: something a position can be
 * named after ("after the 1st `(`"). Letters, digits and halves of a surrogate pair are not.
 */
export function isMark(char: string): boolean {
	if (char.length !== 1) return false
	const code = char.charCodeAt(0)
	return !(code >= 0xd800 && code <= 0xdfff) && !wordChar.test(char)
}

/** Whether a code unit is a letter or digit, which costs a constant more than punctuation (see `flash-fill-rank.ts`). */
export function isWordChar(char: string): boolean {
	return wordChar.test(char)
}

/**
 * The k-th item of a list: `k` 1 is the first, `k` -1 the last, -2 the one before it.
 * @returns undefined when the list is too short, or for `k` 0.
 */
export function nth<T>(list: readonly T[], k: number): T | undefined {
	if (k === 0) return undefined
	return k > 0 ? list[k - 1] : list[list.length + k]
}

/*
	──────────────────────────────
	          Positions
	──────────────────────────────
	A position is a place between two characters of a cell's text, named so that it finds the
	corresponding place in another row's text: "the end of the 2nd word", "after the last `/`".

	→ NOTE: `k` counts from 1 at the start and from -1 at the end, for tokens and marks alike.
	→ NOTE: a fixed character count is only tried within `maxIndexReach` of either end. Deeper in a
	  long cell it rarely means the same place on another row, and naming every character there
	  would make a long cell's candidates grow with the square of its length.
*/

/** How far from either end of a text a fixed character count (`index`) is tried. */
const maxIndexReach = 32

/**
 * A place in a cell's text:
 * - `start`, `end`: the start or end of the text;
 * - `tokenStart`, `tokenEnd`: the start or end of the k-th token of a class;
 * - `before`, `after`: just before or after the k-th occurrence of a punctuation mark;
 * - `index`: a fixed number of code units from the start (`k` ≥ 0) or before the end (`k` < 0).
 */
export type Position =
	| { kind: 'start' }
	| { kind: 'end' }
	| { kind: 'tokenStart' | 'tokenEnd'; cls: TokenClass; k: number }
	| { kind: 'before' | 'after'; mark: string; k: number }
	| { kind: 'index'; k: number }

/**
 * Where a position falls in a text.
 * @returns The code-unit offset, or null when the text hasn't the token, mark or length it names.
 */
export function evalPosition(position: Position, scan: Scan): number | null {
	switch (position.kind) {
		case 'start':
			return 0
		case 'end':
			return scan.text.length
		case 'tokenStart':
			return nth(scan.tokens(position.cls), position.k)?.start ?? null
		case 'tokenEnd':
			return nth(scan.tokens(position.cls), position.k)?.end ?? null
		case 'before': {
			const at = nth(scan.marks(position.mark), position.k)
			return at === undefined ? null : at
		}
		case 'after': {
			const at = nth(scan.marks(position.mark), position.k)
			return at === undefined ? null : at + 1
		}
		case 'index': {
			const at = position.k >= 0 ? position.k : scan.text.length + position.k
			return at >= 0 && at <= scan.text.length ? at : null
		}
	}
}

/**
 * Every position that falls at `at` in a text: the start or end, each token boundary there (counted
 * from the start and from the end), each mark just before or after it, and the fixed index.
 * @param at - A code-unit offset, 0 to the text's length.
 */
export function positionsAt(scan: Scan, at: number): Position[] {
	const text = scan.text
	const found: Position[] = []
	if (at === 0) found.push({ kind: 'start' })
	if (at === text.length) found.push({ kind: 'end' })

	// Listed against the order of preference (last class first, from the end first) on purpose: the
	// learner keeps the first of equal-cost choices, so only `flash-fill-rank.ts` can decide a preference.
	for (const cls of [...tokenClasses].reverse()) {
		const spans = scan.tokens(cls)
		for (let index = 0; index < spans.length; index++) {
			const span = spans[index]
			if (span.start > at) break
			const fromEnd = index - spans.length
			if (span.start === at) found.push({ kind: 'tokenStart', cls, k: fromEnd }, { kind: 'tokenStart', cls, k: index + 1 })
			if (span.end === at) found.push({ kind: 'tokenEnd', cls, k: fromEnd }, { kind: 'tokenEnd', cls, k: index + 1 })
		}
	}

	if (at < text.length && isMark(text[at])) found.push(...markPositions(scan, 'before', text[at], at))
	if (at > 0 && isMark(text[at - 1])) found.push(...markPositions(scan, 'after', text[at - 1], at - 1))

	if (at > 0 && at <= maxIndexReach) found.push({ kind: 'index', k: at })
	if (at < text.length && text.length - at <= maxIndexReach) found.push({ kind: 'index', k: at - text.length })
	return found
}

/** The two names (counted from the start and from the end) of the mark occurrence at `markAt`. */
function markPositions(scan: Scan, kind: 'before' | 'after', mark: string, markAt: number): Position[] {
	const occurrences = scan.marks(mark)
	const index = occurrences.indexOf(markAt)
	return [
		{ kind, mark, k: index - occurrences.length },
		{ kind, mark, k: index + 1 }
	]
}

/*
	──────────────────────────────
	         Case changes
	──────────────────────────────
*/

/** The case changes an extracted piece can get; `title` capitalises each word and lowers the rest. */
export const caseChanges = ['none', 'lower', 'upper', 'title'] as const

/** One of `caseChanges`. */
export type CaseChange = (typeof caseChanges)[number]

/**
 * A text in another case. Title case starts a word at every letter that follows a non-letter, as
 * Excel's PROPER does (`o'brien` → `O'Brien`).
 */
export function changeCase(text: string, change: CaseChange): string {
	switch (change) {
		case 'none':
			return text
		case 'lower':
			return text.toLowerCase()
		case 'upper':
			return text.toUpperCase()
		case 'title':
			return titleCase(text)
	}
}

/** Capitalises each word's first letter and lowers the rest; see `changeCase`. */
function titleCase(text: string): string {
	let out = ''
	let inWord = false
	for (const char of text) {
		const isLetter = letterChar.test(char)
		out += isLetter ? (inWord ? char.toLowerCase() : char.toUpperCase()) : char
		inWord = isLetter
	}
	return out
}

/** A token's initial: its first character with any combining marks on it (`Å` written as `A` + ring stays whole). */
export function initialOf(token: string): string {
	return initialPattern.exec(token)?.[0] ?? ''
}
