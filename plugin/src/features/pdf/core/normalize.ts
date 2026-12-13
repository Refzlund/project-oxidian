/*
	──────────────────────────────
	   Page text, normalized
	──────────────────────────────
	PDF.js gives a page's text with line breaks, end-of-line hyphens, ligatures (`ﬁ`) and runs of spaces
	that change whenever a PDF is re-typeset. Finding a quote again (`anchor.ts`) and searching (`find.ts`)
	both compare text after the same clean-up, and both must report ranges in the ORIGINAL text, so the
	clean-up keeps, for every character it produces, the stretch of the original it came from.

	→ GOTCHA: offsets are UTF-16 code units, as JavaScript strings count them. A ligature expands to two
	  normalized characters that both point at the one original character.
*/

/** A text after clean-up, with where each of its characters came from in the original. */
export interface NormalizedText {
	/** The cleaned-up text. */
	text: string
	/** For each character of `text`, the original offset it starts at. */
	from: number[]
	/** For each character of `text`, the original offset just after the stretch it came from. */
	to: number[]
}

/** How text is cleaned up. */
export interface NormalizeOptions {
	/** Compare without case (search); quotes are compared with case first (`anchor.ts`). */
	fold?: boolean
}

/** Characters that vanish: soft hyphens and zero-width spaces/joiners, which PDFs scatter through words. */
const invisible = /[\u00ad\u200b-\u200d\u2060\ufeff]/

/** A hyphen that can end a line inside a word. */
const lineHyphen = /[-\u2010\u2011]/

/** Whitespace, including the no-break spaces PDFs use for justification. */
const space = /\s/

/** A letter in any script (only a hyphen after a letter is taken for a word broken across lines). */
const letter = /\p{L}/u

/**
 * Cleans up a page's text for comparing: drops soft hyphens and zero-width characters, joins words broken
 * by a hyphen at a line end (`exam-\nple` → `example`), expands compatibility characters (ligatures,
 * full-width forms: NFKC per character), collapses every run of whitespace to one space and trims both ends.
 * With `fold`, lower-cases too.
 * @param text - the original text, line breaks included
 * @returns the cleaned text with, per character, the original range it came from
 * @example normalizeText('exam-\n  ple  one').text === 'example one'
 */
export function normalizeText(text: string, options: NormalizeOptions = {}): NormalizedText {
	const out: string[] = []
	const from: number[] = []
	const to: number[] = []
	/** Where the whitespace run waiting to be written as one space started, or -1. */
	let pendingSpace = -1
	let pendingSpaceEnd = -1

	const emit = (chars: string, start: number, end: number) => {
		if (pendingSpace >= 0 && out.length) {
			out.push(' ')
			from.push(pendingSpace)
			to.push(pendingSpaceEnd)
		}
		pendingSpace = -1
		for (let k = 0; k < chars.length; k++) {
			out.push(chars[k])
			from.push(start)
			to.push(end)
		}
	}

	let i = 0
	while (i < text.length) {
		const code = text.codePointAt(i)!
		const char = String.fromCodePoint(code)
		const end = i + char.length

		if (invisible.test(char)) {
			i = end
			continue
		}
		if (space.test(char)) {
			if (pendingSpace < 0) pendingSpace = i
			pendingSpaceEnd = end
			i = end
			continue
		}
		if (lineHyphen.test(char) && endsLineInWord(text, i, end)) {
			// Skip the hyphen and the line break with the indentation after it: the word goes on.
			i = skipLineBreak(text, end)
			continue
		}

		let clean = char.normalize('NFKC')
		if (options.fold) clean = clean.toLowerCase()
		emit(clean, i, end)
		i = end
	}
	return { text: out.join(''), from, to }
}

/**
 * Whether the hyphen at `[at, end)` ends a line in the middle of a word: a letter before it, only spaces
 * then a line break after it, and a letter starting the next line.
 */
function endsLineInWord(text: string, at: number, end: number): boolean {
	const before = text.codePointAt(at - 1 >= 0 && isLowSurrogate(text.charCodeAt(at - 1)) ? at - 2 : at - 1)
	if (before === undefined || !letter.test(String.fromCodePoint(before))) return false
	let j = end
	while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++
	if (text[j] !== '\n' && text[j] !== '\r') return false
	const next = skipLineBreak(text, end)
	const after = text.codePointAt(next)
	return after !== undefined && letter.test(String.fromCodePoint(after))
}

/** The offset after the spaces, one line break and the next line's indentation starting at `at`. */
function skipLineBreak(text: string, at: number): number {
	let j = at
	while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++
	if (text[j] === '\r') j++
	if (text[j] === '\n') j++
	while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++
	return j
}

/** Whether a UTF-16 unit is the second half of a character outside the Basic Multilingual Plane. */
const isLowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff

/**
 * The original range a stretch of normalized text came from.
 * @param normalized - what `normalizeText` returned
 * @param start - first normalized character
 * @param end - just after the last normalized character (> start)
 * @returns `[from, to)` in the original text
 */
export function originalRange(normalized: NormalizedText, start: number, end: number): [number, number] {
	return [normalized.from[start], normalized.to[end - 1]]
}

/**
 * Page texts with their normalized forms worked out once, on demand: re-placing hundreds of highlights or
 * searching as you type reads every page many times.
 */
export interface PreparedPages {
	/** The original texts; index 0 is page 1. */
	readonly texts: readonly string[]
	/** The page's text normalized with case kept (quotes). */
	exact(index: number): NormalizedText
	/** The page's text normalized and lower-cased (search, approximate matching). */
	folded(index: number): NormalizedText
}

/**
 * Wraps page texts so each page is normalized at most once per form.
 * @param texts - each page's text, index 0 = page 1
 */
export function preparePages(texts: readonly string[]): PreparedPages {
	const exact: (NormalizedText | undefined)[] = []
	const folded: (NormalizedText | undefined)[] = []
	return {
		texts,
		exact: (index) => (exact[index] ??= normalizeText(texts[index] ?? '')),
		folded: (index) => (folded[index] ??= normalizeText(texts[index] ?? '', { fold: true }))
	}
}

/** Prepared pages as they are, or plain texts prepared. */
export const asPrepared = (pages: readonly string[] | PreparedPages): PreparedPages =>
	Array.isArray(pages) ? preparePages(pages as readonly string[]) : (pages as PreparedPages)
