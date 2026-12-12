import { asPrepared, normalizeText, originalRange, type PreparedPages } from './normalize'
import type { PageNumber } from './types'

/*
	──────────────────────────────
	          Find in a PDF
	──────────────────────────────
	`Ctrl/Cmd+F` in the PDF view searches each page's text (design → Find): without case, with words broken
	at a line end joined again and runs of spaces as one, so a phrase found on screen is found by typing it.
	PDF.js's own find controller isn't reachable through `loadPdfJs()`, so this is ours.
*/

/** One match. */
export interface FindMatch {
	/** The page it is on. */
	page: PageNumber
	/** First character, in that page's original text (as given). */
	start: number
	/** Just after the last character, in the original text. */
	end: number
}

/** The most matches returned unless asked otherwise, so a one-letter search can't flood the view. */
export const defaultFindLimit = 10000

/**
 * Every place a query occurs in the page texts, in page order and then text order, not overlapping.
 * @param pageTexts - each page's text (index 0 = page 1), or `preparePages` of them to reuse across keystrokes
 * @param query - what was typed; blank finds nothing
 * @param options.limit - the most matches to return
 */
export function findInPages(pageTexts: readonly string[] | PreparedPages, query: string, options: { limit?: number } = {}): FindMatch[] {
	const needle = normalizeText(query, { fold: true }).text
	if (!needle) return []
	const pages = asPrepared(pageTexts)
	const limit = options.limit ?? defaultFindLimit
	const matches: FindMatch[] = []
	for (let index = 0; index < pages.texts.length && matches.length < limit; index++) {
		const folded = pages.folded(index)
		for (let at = folded.text.indexOf(needle); at >= 0 && matches.length < limit; at = folded.text.indexOf(needle, at + needle.length)) {
			const [start, end] = originalRange(folded, at, at + needle.length)
			matches.push({ page: index + 1, start, end })
		}
	}
	return matches
}
