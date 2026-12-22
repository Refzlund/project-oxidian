import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { History } from '../../drawings/edit'
import { displayMatrix, rectToDisplay } from '../core/coords'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion, PageGeometry, UserRect } from '../core/types'
import { movedArea } from './area-marks'
import { changeMarks } from './mark-history'
import { boxToUser, draggedBox, moveWithin, RectHandles } from './rect-handles'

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

	test('a move along a line stops where it meets the page’s edge, on the line', () => {
		expect(moveWithin(box, 100, 100, page)).toEqual({ dx: 100, dy: 100 })
		expect(moveWithin(box, -200, -200, page)).toEqual({ dx: -100, dy: -100 })
		expect(moveWithin(box, 0, 5000, page)).toEqual({ dx: 0, dy: 552 })
		expect(moveWithin({ ...box, x: 562 }, 50, 0, page)).toEqual({ dx: 0, dy: 0 })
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

describe('an area’s inside moved, as the view drives it', () => {
	/*
		→ GOTCHA: runes aren't compiled in a plain test (`watch.svelte.ts` reads `$effect` as a global), so `watch`
		  gets a stand-in that runs once, as an effect does when made.
	*/
	beforeAll(() => {
		Object.assign(globalThis, { $effect: Object.assign((fn: () => void) => fn(), { root: (fn: () => void) => (fn(), () => {}) }) })
	})
	afterAll(() => {
		delete (globalThis as { $effect?: unknown }).$effect
	})

	/** A view showing one letter page at the world's origin (zoom 1: a client point is a world point), an area on it. */
	function view() {
		const el = doc.createElement('div')
		el.createDiv({ cls: 'oxidian-drawing-background' })
		const canvas = el.createDiv({ cls: 'oxidian-drawing-canvas' })
		doc.body.appendChild(el)
		const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
		const target = { id: 'c1', page: 1, rect: [100, 500, 200, 600] as UserRect }
		const moved: UserRect[] = []
		const handles = new RectHandles({
			el,
			target: () => target,
			camera: () => ({ x: 0, y: 0, zoom: 1 }) as never,
			pagesPlaced: () => 0,
			page: () => ({ slot: { x: 0, y: 0, w: 612, h: 792 }, matrix: displayMatrix(letter) }),
			worldAt: (clientX, clientY) => ({ x: clientX, y: clientY }),
			pan: () => {},
			preview: () => {},
			moved: (_, rect) => void moved.push(rect)
		})
		const stop = handles.listen()
		/** Clicks that reached the editor's canvas. */
		const clicks: number[] = []
		canvas.addEventListener('click', () => void clicks.push(1))
		return { el, canvas, handles, moved, clicks, close: () => (stop(), el.remove()) }
	}

	const win = () => doc.defaultView!
	const pointer = (type: string, clientX: number, clientY: number) => new (win().PointerEvent)(type, { pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, cancelable: true, clientX, clientY })

	test('the area moves with the press, and the click that ends the move never reaches the canvas; the next one does', () => {
		const { canvas, handles, moved, clicks, close } = view()
		// In the area: user (150, 550) is world (150, 242) on a letter page.
		expect(handles.pressInside(pointer('pointerdown', 150, 242))).toBe(true)
		win().dispatchEvent(pointer('pointermove', 170, 262))
		win().dispatchEvent(pointer('pointerup', 170, 262))
		expect(moved).toEqual([[120, 480, 220, 580]])
		canvas.dispatchEvent(new (win().MouseEvent)('click', { bubbles: true, cancelable: true }))
		expect(clicks).toHaveLength(0)
		canvas.dispatchEvent(new (win().MouseEvent)('click', { bubbles: true, cancelable: true }))
		expect(clicks).toHaveLength(1)
		close()
	})

	test('with Shift the area keeps to a line, shown dashed, and answers Shift let go or pressed with the pointer still', () => {
		const { el, canvas, handles, moved, close } = view()
		const shifted = (type: string, clientX: number, clientY: number, shiftKey: boolean) => new (win().PointerEvent)(type, { pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, cancelable: true, clientX, clientY, shiftKey })
		const shift = (type: string, shiftKey: boolean) => win().dispatchEvent(new (win().KeyboardEvent)(type, { key: 'Shift', shiftKey }))
		const dashed = () => !el.querySelector('.oxidian-pdf-axis')!.classList.contains('is-hidden')
		const drag = (last: () => void) => {
			handles.pressInside(shifted('pointerdown', 150, 242, true))
			win().dispatchEvent(shifted('pointermove', 210, 249, true))
			last()
			win().dispatchEvent(shifted('pointerup', 210, 249, true))
			canvas.dispatchEvent(new (win().MouseEvent)('click', { bubbles: true, cancelable: true }))
		}
		drag(() => expect(dashed()).toBe(true))
		expect(dashed()).toBe(false)
		drag(() => shift('keyup', false))
		drag(() => (shift('keyup', false), shift('keydown', true)))
		expect(moved).toEqual([
			[160, 500, 260, 600],
			[160, 493, 260, 593],
			[160, 500, 260, 600]
		])
		close()
	})

	test('a press inside that doesn’t move is a click: it moves nothing, and its click reaches the canvas', () => {
		const { canvas, handles, moved, clicks, close } = view()
		handles.pressInside(pointer('pointerdown', 150, 242))
		win().dispatchEvent(pointer('pointerup', 151, 243))
		canvas.dispatchEvent(new (win().MouseEvent)('click', { bubbles: true, cancelable: true }))
		expect([moved, clicks]).toEqual([[], [1]])
		close()
	})
})
