import { describe, expect, test } from 'bun:test'
import { History } from '../../drawings/edit'
import { displayMatrix, rectToDisplay } from '../core/coords'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion, PageGeometry, UserRect } from '../core/types'
import { movedArea } from './area-marks'
import { changeMarks } from './mark-history'
import { boxToUser, draggedBox } from './rect-handles'

/** A letter page at the world's origin (612 × 792 points). */
const page = { x: 0, y: 0, w: 612, h: 792 }
const box = { x: 100, y: 200, w: 50, h: 40 }

describe('dragging an area’s knob or inside', () => {
	test('a corner moves its two sides; a side only its own', () => {
		expect(draggedBox(box, 'se', 10, 20, page, 1)).toEqual({ x: 100, y: 200, w: 60, h: 60 })
		expect(draggedBox(box, 'nw', 10, 20, page, 1)).toEqual({ x: 110, y: 220, w: 40, h: 20 })
		expect(draggedBox(box, 'ne', 10, 20, page, 1)).toEqual({ x: 100, y: 220, w: 60, h: 20 })
		expect(draggedBox(box, 'e', 10, 20, page, 1)).toEqual({ x: 100, y: 200, w: 60, h: 40 })
		expect(draggedBox(box, 'n', 10, -20, page, 1)).toEqual({ x: 100, y: 180, w: 50, h: 60 })
		expect(draggedBox(box, 'w', -30, 99, page, 1)).toEqual({ x: 70, y: 200, w: 80, h: 40 })
	})

	test('the inside moves the whole, its size kept, and stops at the page’s edges', () => {
		expect(draggedBox(box, 'move', 10, -20, page, 1)).toEqual({ x: 110, y: 180, w: 50, h: 40 })
		expect(draggedBox(box, 'move', -500, 5000, page, 1)).toEqual({ x: 0, y: 752, w: 50, h: 40 })
	})

	test('a side stops at the page’s edge, and short of the opposite side by the least size', () => {
		expect(draggedBox(box, 'se', 1000, 1000, page, 1)).toEqual({ x: 100, y: 200, w: 512, h: 592 })
		expect(draggedBox(box, 'nw', -1000, -1000, page, 1)).toEqual({ x: 0, y: 0, w: 150, h: 240 })
		// Past the opposite side: it stops `least` from it, never turning inside out.
		expect(draggedBox(box, 'e', -200, 0, page, 3)).toEqual({ x: 100, y: 200, w: 3, h: 40 })
		expect(draggedBox(box, 'n', 0, 300, page, 3)).toEqual({ x: 100, y: 237, w: 50, h: 3 })
	})
})

describe('the box back in the page’s user space', () => {
	test('a page as printed: y up, rounded to a hundredth of a point', () => {
		const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
		const slot = { x: 0, y: 808, w: 612, h: 792 }
		expect(boxToUser({ x: 72.123, y: 808 + 92, w: 228, h: 60 }, slot, displayMatrix(letter))).toEqual([72.12, 640, 300.12, 700])
	})

	test('a page turned a quarter: the same rectangle the page shows, in its own unturned space', () => {
		const turned: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 90 }
		const matrix = displayMatrix(turned)
		const rect: UserRect = [20, 10, 70, 110]
		const shown = rectToDisplay(matrix, rect)
		const slot = { x: 40, y: 0, w: 792, h: 612 }
		expect(boxToUser({ ...shown, x: shown.x + slot.x, y: shown.y + slot.y }, slot, matrix)).toEqual(rect)
	})
})

describe('an area moved in the note', () => {
	test('a cleared area takes its new rectangle and the paper sampled there; a redaction mark its one rectangle', () => {
		const cover = { id: 'c1', type: 'cover', page: 1, map: 0, rect: [10, 10, 50, 50], paper: '#ffffff' } as Annotation
		expect(movedArea(cover, [20, 20, 60, 60], '#f4ecd8')).toEqual({ ...cover, rect: [20, 20, 60, 60], paper: '#f4ecd8' })
		// (No paper sampled: it keeps its own.)
		expect(movedArea(cover, [20, 20, 60, 60], null)).toEqual({ ...cover, rect: [20, 20, 60, 60] })
		const mark = { id: 'r1', type: 'redaction', page: 1, map: 0, rects: [[10, 10, 50, 50]], color: '#000000' } as Annotation
		expect(movedArea(mark, [0, 0, 5, 5], '#f4ecd8')).toEqual({ ...mark, rects: [[0, 0, 5, 5]] })
	})

	test('one undo step puts it back where it was, in its old paper; the fixture is never changed in place', () => {
		const cover = Object.freeze({ id: 'c1', type: 'cover', page: 1, map: 0, rect: Object.freeze([10, 10, 50, 50]), paper: '#ffffff' }) as unknown as Annotation
		const before = structuredClone(cover)
		const store = {
			companion: { ...emptyCompanion(), annotations: [cover] } as Companion,
			change(edit: (c: Companion) => Companion) {
				this.companion = edit(this.companion)
				return true
			}
		}
		const history = new History<string>()
		changeMarks(() => store, { recordStep: (step) => history.pushStep(step) }, (c) => ({ ...c, annotations: c.annotations.map((a) => movedArea(a, [20, 20, 60, 60], '#eeeeee')) }))
		expect(store.companion.annotations).toEqual([{ ...before, rect: [20, 20, 60, 60], paper: '#eeeeee' }])
		// (A step was taken back: the undo stops at it.)
		expect(history.undo('now')).toBe('now')
		expect(store.companion.annotations).toEqual([before])
		expect(history.undo('now')).toBeNull()
	})
})
