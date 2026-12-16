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
import type { Annotation, RedactionAnnotation } from '../core/types'
import type { PageText } from '../render/page-text'
import { findPattern, PatternError, redactionsFromMatches, textMatchRects, type MarkOptions } from '../write/redaction-marks'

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

/**
 * The marks for matches, padded over their words, leaving out those already marked the same way (running
 * the same search twice adds nothing).
 *
 * @param pages - each page's text and runs (index 0 = page 1), for the rectangles
 * @param existing - the companion's annotations
 */
export function marksFor(matches: readonly FindMatch[], pages: readonly PageText[], existing: readonly Annotation[], options: MarkOptions): RedactionAnnotation[] {
	const located = matches.flatMap((match) => (pages[match.page - 1] ? [textMatchRects(pages[match.page - 1], match)] : []))
	const marks = redactionsFromMatches(located, options)
	const already = existing.filter((a): a is RedactionAnnotation => a.type === 'redaction')
	return marks.filter((mark) => !already.some((old) => sameMark(old, mark)))
}
