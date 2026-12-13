import { asPrepared, normalizeText, originalRange, type PreparedPages } from './normalize'
import type { PageNumber, UserRect } from './types'

/*
	──────────────────────────────
	          Find in a PDF
	──────────────────────────────
	`Ctrl/Cmd+F` in the PDF view searches each page's text (design → Find): without case, with words broken
	at a line end joined again and runs of spaces as one, so a phrase found on screen is found by typing it.
	PDF.js's own find controller isn't reachable through `loadPdfJs()`, so this is ours.
	It also searches your own text boxes (`findInTextBoxes`), by the same rules, listed after the page's matches.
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

/** A text box of the companion note, as find searches it. */
export interface SearchedTextBox {
	/** The annotation's id. */
	id: string
	page: PageNumber
	/** Its box in the page's user space. */
	rect: UserRect
	/** What it says, as a reader sees it (Markdown marks taken away). */
	text: string
}

/** A text box find matched: the whole box is the match (it is marked and brought into view as one). */
export interface TextBoxMatch {
	id: string
	page: PageNumber
	rect: UserRect
}

/**
 * The text boxes whose text holds the query, by the rules page text is searched with (`findInPages`: no case,
 * hyphenated line ends joined, runs of spaces as one), in reading order: page, then top to bottom (user space
 * grows up), then left to right. A box holding the query twice is one match: stepping on stays in place otherwise.
 * @param query - what was typed; blank finds nothing
 */
export function findInTextBoxes(boxes: readonly SearchedTextBox[], query: string): TextBoxMatch[] {
	const needle = normalizeText(query, { fold: true }).text
	if (!needle) return []
	return boxes
		.filter((box) => normalizeText(box.text, { fold: true }).text.includes(needle))
		.sort((a, b) => a.page - b.page || b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0])
		.map(({ id, page, rect }) => ({ id, page, rect }))
}
