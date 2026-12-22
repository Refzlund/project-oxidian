import { describe, expect, test } from 'bun:test'
import { emptyCompanion } from '../core/companion'
import { preparePages } from '../core/normalize'
import { pdfVersionState, recordRemap } from '../core/remap'
import type { Annotation, Companion } from '../core/types'
import { confirmPlaced, oldPageOf, placeAgain, placeOneAgain, problemsOf, searchedFor } from './refind'

const filler = (n: number) => Array.from({ length: 40 }, (_, i) => `Filler sentence ${n}.${i} about nothing in particular.`).join(' ')

const highlight = (id: string, page: number, exact: string, prefix: string, suffix: string): Annotation =>
	({ id, type: 'highlight', page, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact, prefix, suffix } }) as Annotation

/** The old PDF: page 1 and page 2 each hold one passage that was highlighted. */
const oldPages = [`${filler(1)} The importance of being earnest is a play. ${filler(2)}`, `${filler(3)} Gravity bends light around heavy stars. ${filler(4)}`]

const companion: Companion = {
	...emptyCompanion(),
	header: { version: 1, pageMap: 0, remaps: [], sha256: 'old', size: 100, pages: 2 },
	annotations: [
		highlight('h1', 1, 'The importance of being earnest', `${filler(1).slice(-20)} `, ' is a play.'),
		highlight('h2', 2, 'Gravity bends light', `${filler(3).slice(-20)} `, ' around heavy stars.'),
		{ id: 's1', type: 'stroke', page: 2, map: 0, x: 600, y: 100, w: 20, h: 20, points: [[0, 0, 0.5]] } as Annotation
	]
}

test('only highlights and quotes are searched for, and those not found last time', () => {
	const lost = { ...highlight('lost', 1, 'gone', '', ''), unplaced: 'not-found' as const }
	const deleted = { ...highlight('deleted', 1, 'gone', '', ''), unplaced: 'page-deleted' as const }
	expect(searchedFor({ ...companion, unplaced: [lost, deleted] }).map((a) => a.id)).toEqual(['h1', 'h2', 'lost'])
})

test('a mark on recognised words stays on its page while the changed PDF has no text there to look in, to be checked; one with numbers is gone', () => {
	const scanned = { ...companion, annotations: [highlight('read', 2, 'Gravity bends light', '', ''), { ...highlight('typed', 2, 'Gravity bends light', '', ''), selection: [0, 0, 0, 5] } as Annotation] }
	const next = placeAgain(scanned, preparePages(['A new title page.', '']), { id: 'r1', sha256: 'new', size: 120, count: 2 })
	expect(next.annotations).toMatchObject([{ id: 'read', page: 2, map: 1, quads: [[72, 640, 410, 652]], unverified: true }])
	expect(next.unplaced).toMatchObject([{ id: 'typed', unplaced: 'not-found' }])
	// Once the page has text it can be looked in, and it isn't there: gone, as any mark's words are.
	const read = placeAgain(scanned, preparePages(['A new title page.', 'Other words.']), { id: 'r1', sha256: 'new', size: 120, count: 2 })
	expect(read.annotations).toEqual([])
})

test('a mark on words of a moved part stays on the part, to be checked, and what it is found on doesn’t shift the rest', () => {
	// Page 2 has a part of page 1 on it, and a highlight on that part's words, whose place on page 1 is covered.
	const part = { id: 'p', type: 'piece', page: 2, map: 0, x: 72, y: 630, w: 340, h: 30, from: { page: 1, map: 0, rect: [72, 100, 412, 130] }, paper: '#ffffff' } as unknown as Annotation
	const onPart = highlight('moved', 2, 'The importance of being earnest', '', '')
	const mark = { id: 'r', type: 'redaction', page: 2, map: 0, rects: [[10, 10, 90, 30]] } as unknown as Annotation
	const next = placeAgain({ ...companion, annotations: [part, onPart, mark] }, preparePages([`${oldPages[0]} Changed.`, oldPages[1]]), { id: 'r1', sha256: 'new', size: 120, count: 2 }, () => ({ quads: [[1, 2, 3, 4]] }))
	expect(next.annotations).toEqual([
		{ ...part, map: 1, from: { page: 1, map: 1, rect: [72, 100, 412, 130] } } as unknown as Annotation,
		{ ...onPart, map: 1, unverified: true } as Annotation,
		{ ...mark, map: 1 }
	])
	// One on the page's own words under the part, which has their numbers, is looked for as any is.
	const own = { ...highlight('own', 2, 'Gravity bends light', '', ''), selection: [0, 0, 0, 5] } as Annotation
	expect(placeAgain({ ...companion, annotations: [part, own] }, preparePages(['A new title page.', ...oldPages]), { id: 'r1', sha256: 'new', size: 120, count: 3 }).annotations.map((a) => a.page)).toEqual([3, 3])
})

test('a page inserted at the front: quotes are found one page on, and drawings follow the shift they agree on', () => {
	const newPages = ['A new title page.', ...oldPages]
	const next = placeAgain(companion, preparePages(newPages), { id: 'r1', sha256: 'new', size: 120, count: 3 }, () => ({ quads: [[1, 2, 3, 4]] }))
	const byId = new Map(next.annotations.map((a) => [a.id, a]))
	expect(byId.get('h1')).toMatchObject({ page: 2, map: 1, quads: [[1, 2, 3, 4]] })
	expect(byId.get('h2')).toMatchObject({ page: 3, map: 1 })
	expect(byId.get('s1')).toMatchObject({ page: 3, map: 1 })
	// The change is recorded, so a device still holding the old PDF waits instead of re-placing against it.
	expect(next.header).toMatchObject({ sha256: 'new', pageMap: 1 })
	expect(pdfVersionState(next.header, 'old')).toBe('behind')
	expect(pdfVersionState(next.header, 'new')).toBe('current')
	expect(problemsOf(next)).toEqual({ couldntPlace: [], checkThis: [] })
})

test("a quote that's gone is Couldn't place, a changed one is Check this; nothing moves silently", () => {
	const newPages = [oldPages[0].replace('The importance of being earnest', 'The importance of being honest'), `${filler(3)} Nothing about stars here. ${filler(4)}`]
	const next = placeAgain(companion, preparePages(newPages), { id: 'r1', sha256: 'new', size: 120, count: 2 })
	const { couldntPlace, checkThis } = problemsOf(next)
	expect(checkThis.map((a) => a.id)).toEqual(['h1'])
	expect(couldntPlace.map((a) => [a.id, a.unplaced])).toEqual([['h2', 'not-found']])
	// Kept with the page it was last placed on, for the Notes tab.
	expect(couldntPlace[0].page).toBe(2)
})

describe('placeOneAgain', () => {
	/** h2's passage was gone from the PDF it was last searched in; the PDF in hand has it again. */
	const lost = { ...companion.annotations[1], unplaced: 'not-found' as const }
	const withLost: Companion = { ...companion, annotations: [companion.annotations[0]], unplaced: [lost] }

	test("a Couldn't place quote found exactly is placed and leaves the list", () => {
		const { companion: next, outcome } = placeOneAgain(withLost, 'h2', preparePages(oldPages), () => ({ quads: [[1, 2, 3, 4]] }))
		expect(outcome).toBe('placed')
		expect(next.unplaced).toEqual([])
		const placed = next.annotations.find((a) => a.id === 'h2')!
		expect(placed).toMatchObject({ page: 2, map: 0, quads: [[1, 2, 3, 4]] })
		expect(placed.unplaced).toBeUndefined()
		expect(placed.unverified).toBeUndefined()
		expect(problemsOf(next)).toEqual({ couldntPlace: [], checkThis: [] })
	})

	test('found only approximately: placed, and listed under Check this', () => {
		const changed = [oldPages[0], oldPages[1].replace('Gravity bends light', 'Gravity bent light')]
		const { companion: next, outcome } = placeOneAgain(withLost, 'h2', preparePages(changed))
		expect(outcome).toBe('check')
		expect(problemsOf(next).checkThis.map((a) => a.id)).toEqual(['h2'])
		// No rectangles found: its old ones are kept.
		expect(next.annotations.find((a) => a.id === 'h2')).toMatchObject({ quads: [[72, 640, 410, 652]] })
	})

	test('still not found: the companion is left exactly as it was', () => {
		const gone = [oldPages[0], filler(9)]
		const result = placeOneAgain(withLost, 'h2', preparePages(gone))
		expect(result).toEqual({ companion: withLost, outcome: 'not-found' })
		expect(result.companion).toBe(withLost)
	})

	test('nothing to search for: a drawing, or an id no annotation has', () => {
		expect(placeOneAgain(companion, 's1', preparePages(oldPages))).toEqual({ companion, outcome: 'no-quote' })
		expect(placeOneAgain(companion, 'nope', preparePages(oldPages)).outcome).toBe('no-quote')
	})

	test('placed in the numbering the PDF has now, though it was lost in an older one', () => {
		// A page tool ran since: one page added at the front (map 0 → 1).
		const renumbered = recordRemap(withLost, { id: 'r1', pages: [2, 3], sha256: 'new', count: 3 })
		const { companion: next } = placeOneAgain(renumbered, 'h2', preparePages(['A new title page.', ...oldPages]))
		expect(next.annotations.find((a) => a.id === 'h2')).toMatchObject({ page: 3, map: 1 })
	})
})

describe('confirmPlaced', () => {
	test("It's right: the Check this flag goes, nothing else changes", () => {
		const flagged = { ...companion, annotations: [{ ...companion.annotations[0], unverified: true }, ...companion.annotations.slice(1)] }
		const next = confirmPlaced(flagged, 'h1')
		expect(problemsOf(next).checkThis).toEqual([])
		expect('unverified' in next.annotations[0]).toBe(false)
		expect(next.annotations).toEqual(companion.annotations)
	})

	test('an annotation not flagged leaves the companion as it was', () => {
		expect(confirmPlaced(companion, 'h1')).toBe(companion)
		expect(confirmPlaced(companion, 'nope')).toBe(companion)
	})
})

describe('oldPageOf', () => {
	const at = (page: number, map = 0) => ({ ...companion.annotations[2], page, map }) as Annotation
	/** Six pages, page 4 deleted (map 0 → 1), then pages 4 and 5 (old 5 and 6) deleted too (map 1 → 2). */
	const header = recordRemap(recordRemap({ ...companion, header: { ...companion.header, pages: 6 } }, { id: 'a', pages: [1, 2, 3, null, 4, 5], sha256: 'b', count: 5 }), { id: 'c', pages: [1, 2, 3, null, null], sha256: 'c', count: 3 }).header

	test('a page that is still there, followed to its number now', () => {
		expect(oldPageOf(at(2), header, 3)).toBe(2)
		expect(oldPageOf(at(3, 1), header, 3)).toBe(3)
	})

	test('a deleted page: the nearest old page that survived, the later one first', () => {
		const once = recordRemap({ ...companion, header: { ...companion.header, pages: 6 } }, { id: 'a', pages: [1, 2, 3, null, 4, 5], sha256: 'b', count: 5 }).header
		// Old page 4 is gone; old 5 is page 4 now and stands where it was.
		expect(oldPageOf(at(4), once, 5)).toBe(4)
		// Pages 4 to 6 are all gone: the nearest that survived is old page 3.
		expect(oldPageOf(at(5), header, 3)).toBe(3)
	})

	test("a numbering that can't be followed: the page it had, kept within the PDF", () => {
		expect(oldPageOf(at(2, 7), header, 3)).toBe(2)
		expect(oldPageOf(at(9, 7), header, 3)).toBe(3)
		expect(oldPageOf(at(9, 7), header, 0)).toBe(1)
	})
})
