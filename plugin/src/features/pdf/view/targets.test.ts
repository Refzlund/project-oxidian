import { expect, test } from 'bun:test'
import { displayMatrix } from '../core/coords'
import { parseTarget } from '../core/link'
import type { Annotation, PageGeometry } from '../core/types'
import { boxAround, targetPlace } from './targets'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const geometries = [letter, letter, { ...letter, rotate: 90 as const }]
const matrixOf = (page: number) => (geometries[page - 1] ? displayMatrix(geometries[page - 1]) : null)

const annotations: Annotation[] = [
	{ id: 'h1', type: 'highlight', page: 2, map: 0, color: 'yellow', quads: [[72, 640, 410, 652], [72, 626, 300, 638]], quote: { exact: 'x', prefix: '', suffix: '' } } as Annotation,
	{ id: 's1', type: 'stroke', page: 3, map: 0, x: 100, y: 800, w: 20, h: 10, points: [[0, 0, 0.5]] } as Annotation,
	{ id: 'gone', type: 'bookmark', page: 1, map: 0, y: 100, name: 'Lost', unplaced: 'page-deleted' } as Annotation
]

test('#page= goes to the page; a page past the end goes to the last one', () => {
	expect(targetPlace(parseTarget('#page=2'), annotations, geometries, matrixOf)).toEqual({ page: 2, boxes: [] })
	expect(targetPlace(parseTarget('#page=99'), annotations, geometries, matrixOf)?.page).toBe(3)
	expect(targetPlace(parseTarget('#height=300'), annotations, geometries, matrixOf)).toBeNull()
})

test('rect= is a user-space rectangle (PDF++’s order), shown y down', () => {
	expect(targetPlace(parseTarget('#page=1&rect=72,640,410,652'), annotations, geometries, matrixOf)).toEqual({ page: 1, boxes: [{ x: 72, y: 140, w: 338, h: 12 }] })
})

test('id= finds a stored annotation wherever it is now, page included; an unplaced one falls back to the page', () => {
	const highlight = targetPlace(parseTarget('#page=1&id=h1'), annotations, geometries, matrixOf)!
	expect(highlight.page).toBe(2)
	expect(boxAround(highlight.boxes)).toEqual({ x: 72, y: 140, w: 338, h: 26 })
	// Writing above the top edge of a page turned a quarter is right of it on screen.
	const note = targetPlace(parseTarget('#id=s1'), annotations, geometries, matrixOf)!
	expect(note.page).toBe(3)
	expect(note.boxes[0].x).toBeGreaterThan(792)
	expect(targetPlace(parseTarget('#page=1&id=gone'), annotations, geometries, matrixOf)).toEqual({ page: 1, boxes: [] })
})

test('selection= uses the rectangles the view read from the page’s text', () => {
	const place = targetPlace(parseTarget('#page=2&selection=0,4,1,3'), annotations, geometries, matrixOf, [[100, 700, 200, 712]])
	expect(place).toEqual({ page: 2, boxes: [{ x: 100, y: 80, w: 100, h: 12 }] })
})
