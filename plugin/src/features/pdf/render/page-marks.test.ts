import { expect, test } from 'bun:test'
import { applyMatrix, displayMatrix } from '../core/coords'
import type { Annotation, PageGeometry } from '../core/types'
import { hasCovers, pageMarkShapes } from './page-marks'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

const highlight = (page: number, quads: [number, number, number, number][], extra: Partial<Annotation> = {}): Annotation =>
	({ id: `h${page}`, type: 'highlight', page, map: 0, color: 'yellow', quads, quote: { exact: 'x', prefix: '', suffix: '' }, ...extra }) as Annotation

test("a highlight's lines are boxes in display space: y flipped about the page's top", () => {
	const [mark] = pageMarkShapes([highlight(3, [[72, 640, 410, 652]])], 3, displayMatrix(letter))
	expect(mark).toEqual({ kind: 'highlight', id: 'h3', box: { x: 72, y: 140, w: 338, h: 12 }, style: 'highlight', color: 'yellow', unverified: false })
})

test('on a page turned a quarter, a line of text stands upright on screen, and its box follows the matrix', () => {
	const turned: PageGeometry = { ...letter, rotate: 90 }
	const matrix = displayMatrix(turned)
	const [mark] = pageMarkShapes([highlight(1, [[72, 640, 410, 652]])], 1, matrix)
	// The box holds exactly the four corners the matrix takes the quad's corners to.
	const corners = [
		[72, 640],
		[410, 652]
	].map(([x, y]) => applyMatrix(matrix, { x, y }))
	expect(mark.box.x).toBeCloseTo(Math.min(...corners.map((c) => c.x)))
	expect(mark.box.y).toBeCloseTo(Math.min(...corners.map((c) => c.y)))
	expect(mark.box.w).toBeCloseTo(12)
	expect(mark.box.h).toBeCloseTo(338)
})

test('only this page, only placed ones, covers under highlights; other kinds are not drawn', () => {
	const annotations: Annotation[] = [
		highlight(1, [[0, 0, 10, 10]]),
		{ id: 'c1', type: 'cover', page: 1, map: 0, rect: [100, 100, 200, 150], paper: '#fffef0' } as Annotation,
		highlight(2, [[0, 0, 10, 10]]),
		{ ...highlight(1, [[0, 0, 10, 10]]), id: 'gone', unplaced: 'not-found' } as Annotation,
		{ id: 'b1', type: 'bookmark', page: 1, map: 0, y: 300, name: 'Method' } as Annotation,
		{ id: 'r1', type: 'redaction', page: 1, map: 0, rects: [[0, 0, 5, 5]] } as Annotation
	]
	const marks = pageMarkShapes(annotations, 1, displayMatrix(letter))
	expect(marks.map((m) => `${m.kind}:${m.id}`)).toEqual(['cover:c1', 'highlight:h1'])
	expect(marks[0]).toMatchObject({ box: { x: 100, y: 642, w: 100, h: 50 }, paper: '#fffef0' })
	expect(hasCovers(annotations)).toBe(true)
	expect(hasCovers([highlight(1, [[0, 0, 1, 1]])])).toBe(false)
})

test('every line of a multi-line highlight gets its own box, keeping its style', () => {
	const marks = pageMarkShapes([highlight(1, [[72, 640, 410, 652], [72, 626, 300, 638]], { style: 'underline', unverified: true })], 1, displayMatrix(letter))
	expect(marks).toHaveLength(2)
	expect(marks.every((m) => m.kind === 'highlight' && m.style === 'underline' && m.unverified)).toBe(true)
})
