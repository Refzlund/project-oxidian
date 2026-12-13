import { describe, expect, test } from 'bun:test'
import { pdfPathForCompanion } from './companion'
import { joinBelow, joinCompanion, keepsSplit, layoutCompanion, mainPart, partOfPage, partOfPath, partPath, sameNote, splitAbove } from './companion-parts'
import type { Annotation, Companion } from './types'

const stroke = (id: string, page: number): Annotation => ({ id, type: 'stroke', page, map: 0, x: 1, y: 2, w: 3, h: 4, points: [[0, 0, 0.5]] }) as Annotation
const companion = (annotations: Annotation[], extra: Partial<Companion> = {}): Companion => ({ header: { version: 1, pageMap: 2, remaps: [], sha256: 'abc' }, annotations, unplaced: [], broken: [], ...extra })

describe('a companion in parts', () => {
	test('pages 1–50 stay in the main note; each next 50 pages are a part', () => {
		expect([1, 50, 51, 100, 101, 299, 300].map(partOfPage)).toEqual([mainPart, mainPart, '51-100', '51-100', '101-150', '251-300', '251-300'])
		expect(partPath('Papers/Paper.pdf', mainPart)).toBe('Papers/Paper.pdf.annotations.md')
		expect(partPath('Papers/Paper.pdf', '51-100')).toBe('Papers/Paper.pdf.annotations 51-100.md')
	})

	test('a part’s path is known as its PDF’s, and no other file is', () => {
		const pdf = 'Papers/Paper.pdf'
		expect(partOfPath(pdf, 'Papers/Paper.pdf.annotations.md')).toBe(mainPart)
		expect(partOfPath(pdf, 'Papers/Paper.pdf.annotations 51-100.md')).toBe('51-100')
		expect(partOfPath(pdf, 'Papers/Paper.pdf.annotations 51-100 (conflict).md')).toBeNull()
		expect(partOfPath(pdf, 'Papers/Paper.pdf.annotations notes.md')).toBeNull()
		expect(partOfPath(pdf, 'Other/Paper.pdf.annotations 51-100.md')).toBeNull()
		// Moving and hiding go by the same names.
		expect(pdfPathForCompanion(partPath(pdf, '51-100'))).toBe(pdf)
	})

	test('are laid out by page and joined back to the same companion', () => {
		const whole = companion([stroke('a', 3), stroke('b', 70), stroke('c', 12), stroke('d', 160), stroke('e', 99)], { unplaced: [{ ...stroke('u', 80), unplaced: 'page-deleted' } as Annotation], broken: ['not json'] })
		const notes = layoutCompanion(whole, true)
		expect([...notes.keys()]).toEqual([mainPart, '51-100', '151-200'])
		expect(notes.get(mainPart)).toMatchObject({ header: whole.header, unplaced: whole.unplaced, broken: ['not json'] })
		expect(notes.get(mainPart)!.annotations.map((a) => a.id)).toEqual(['a', 'c'])
		expect(notes.get('51-100')).toMatchObject({ header: { part: '51-100', pageMap: 2, remaps: [] }, unplaced: [], broken: [] })
		expect(notes.get('51-100')!.annotations.map((a) => a.id)).toEqual(['b', 'e'])

		const joined = joinCompanion(notes)
		expect(joined.header).toBe(whole.header)
		expect(joined.annotations.map((a) => a.id)).toEqual(['a', 'c', 'b', 'e', 'd'])
		expect(joined.unplaced).toEqual(whole.unplaced!)
		// Each annotation's order within its page is kept: what's drawn later is still over what's drawn earlier.
		expect(layoutCompanion(whole, false)).toEqual(new Map([[mainPart, whole]]))
	})

	test('an annotation found in two notes (a part not emptied yet) is taken once, from the main note', () => {
		const moved = { ...stroke('b', 70), x: 9 } as Annotation
		const joined = joinCompanion(new Map([['51-100', companion([stroke('b', 70)])], [mainPart, companion([moved])]]))
		expect(joined.annotations).toEqual([moved])
	})

	test('split past one sync segment, and join only well below it', () => {
		expect(keepsSplit(splitAbove, false)).toBe(false)
		expect(keepsSplit(splitAbove + 1, false)).toBe(true)
		expect(keepsSplit(joinBelow, true)).toBe(true)
		expect(keepsSplit(joinBelow - 1, true)).toBe(false)
	})

	test('a note is unchanged while it holds the same annotation objects', () => {
		const a = stroke('a', 1)
		const before = companion([a])
		expect(sameNote(before, { ...before, annotations: [a] })).toBe(true)
		expect(sameNote(before, { ...before, annotations: [{ ...a }] })).toBe(false)
		expect(sameNote(before, { ...before, broken: ['x'] })).toBe(false)
		expect(sameNote(before, { ...before, header: { ...before.header, pageMap: 3 } })).toBe(false)
		expect(sameNote(before, { ...before, header: { ...before.header } })).toBe(true)
	})
})
