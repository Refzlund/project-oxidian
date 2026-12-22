import { describe, expect, test } from 'bun:test'
import { elementToCanvas, elementToUser, applyMatrix, displayMatrix } from './coords'
import { blanksIn, coversOriginal, gapsIn, isWhite, liesOn, mappedRect, outside, pieceMatrix, placedPieces, redactedInSource, sameSource, seeThrough, shared, sourceOf, takenFrom, throughPiece, type PieceAnnotation } from './pieces'
import type { Annotation, UserRect } from './types'

/** A piece of a page's part, moved straight down by 100 points unless told otherwise. */
const piece = (id: string, rect: UserRect, extra: Partial<PieceAnnotation> = {}): PieceAnnotation => ({
	id,
	type: 'piece',
	page: 1,
	map: 0,
	x: rect[0],
	y: rect[1] - 100,
	w: rect[2] - rect[0],
	h: rect[3] - rect[1],
	from: { page: 1, map: 0, rect },
	paper: '#ffffff',
	...extra
})
const cover = (id: string, rect: UserRect, page = 1): Annotation => ({ id, type: 'cover', page, map: 0, rect, paper: '#eeeeee' }) as Annotation
const mark = (id: string, rects: UserRect[], page = 1): Annotation => ({ id, type: 'redaction', page, map: 0, rects }) as unknown as Annotation

const close = (rect: UserRect) => rect.map((n) => Math.round(n * 1000) / 1000)

describe('where a piece puts its source', () => {
	test('moved: the same place, shifted', () => {
		const m = pieceMatrix(piece('a', [100, 600, 300, 640]))
		expect(applyMatrix(m, { x: 100, y: 600 })).toEqual({ x: 100, y: 500 })
		expect(applyMatrix(m, { x: 300, y: 640 })).toEqual({ x: 300, y: 540 })
	})

	test('resized, and turned about its middle clockwise', () => {
		const half = pieceMatrix(piece('a', [100, 600, 300, 640], { x: 0, y: 0, w: 100, h: 20 }))
		expect(applyMatrix(half, { x: 300, y: 640 })).toEqual({ x: 100, y: 20 })
		// A quarter turn clockwise: the source's left end is up, its top on the right.
		const turned = pieceMatrix(piece('a', [100, 600, 300, 640], { angle: 90 }))
		const middle = { x: 200, y: 520 }
		const left = applyMatrix(turned, { x: 100, y: 620 })
		const top = applyMatrix(turned, { x: 200, y: 640 })
		expect([left.x, left.y].map(Math.round)).toEqual([middle.x, middle.y + 100])
		expect([top.x, top.y].map(Math.round)).toEqual([middle.x + 20, middle.y])
	})

	test('on a turned page it lies as its page does: dragging it nowhere leaves its content where it was', () => {
		const rect: UserRect = [100, 600, 300, 640]
		for (const rotate of [0, 90, 180, 270]) {
			const matrix = displayMatrix({ mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate } as never)
			const stored = piece('a', rect, { y: 600 })
			// Through the editor and back, as the note keeps it.
			const canvas = elementToCanvas(stored, { x: 0, y: 0 }, matrix)
			const back = { ...stored, ...elementToUser(canvas, { x: 0, y: 0 }, matrix) } as PieceAnnotation
			const at = applyMatrix(pieceMatrix(back), { x: 110, y: 610 })
			expect([Math.round(at.x), Math.round(at.y)]).toEqual([110, 610])
		}
	})
})

describe('what a piece covers, and what is blank in it', () => {
	test('its original, unless that is set to show', () => {
		const hidden = piece('a', [0, 0, 10, 10])
		const both = piece('b', [20, 0, 30, 10], { original: true })
		expect([coversOriginal(hidden), coversOriginal(both)]).toEqual([true, false])
		expect(takenFrom([hidden, both], 1)).toEqual([[0, 0, 10, 10]])
		expect(takenFrom([hidden], 2)).toEqual([])
	})

	test('a cleared area in the source stays cleared in the piece, in its own paper; highlights and other pages leave it be', () => {
		const a = piece('a', [100, 100, 200, 200])
		const annotations = [a, cover('in', [150, 150, 250, 250]), cover('elsewhere', [300, 300, 400, 400]), cover('page2', [100, 100, 200, 200], 2), { ...cover('lost', [100, 100, 200, 200]), unplaced: 'page-deleted' } as Annotation]
		expect(blanksIn(a, annotations)).toEqual([{ rect: [150, 150, 200, 200], color: '#eeeeee' }])
	})

	test('overlapping sources: the later piece is blank where the earlier one took its part, for as long as that one has it', () => {
		const first = piece('a', [100, 100, 200, 200])
		const rect: UserRect = [150, 100, 300, 200]
		const gaps = gapsIn(rect, 1, [first])
		expect(gaps).toEqual([[150, 100, 200, 200]])
		const second = piece('b', rect, { gaps })
		expect(blanksIn(second, [first, second])).toEqual([{ rect: [150, 100, 200, 200], color: '#ffffff' }])
		// The first keeps all of its own.
		expect(blanksIn(first, [first, second])).toEqual([])
		// Put back, or its original shown: the part is there to move again.
		expect(blanksIn(second, [second])).toEqual([])
		expect(blanksIn(second, [{ ...first, original: true }, second])).toEqual([])
	})

	test('rectangles that only touch share nothing', () => {
		expect(shared([0, 0, 10, 10], [10, 0, 20, 10])).toBeNull()
		expect(shared([0, 0, 10, 10], [5, 5, 20, 20])).toEqual([5, 5, 10, 10])
	})
})

describe('what is marked for redaction in a piece', () => {
	const moved = piece('a', [100, 600, 300, 640])

	test('a mark over the source counts for the piece', () => {
		expect(redactedInSource(moved, [moved, mark('m', [[50, 610, 150, 620]])]).map(({ rect }) => rect)).toEqual([[100, 610, 150, 620]])
	})

	test('a mark over the piece where it is now counts for its source, turned and resized pieces too', () => {
		// (The piece is at y 500 to 540.)
		expect(redactedInSource(moved, [moved, mark('m', [[120, 510, 180, 520]])]).map(({ rect }) => close(rect))).toEqual([[120, 610, 180, 620]])
		const turned = piece('a', [100, 600, 300, 640], { angle: 90, y: 200 })
		// (Turned a quarter clockwise about (200, 220): its upper half holds the source's left half.)
		expect(redactedInSource(turned, [turned, mark('m', [[180, 220, 220, 320]])]).map(({ rect }) => close(rect))).toEqual([[100, 600, 200, 640]])
	})

	test('on another page: marks there count, marks on the first page at the same place do not', () => {
		const far = piece('a', [100, 600, 300, 640], { page: 2 })
		expect(redactedInSource(far, [far, mark('m', [[120, 510, 180, 520]], 2)]).map(({ rect }) => close(rect))).toEqual([[120, 610, 180, 620]])
		expect(redactedInSource(far, [far, mark('m', [[120, 510, 180, 520]], 1)])).toEqual([])
	})

	test('marks that touch neither count for nothing, and unplaced ones neither', () => {
		expect(redactedInSource(moved, [moved, mark('m', [[400, 0, 500, 700]]), { ...mark('lost', [[100, 600, 300, 640]]), unplaced: 'page-deleted' } as Annotation])).toEqual([])
	})

	test('all of it reaches whoever draws the piece', () => {
		expect(sourceOf(moved, [moved, mark('m', [[50, 610, 150, 620]])])).toEqual({ page: 1, rect: [100, 600, 300, 640], paper: '#ffffff', blanks: [], redacted: [[100, 610, 150, 620]] })
	})
})

test('an area of its page over a piece shows a part of its source; one past a turned piece’s corner misses it', () => {
	const turned = piece('a', [100, 600, 300, 640], { angle: 45, y: 200 })
	// (Turned about (200, 220), its ends are 100 along the diagonal from there; the box around it has empty corners.)
	expect(throughPiece(turned, [265, 285, 275, 295])).toBeNull()
	const [left, bottom, right, top] = throughPiece(turned, [195, 215, 205, 225])!
	expect([left, bottom, right, top].map(Math.round)).toEqual([193, 613, 207, 627])
	expect([liesOn(turned, [195, 215, 205, 225]), liesOn(turned, [150, 215, 205, 225])]).toEqual([true, false])
})

test('only light paper is made see-through; white needs nothing done to it', () => {
	expect(['#ffffff', '#fdf6e3', '#fff59d'].map(seeThrough)).toEqual([true, true, true])
	expect(['#1f4e9c', '#808080', '#000000'].map(seeThrough)).toEqual([false, false, false])
	expect(['#ffffff', '#fefefe', '#FDF6E3', '#f0f0f0'].map(isWhite)).toEqual([true, true, false, false])
})

test('copies of a piece share their original; a piece taken from nearly there has its own', () => {
	const a = piece('a', [100, 600, 300, 640])
	const copy = piece('b', [100, 600, 300, 640], { x: 0, y: 0 })
	const other = piece('c', [100, 600, 300, 641])
	expect(sameSource(a, [a, copy, other]).map(({ id }) => id)).toEqual(['a', 'b'])
})

test('pieces that lost a page are not placed', () => {
	const a = piece('a', [0, 0, 10, 10])
	expect(placedPieces([a, { ...a, id: 'b', unplaced: 'page-deleted' } as Annotation, cover('c', [0, 0, 1, 1])]).map(({ id }) => id)).toEqual(['a'])
})

test('the box around a turned rectangle', () => {
	expect(close(mappedRect(pieceMatrix(piece('a', [0, 0, 100, 20], { x: 0, y: 0, angle: 90 })), [0, 0, 100, 20]))).toEqual([40, -40, 60, 60])
})

test('what of an area is outside others: all of it but them, in rectangles that aren’t over each other', () => {
	const area: UserRect = [0, 0, 100, 50]
	expect(outside(area, [])).toEqual([area])
	expect(outside(area, [[-10, -10, 200, 60]])).toEqual([])
	expect(outside(area, [[100, 0, 200, 50]])).toEqual([area])
	// Across its middle, and in it.
	expect(outside(area, [[-10, 20, 110, 30]])).toEqual([[0, 30, 100, 50], [0, 0, 100, 20]])
	const around = outside(area, [[40, 20, 60, 30], [50, 25, 80, 45]])
	const size = (rects: readonly UserRect[]) => rects.reduce((sum, [l, b, r, t]) => sum + (r - l) * (t - b), 0)
	expect(size(around)).toBe(5000 - 200 - 600 + 50)
	expect(around.some((a, i) => around.some((b, j) => i !== j && shared(a, b)))).toBe(false)
})
