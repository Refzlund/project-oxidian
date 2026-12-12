import { asPrepared, normalizeText, originalRange, type NormalizedText, type PreparedPages } from './normalize'
import type { PageNumber, TextQuote } from './types'

/*
	──────────────────────────────
	    Finding a quote again
	──────────────────────────────
	When the PDF itself changes (a new version of a paper), each text annotation is found again by its quote:
	the exact words plus a little context either side, the W3C TextQuoteSelector way (design → When the PDF
	itself changes). Text is compared after `normalizeText`, so re-typesetting (line breaks, hyphenation,
	ligatures, spacing) never counts as a change.

	Search order: exactly on its own page, then on the pages near it, then anywhere; only then approximately
	(bounded edit distance), in the same page order. Within a stage the occurrence whose context matches best
	wins, so a common phrase is placed where its neighbours still are.

	→ KEY: a far exact match whose context no longer fits (fewer than half its context characters agree) is
	  weaker than a slightly changed passage on its own or a near page: "the results" on page 9 must not win
	  over "the result" on page 3. So such a match is taken only when nothing near matches even approximately.
	→ KEY: `fuzzy` means *Check this*: the text was found only approximately, or exactly but on another page with
	  context that no longer fits. It never goes in silently, and `pageShift` only trusts matches whose
	  context fits.
	→ NOTE: approximate matching runs in full on the own and nearby pages. Farther pages are only searched
	  where stretches of the quote (8-character seeds) still occur exactly: one seed for a short quote, two
	  agreeing on where it starts for a quote of 5 seeds or more.
	  At most 8 seeds per quote, spread along it, since each is a scan of every far page. That can miss a far
	  match changed in all but one seed. Measured on 1,000 pages of 200-word prose: a missing 1,500-character
	  quote costs about 0.4 s once the pages are prepared (preparing them costs about 0.5 s per form, once).
*/

/** Where a quote was found. */
export interface QuoteMatch {
	/** The page it is on. */
	page: PageNumber
	/** First character, in that page's ORIGINAL text (as given, before clean-up). */
	start: number
	/** Just after the last character, in the original text. */
	end: number
	/** It needs a look (*Check this*): found only approximately, or on another page with its context changed. */
	fuzzy: boolean
	/** How much of the quote's context agrees around it, 0–1 (1 when the quote has none). */
	context: number
	/** Edits between the quote and the text found (0 for an exact match), after clean-up. */
	errors: number
}

/** How hard to look. */
export interface FindQuoteOptions {
	/** Pages either side of its own page searched before the whole document. */
	near?: number
	/** The most edits approximate matching allows, as a share of the quote's length. */
	maxErrorShare?: number
	/**
	 * The most edit-distance cells approximate matching may compute for one quote (`approximateWork`);
	 * past it the search stops with what it has.
	 */
	maxWork?: number
}

/**
 * The default work budget: about a tenth of a second on a desktop.
 * → KEY: approximate matching costs the quote's length times each window's length. A text where every
 *   page is made of the same few words opens a window almost everywhere, and a long quote then took
 *   seconds. That happened in a test on 2026-12-13, and it would happen for every highlight re-placed
 *   in such a PDF. Past the budget the quote is *Couldn't place* (or its best match so far, still flagged
 *   fuzzy), never misplaced silently.
 */
const approximateWork = 30_000_000

/** Context compared on each side of a match, in characters. */
const contextLength = 32

/** A match whose context agrees at least this much ends its stage's search. */
const goodContext = 0.5

/** Quotes shorter than this (after clean-up) are never matched approximately: anything would match. */
const minFuzzyLength = 8

/** The length of the exact stretches used to find where a far-away approximate match could be. */
const seedLength = 8

/** The most seeds looked for on each far page. */
const maxSeeds = 8

/** From this many seeds on, two must agree on a start before a far page is searched there. */
const pairedSeeds = 5

/**
 * How well the text around a match agrees with the quote's context: the share of the prefix's last and the
 * suffix's first characters (up to `contextLength` each) that match, reading outwards from the match.
 * @returns 0–1; 1 when the quote has no context
 */
function contextScore(text: string, start: number, end: number, prefix: string, suffix: string): number {
	const before = prefix.slice(-contextLength)
	const after = suffix.slice(0, contextLength)
	if (!before.length && !after.length) return 1
	// The quote's context was cleaned up on its own, so the space between it and the match isn't in it.
	let i = start - (text[start - 1] === ' ' ? 2 : 1)
	let matched = 0
	for (let k = before.length - 1; k >= 0 && i >= 0 && text[i] === before[k]; k--, i--) matched++
	let j = end + (text[end] === ' ' ? 1 : 0)
	for (let k = 0; k < after.length && j < text.length && text[j] === after[k]; k++, j++) matched++
	return matched / (before.length + after.length)
}

/** Pages in search order: its own, then the near ones (nearest first, earlier first), then the rest. */
function searchOrder(count: number, own: number, near: number): { index: number; stage: number; distance: number }[] {
	const order: { index: number; stage: number; distance: number }[] = []
	for (let distance = 0; distance < count; distance++) {
		for (const index of distance ? [own - distance, own + distance] : [own]) {
			if (index < 0 || index >= count) continue
			order.push({ index, stage: distance === 0 ? 0 : distance <= near ? 1 : 2, distance })
		}
	}
	return order
}

/** An exact occurrence considered. */
interface Candidate {
	index: number
	/** 0: its own page, 1: a near page, 2: farther. */
	stage: number
	start: number
	end: number
	score: number
	distance: number
}

/** The better of two candidates: higher context score, then nearer, then earlier. */
const better = (a: Candidate, b: Candidate | null) => !b || a.score > b.score || (a.score === b.score && (a.distance < b.distance || (a.distance === b.distance && a.start < b.start)))

/** Finds the quote's exact words, stage by stage (see the file's notes). */
function findExact(pages: PreparedPages, order: ReturnType<typeof searchOrder>, exact: string, prefix: string, suffix: string): Candidate | null {
	let best: Candidate | null = null
	let stage = 0
	for (const { index, stage: pageStage, distance } of order) {
		if (pageStage !== stage) {
			if (best && best.score >= goodContext) return best
			stage = pageStage
		}
		const text = pages.exact(index).text
		for (let at = text.indexOf(exact); at >= 0; at = text.indexOf(exact, at + 1)) {
			const candidate = { index, stage: pageStage, start: at, end: at + exact.length, score: contextScore(text, at, at + exact.length, prefix, suffix), distance }
			if (better(candidate, best)) best = candidate
		}
	}
	return best
}

/**
 * The best place a pattern ends in `text[from, to)` with at most `k` edits (Sellers' algorithm with
 * Ukkonen's cut-off: only rows that can still be within `k` are worked out).
 * @returns the end offset and edit count of the best match (fewest edits, then earliest, run on through equal
 *   ends), or null
 */
function bestEnd(pattern: string, text: string, k: number, from = 0, to = text.length): { end: number; errors: number } | null {
	const m = pattern.length
	const column = new Int32Array(m + 1)
	for (let i = 0; i <= m; i++) column[i] = i
	let lastActive = Math.min(k, m)
	let best: { end: number; errors: number } | null = null
	for (let j = from; j < to; j++) {
		const c = text.charCodeAt(j)
		let diagonal = 0
		const top = Math.min(m, lastActive + 1)
		for (let i = 1; i <= top; i++) {
			const left = column[i]
			let value = diagonal + (pattern.charCodeAt(i - 1) === c ? 0 : 1)
			if (left + 1 < value) value = left + 1
			if (column[i - 1] + 1 < value) value = column[i - 1] + 1
			diagonal = left
			column[i] = value
		}
		// Rows below `top` keep values from the last column that worked them out, when they were already more
		// than k away (or their starting values, i > k), so reading one later can never pass for a match.
		lastActive = top
		while (lastActive > 0 && column[lastActive] > k) lastActive--
		// Equal edits one character further on: run on, so a changed last letter ("systen" for "system") is
		// taken whole rather than cut short as a deletion ("syste").
		if (lastActive === m && (!best || column[m] < best.errors || (column[m] === best.errors && best.end === j))) best = { end: j + 1, errors: column[m] }
	}
	return best
}

/**
 * How long a match starting exactly at the start of `text` is, with the fewest edits (ties: the length
 * nearest the pattern's).
 */
function anchoredLength(pattern: string, text: string): number {
	const m = pattern.length
	let previous = Array.from({ length: text.length + 1 }, (_, j) => j)
	for (let i = 1; i <= m; i++) {
		const current = [i]
		for (let j = 1; j <= text.length; j++) {
			current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (pattern[i - 1] === text[j - 1] ? 0 : 1))
		}
		previous = current
	}
	let best = 0
	for (let j = 1; j <= text.length; j++) {
		if (previous[j] < previous[best] || (previous[j] === previous[best] && Math.abs(j - m) < Math.abs(best - m))) best = j
	}
	return best
}

/**
 * The stretches of `text` worth matching approximately: where exact occurrences of the pattern's seeds put
 * its start. With `pairedSeeds` seeds or more, two different seeds must agree on a start (within `k`) before
 * a window opens: in ordinary prose one 8-character seed occurs almost everywhere, two agreeing ones don't.
 */
function seedWindows(pattern: string, text: string, k: number): [number, number][] {
	// Each seed is a scan of the whole page, so a long quote uses at most `maxSeeds`, spread along it.
	const slots = Math.floor(pattern.length / seedLength)
	const seeds = Math.min(slots, maxSeeds)
	// A short quote (under 5 seeds) can lose all but one seed to two changed letters, so one seed must do.
	const needed = seeds >= pairedSeeds ? 2 : 1
	/** Where each seed occurrence says the pattern would start, and which seed said it. */
	const starts: { start: number; seed: number }[] = []
	for (let s = 0; s < seeds; s++) {
		const offset = Math.floor((s * slots) / seeds) * seedLength
		const seed = pattern.slice(offset, offset + seedLength)
		let found = 0
		for (let at = text.indexOf(seed); at >= 0 && found < 50; at = text.indexOf(seed, at + 1), found++) starts.push({ start: at - offset, seed: s })
	}
	starts.sort((a, b) => a.start - b.start)

	const windows: [number, number][] = []
	for (let i = 0; i < starts.length; ) {
		let j = i
		const agreeing = new Set([starts[i].seed])
		while (j + 1 < starts.length && starts[j + 1].start - starts[j].start <= k) agreeing.add(starts[++j].seed)
		if (agreeing.size >= needed) windows.push([Math.max(0, starts[i].start - k), Math.min(text.length, starts[j].start + pattern.length + k)])
		i = j + 1
	}
	const merged: [number, number][] = []
	for (const w of windows) {
		const last = merged.at(-1)
		if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1])
		else merged.push([...w])
	}
	return merged
}

/** A string's UTF-16 code units in reverse (the edit-distance code works in code units). */
const reversed = (text: string) => text.split('').reverse().join('')

/**
 * The stretch of `text[from, to)` closest to `pattern`: the fewest edits (insertions, deletions,
 * substitutions), at most `maxErrors`, and always fewer than the pattern's length (deleting the whole
 * pattern "matches" anywhere, so it is no match).
 * @returns where it starts and ends in `text`, and its edit count; null when nothing is close enough
 * @example approximateMatch('system', 'a closed systen here', 2) // { start: 9, end: 15, errors: 1 }
 */
export function approximateMatch(pattern: string, text: string, maxErrors: number, from = 0, to = text.length): { start: number; end: number; errors: number } | null {
	const k = Math.min(maxErrors, pattern.length - 1)
	if (k < 0) return null
	const found = bestEnd(pattern, text, k, from, to)
	if (!found) return null
	// The start: the same search run backwards from the end, anchored there.
	const windowStart = Math.max(from, found.end - pattern.length - k)
	const length = anchoredLength(reversed(pattern), reversed(text.slice(windowStart, found.end)))
	return { start: found.end - length, end: found.end, errors: found.errors }
}

/** Finds the quote approximately, stage by stage: the first stage with any match gives its closest. */
function findApproximate(pages: PreparedPages, order: ReturnType<typeof searchOrder>, pattern: string, k: number, maxWork: number): { index: number; start: number; end: number; errors: number } | null {
	let best: { index: number; start: number; end: number; errors: number; distance: number } | null = null
	let stage = 0
	/** Edit-distance cells computed so far (pattern length × window length per window). */
	let work = 0
	for (const { index, stage: pageStage, distance } of order) {
		if (pageStage !== stage) {
			if (best) return best
			stage = pageStage
		}
		const text = pages.folded(index).text
		const windows: [number, number][] = pageStage < 2 || pattern.length < 2 * seedLength ? [[0, text.length]] : seedWindows(pattern, text, k)
		for (const [from, to] of windows) {
			work += pattern.length * (to - from)
			if (work > maxWork) return best
			const found = approximateMatch(pattern, text, k, from, to)
			if (!found || (best && (found.errors > best.errors || (found.errors === best.errors && distance >= best.distance)))) continue
			best = { index, ...found, distance }
		}
	}
	return best
}

/** A match in normalized text as a match in the page's original text. */
function toOriginal(normalized: NormalizedText, index: number, start: number, end: number, found: Pick<QuoteMatch, 'fuzzy' | 'errors' | 'context'>): QuoteMatch {
	const [from, to] = originalRange(normalized, start, end)
	return { page: index + 1, start: from, end: to, ...found }
}

/**
 * Finds a quote again in a PDF's page texts.
 * @param quote - the stored quote (exact words and context)
 * @param pages - each page's text (index 0 = page 1), or `preparePages` of them when finding many quotes
 * @param page - the page it was on; search starts there
 * @returns where it is, in the original page text, or null when it can't be found even approximately
 */
export function findQuote(quote: TextQuote, pages: readonly string[] | PreparedPages, page: PageNumber, options: FindQuoteOptions = {}): QuoteMatch | null {
	const prepared = asPrepared(pages)
	const count = prepared.texts.length
	const exact = normalizeText(quote.exact).text
	if (!count || !exact) return null
	const own = Math.min(Math.max(Math.round(page) - 1, 0), count - 1)
	const order = searchOrder(count, own, options.near ?? 2)

	const found = findExact(prepared, order, exact, normalizeText(quote.prefix).text, normalizeText(quote.suffix).text)
	const exactMatch = (c: Candidate) =>
		toOriginal(prepared.exact(c.index), c.index, c.start, c.end, { fuzzy: c.score < goodContext && c.index !== own, errors: 0, context: c.score })
	if (found && (found.score >= goodContext || found.stage < 2)) return exactMatch(found)

	// Nothing exact, or only far away with its context gone: a changed passage near its page is likelier.
	const pattern = normalizeText(quote.exact, { fold: true }).text
	const k = Math.max(1, Math.floor(pattern.length * (options.maxErrorShare ?? 0.2)))
	const approximately = (stages: (stage: number) => boolean) => {
		if (pattern.length < minFuzzyLength) return null
		const best = findApproximate(prepared, order.filter((o) => stages(o.stage)), pattern, k, options.maxWork ?? approximateWork)
		if (!best) return null
		const text = prepared.folded(best.index)
		const context = contextScore(text.text, best.start, best.end, normalizeText(quote.prefix, { fold: true }).text, normalizeText(quote.suffix, { fold: true }).text)
		return toOriginal(text, best.index, best.start, best.end, { fuzzy: true, errors: best.errors, context })
	}
	const near = approximately((stage) => stage < 2)
	if (near) return near
	if (found) return exactMatch(found)
	return approximately((stage) => stage === 2)
}

/** One annotation's page before, and where its quote was found again (null: *Couldn't place*). */
export interface Refound {
	page: PageNumber
	match: QuoteMatch | null
}

/**
 * The page shift the re-found quotes agree on, so drawings and bookmarks can follow it (a page inserted at
 * the front moves everything by one). Only matches whose context still fits may decide: a quote's words
 * found far away in another passage say nothing about where the pages went, and a shift moves every drawing.
 * Among those, exact matches decide; approximate ones only when there are no exact ones.
 * @returns the shift (new page − old page), or null when no fitting match was found or they disagree
 */
export function pageShift(results: readonly Refound[]): number | null {
	const found = results.filter((r): r is Refound & { match: QuoteMatch } => r.match !== null && r.match.context >= goodContext)
	const exact = found.filter((r) => !r.match.fuzzy)
	const deciding = exact.length ? exact : found
	if (!deciding.length) return null
	const shift = deciding[0].match.page - deciding[0].page
	return deciding.every((r) => r.match.page - r.page === shift) ? shift : null
}
