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

import { asWritten } from '../core/companion'
import { findInPages, type FindMatch } from '../core/find'
import { areUnder } from '../core/letters'
import { preparePages } from '../core/normalize'
import { outside, shared, type PieceAnnotation } from '../core/pieces'
import type { Annotation, RedactionAnnotation, UserRect } from '../core/types'
import { coverRects, inkRects, spreadRects, type PageText, type PageTexts } from '../render/page-text'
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

/** A mark for a match. */
export interface MatchMark {
	mark: RedactionAnnotation
	/**
	 * Where it was made for the same match before marks followed the letters (`spreadRects`). Null where they can't be
	 * followed now either, and where a mark there covers letters that this one doesn't.
	 */
	spread: UserRect[] | null
}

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

/** How much of a letter may be left out for rounding, in points: a note holds places to a hundredth. */
const rounding = 0.02

/** Whether marks have all the ink that others have. (Plain numbers: a page may have thousands of matches, each compared with all its letters.) */
function haveInkOf(marks: readonly UserRect[], others: readonly UserRect[], ink: readonly UserRect[]): boolean {
	const lost = others.flatMap((other) => outside(other, marks))
	return !lost.some(([l, b, r, t]) => ink.some((letter) => Math.min(r, letter[2]) - Math.max(l, letter[0]) > rounding && Math.min(t, letter[3]) - Math.max(b, letter[1]) > rounding))
}

/**
 * The marks for matches, padded over their words.
 *
 * @param pages - each page's text and runs (index 0 = page 1), as they were searched
 * @param texts - places the letters of those pages (`PageTexts.placed`)
 */
export async function marksFor(matches: readonly FindMatch[], pages: readonly PageText[], texts: SearchedTexts | null, options: MarkOptions): Promise<MatchMark[]> {
	/** Each page's ink, once it's asked for. */
	const inks = new Map<PageText, UserRect[]>()
	return (await locate(matches, pages, texts)).flatMap(({ match, page }): MatchMark[] => {
		const [mark] = redactionsFromMatches([textMatchRects(page, match)], options)
		if (!mark) return []
		const searched = pages[match.page - 1]
		if (page === searched) return [{ mark, spread: null }]
		const rects = spreadRects(searched, page, match.start, match.end)
		if (!rects) return [{ mark, spread: null }]
		const [spread] = redactionsFromMatches([{ page: match.page, rects, text: '' }], options)
		const ink = inks.get(page) ?? inkRects(page)
		inks.set(page, ink)
		return [{ mark, spread: haveInkOf(mark.rects, spread.rects, ink) ? spread.rects : null }]
	})
}

/** What marks do to a companion's annotations. */
export interface Marked {
	annotations: Annotation[]
	/** How many marks are new. */
	added: number
	/** How many marks made earlier were moved onto their words, and how many were taken away as their words have another. */
	moved: number
	dropped: number
}

/** The words of a mark and where they are, to compare: its rectangles as the note holds them. */
const placeOf = (mark: RedactionAnnotation, rects = mark.rects) => JSON.stringify([mark.page, mark.map, mark.text, (asWritten({ ...mark, rects }) as RedactionAnnotation).rects])

/**
 * Adds marks for matches, but where they are already (the same search twice adds nothing).
 *
 * → KEY: a mark made for the same match before marks followed the letters is moved onto them, and keeps its colour and
 *   label. It's known by its words and place; any other stays as it is, and the new one is added beside it. So does one
 *   that covers more than its own words (`MatchMark.spread`): nothing is less covered afterwards.
 * → GOTCHA: a match's earlier place can be where another match of the same words is, on a line of letters all half or
 *   twice as wide as each other. So a mark on any match stays, and an earlier one is moved for one match only: each
 *   match has a mark afterwards.
 */
export function withMarks(annotations: readonly Annotation[], made: readonly MatchMark[]): Marked {
	const places = new Set(made.map(({ mark }) => placeOf(mark)))
	/** The places that have a mark, and the marks elsewhere by theirs. */
	const marked = new Set<string>()
	const others = new Map<string, RedactionAnnotation[]>()
	for (const mark of annotations) {
		if (mark.type !== 'redaction' || mark.unplaced) continue
		const place = placeOf(mark)
		if (places.has(place)) marked.add(place)
		else others.set(place, [...(others.get(place) ?? []), mark])
	}

	const added: RedactionAnnotation[] = []
	const moved = new Map<Annotation, RedactionAnnotation>()
	const dropped = new Set<Annotation>()
	for (const { mark, spread } of made) {
		const [place, before] = [placeOf(mark), spread && placeOf(mark, spread)]
		const earlier = (before && others.get(before)) || []
		// (Of several in one place the last is moved: it's the one seen, on top of the others.)
		const top = marked.has(place) ? undefined : earlier.at(-1)
		for (const each of earlier) {
			if (each === top) moved.set(each, { ...each, rects: mark.rects })
			else dropped.add(each)
		}
		if (before) others.delete(before)
		if (top) marked.add(place)
		if (!marked.has(place)) added.push(mark)
		marked.add(place)
	}
	const kept = annotations.flatMap((annotation) => (dropped.has(annotation) ? [] : [moved.get(annotation) ?? annotation]))
	return { annotations: [...kept, ...added], added: added.length, moved: moved.size, dropped: dropped.size }
}
