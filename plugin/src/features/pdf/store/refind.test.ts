import { expect, test } from 'bun:test'
import { emptyCompanion } from '../core/companion'
import { preparePages } from '../core/normalize'
import { pdfVersionState } from '../core/remap'
import type { Annotation, Companion } from '../core/types'
import { placeAgain, problemsOf, searchedFor } from './refind'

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

test('a page inserted at the front: quotes are found one page on, and drawings follow the shift they agree on', () => {
	const newPages = ['A new title page.', ...oldPages]
	const next = placeAgain(companion, preparePages(newPages), { id: 'r1', sha256: 'new', size: 120, count: 3 }, () => [[1, 2, 3, 4]])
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
