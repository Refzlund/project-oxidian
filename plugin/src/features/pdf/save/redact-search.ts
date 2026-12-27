/*
	──────────────────────────────
	  Redact every match, pure
	──────────────────────────────
	What the *Redact every match* dialog searches and adds: words (as Find searches them, `core/find.ts`) or
	a pattern (`write/redaction-marks.ts`, safe against patterns that never finish), counted by page for
	the preview, then turned into redaction marks that aren't already there.

	→ KEY: `redaction-marks.ts` is imported for its matcher only: it has no PDF library in it, so the
	  dialog can search as you type without loading the writing layer.
*/

import { findInPages, type FindMatch } from '../core/find'
import { areUnder } from '../core/letters'
import { preparePages } from '../core/normalize'
import { shared, type PieceAnnotation } from '../core/pieces'
import type { Annotation, RedactionAnnotation } from '../core/types'
import { coverRects, type PageText, type PageTexts } from '../render/page-text'
import type { FoundWords } from '../write/beside-marks'
import type { RedactMark } from '../write/redact-check'
import { findPattern, PatternError, redactionsFromMatches, textMatchRects, type MarkOptions, type TextMatchRects } from '../write/redaction-marks'
import { comparedWith } from '../write/same-words'

/** What the person searches for. */
export interface RedactSearch {
	query: string
	/** Words (without case, as Find does), or a pattern (`\d{4}-\d{4}`). */
	mode: 'words' | 'pattern'
	/** For a pattern: letters match whatever their case. */
	ignoreCase: boolean
}

/** What a search found: matches, or why it couldn't search, and whether it stopped early. */
export interface RedactSearchResult {
	matches: FindMatch[]
	/** The pattern can't be read or isn't supported (in words). */
	error?: string
	/** It found more than `limit` (`limit`), or the pattern costs too much on these pages (`budget`). */
	stopped?: 'limit' | 'budget'
}

/** The most matches one search marks. */
export const matchLimit = 5000

/**
 * Searches the page texts (index 0 = page 1). A blank query finds nothing.
 *
 * @param budget - the most work a pattern may do (`findPattern`); words search in one pass and need none
 */
export function searchPages(texts: readonly string[], search: RedactSearch, budget?: number): RedactSearchResult {
	if (!search.query.trim()) return { matches: [] }
	if (search.mode === 'words') {
		const matches = findInPages(texts, search.query, { limit: matchLimit + 1 })
		return matches.length > matchLimit ? { matches: matches.slice(0, matchLimit), stopped: 'limit' } : { matches }
	}
	try {
		return findPattern(texts, search.query, { ignoreCase: search.ignoreCase, limit: matchLimit, budget })
	} catch (error) {
		if (error instanceof PatternError) return { matches: [], error: error.message }
		throw error
	}
}

/** How many matches each page has, in page order, for the preview. */
export function countsByPage(matches: readonly FindMatch[]): { page: number; count: number }[] {
	const counts = new Map<number, number>()
	for (const match of matches) counts.set(match.page, (counts.get(match.page) ?? 0) + 1)
	return [...counts].sort((a, b) => a[0] - b[0]).map(([page, count]) => ({ page, count }))
}

/** The preview line: "12 matches on 3 pages: page 1 (5), page 4 (6), page 9 (1)". */
export function previewLine(matches: readonly FindMatch[]): string {
	if (!matches.length) return 'No matches'
	const pages = countsByPage(matches)
	const list = pages.map((p) => `page ${p.page} (${p.count})`).join(', ')
	return `${matches.length} ${matches.length === 1 ? 'match' : 'matches'} on ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}: ${list}`
}

/** Whether two marks cover the same: same page, same words, same rectangles. */
const sameMark = (a: RedactionAnnotation, b: RedactionAnnotation) => a.page === b.page && a.text === b.text && JSON.stringify(a.rects) === JSON.stringify(b.rects)

/** The page texts a mark is made from: those searched, and the same with their letters where they're drawn. */
export type SearchedTexts = Pick<PageTexts, 'pages' | 'placed'>

/**
 * Where matches are, their letters by where they're drawn.
 *
 * @param pages - the texts that were searched (index 0 = page 1)
 * @param texts - places their letters; without it a match takes the whole of its line
 */
async function locate(matches: readonly FindMatch[], pages: readonly PageText[], texts: SearchedTexts | null): Promise<{ match: FindMatch; page: PageText }[]> {
	const placed = new Map<number, PageText>()
	for (const { page: number } of matches) {
		const searched = pages[number - 1]
		if (!searched || placed.has(number)) continue
		const page = await texts?.placed(number)
		// (Read again meanwhile, its words recognised say, a match is only right in the text it was found in.)
		placed.set(number, page?.text === searched.text ? page : searched)
	}
	return matches.flatMap((match) => (placed.has(match.page) ? [{ match, page: placed.get(match.page)! }] : []))
}

/** Whether the middle of every letter of a match is under one of the areas. */
function isUnder({ page: number, start, end }: FindMatch, page: PageText, areas: readonly RedactMark[]): boolean {
	const rects = areas.flatMap((area) => (area.page === number ? [area.rect] : []))
	for (let at = start; at < end; at++) {
		if (!page.text[at].trim()) continue
		if (!areUnder(coverRects(page, at, at + 1), rects)) return false
	}
	return true
}

/**
 * The words marked for redaction, wherever else they stand (as *Redact every match* finds them) without a mark over all
 * of them. Words too short to compare are looked for nowhere: those are marked by their place alone.
 *
 * @param marked - the companion's annotations
 * @param areas - what is removed from the pages
 */
export async function unmarkedWords(texts: SearchedTexts, marked: readonly Annotation[], areas: readonly RedactMark[]): Promise<TextMatchRects[]> {
	const words = new Set(marked.flatMap((a) => (a.type === 'redaction' && !a.unplaced && a.text && comparedWith(a.text) ? [a.text] : [])))
	if (!words.size) return []
	const pages = await texts.pages()
	const prepared = preparePages(pages.map((page) => page.text))
	const found: TextMatchRects[] = []
	for (const query of words) {
		for (const { match, page } of await locate(findInPages(prepared, query, { limit: matchLimit }), pages, texts)) {
			// (A name found as part of a longer one is marked with that.)
			if (!isUnder(match, page, [...areas, ...found.flatMap(({ page, rects }) => rects.map((rect) => ({ page, rect })))])) found.push(textMatchRects(page, match))
		}
	}
	return found
}

/**
 * The pages of a copy that have words found on the PDF's own pages: a part that was moved shows them where it is now, and
 * the page it's from still has them, painted over.
 *
 * @param pieces - the moved parts that are in the copy
 */
export function pagesShowing(found: readonly FoundWords[], pieces: readonly PieceAnnotation[]): number[] {
	const pages = new Set<number>()
	for (const { page, rects } of found) {
		pages.add(page)
		for (const { from, page: on } of pieces) if (from.page === page && rects.some((rect) => shared(from.rect, rect))) pages.add(on)
	}
	return [...pages].sort((a, b) => a - b)
}

/**
 * The marks for matches, padded over their words, leaving out those already marked the same way (running
 * the same search twice adds nothing).
 *
 * @param pages - each page's text and runs (index 0 = page 1), as they were searched
 * @param texts - places the letters of those pages (`PageTexts.placed`)
 * @param existing - the companion's annotations
 */
export async function marksFor(matches: readonly FindMatch[], pages: readonly PageText[], texts: SearchedTexts | null, existing: readonly Annotation[], options: MarkOptions): Promise<RedactionAnnotation[]> {
	const located = (await locate(matches, pages, texts)).map(({ match, page }) => textMatchRects(page, match))
	const marks = redactionsFromMatches(located, options)
	const already = existing.filter((a): a is RedactionAnnotation => a.type === 'redaction')
	return marks.filter((mark) => !already.some((old) => sameMark(old, mark)))
}
