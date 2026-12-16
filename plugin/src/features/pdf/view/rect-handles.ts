import type { DrawingCamera } from '../../drawings/session.svelte'
import { rectToDisplay, rectToUser, type DisplayBox, type DisplayPoint, type Matrix } from '../core/coords'
import type { UserRect } from '../core/types'
import { EdgeScroll } from './edge-scroll'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Handles on an area of a page
	──────────────────────────────
	A rectangle on one page that can be moved and resized: a cleared area or a redaction mark selected
	(`highlighter.ts`), and the *Embed region* tool's region before it's copied (`region/region-tool.ts`). Eight
	knobs on its corners and sides resize it; a press inside it, once it moves, moves it. As it moves the owner
	shows it at its new place (`RectHandlesHost.preview`); let go somewhere new, the owner changes it once
	(`RectHandlesHost.moved`). Mouse, pen and finger alike (pointer events, captured by what was pressed). Held
	near the editor's edge, the view moves that way (`edge-scroll.ts`).

	→ KEY: the rectangle stays on its page (as the tools that make one clip it there, `area-marks.ts`), and never
	  shrinks below a few screen pixels: a knob dragged past the opposite side stops there.
	→ KEY: the knobs are the view's chrome to the pages' clicks (`page-pointer.ts`); the inside is not, so a
	  click inside still selects what's there, and pressing and holding a cleared area still shows what it covers.
	  It moves only once the press has moved more than a click may.
	→ NOTE: a corner or side is named as the screen shows it (`nw` is top left on screen), whatever the page's
	  turn: the box is dragged in the world, then turned back into the page's user space.
*/

/** What's dragged: a corner or side (named as on screen), or the inside, which moves the whole. */
export type RectGrip = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move'

/** The eight knobs, clockwise from the top left. */
const knobs = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const satisfies readonly RectGrip[]

/** Which sides a grip moves: -1 its left (or top), 1 its right (or bottom), 0 neither, 2 both (moving it). */
function sidesOf(grip: RectGrip): { x: -1 | 0 | 1 | 2; y: -1 | 0 | 1 | 2 } {
	if (grip === 'move') return { x: 2, y: 2 }
	return { x: grip.includes('w') ? -1 : grip.includes('e') ? 1 : 0, y: grip.includes('n') ? -1 : grip.includes('s') ? 1 : 0 }
}

/**
 * @description A box with one grip dragged by (`dx`, `dy`): its corner or sides moved, or the whole moved, then
 *   kept inside `bounds` (a box moved stays its size; a side stops at the edge) and at least `least` across
 *   either way (a side dragged past the opposite one stops short of it).
 * @param box - the box when the drag began (world units)
 * @param bounds - where it must stay: its page
 * @param least - its smallest width and height (world units)
 * @example draggedBox({ x: 0, y: 0, w: 10, h: 10 }, 'se', 5, 5, page, 1) // { x: 0, y: 0, w: 15, h: 15 }
 */
export function draggedBox(box: DisplayBox, grip: RectGrip, dx: number, dy: number, bounds: DisplayBox, least: number): DisplayBox {
	const sides = sidesOf(grip)
	const along = (start: number, size: number, by: number, side: -1 | 0 | 1 | 2, from: number, room: number): [number, number] => {
		const end = start + size
		if (side === 2) {
			const moved = Math.min(Math.max(start + by, from), from + room - size)
			return [moved, size]
		}
		if (side === -1) {
			const moved = Math.min(Math.max(start + by, from), end - least)
			return [moved, end - moved]
		}
		if (side === 1) {
			const moved = Math.max(Math.min(end + by, from + room), start + least)
			return [start, moved - start]
		}
		return [start, size]
	}
	const [x, w] = along(box.x, box.w, dx, sides.x, bounds.x, bounds.w)
	const [y, h] = along(box.y, box.h, dy, sides.y, bounds.y, bounds.h)
	return { x, y, w, h }
}

/** Rounds to a hundredth of a point, so stored rectangles stay short (as `area-marks.ts` stores them). */
const hundredth = (n: number) => Math.round(n * 100) / 100

/**
 * A world box on a page as a rectangle in the page's user space.
 * @param slot - the page's place in the world
 * @param matrix - the page's matrix from user space to its display space
 */
export function boxToUser(box: DisplayBox, slot: DisplayBox, matrix: Matrix): UserRect {
	return rectToUser(matrix, { x: box.x - slot.x, y: box.y - slot.y, w: box.w, h: box.h }).map(hundredth) as UserRect
}

/** An area on a page, as the handles are given it. */
export interface PageRect {
	/** The annotation's id, when it is one: a drag follows that one only. */
	id?: string
	page: number
	rect: UserRect
}

/** What the handles need from their owner. */
export interface RectHandlesHost {
	/** The element around the editor: the handles' layer goes in it. */
	el: HTMLElement
	/** *Reactive*: the area to show handles on now; null for none. */
	target(): PageRect | null
	/** *Reactive*: the editor's camera. */
	camera(): DrawingCamera
	/** *Reactive*: changes whenever the pages may have moved (`PdfViewContext.pagesPlaced`). */
	pagesPlaced(): number
	/** A page's place in the world and its matrix from user space to its display space; null when it isn't placed. */
	page(page: number): { slot: DisplayBox; matrix: Matrix } | null
	/** The world point under client coordinates; null before the pages show. */
	worldAt(clientX: number, clientY: number): DisplayPoint | null
	/** Moves the view by screen pixels, the zoom kept (a handle held near the edge). */
	pan(dx: number, dy: number): void
	/** While dragged: the area as it would be let go now; null when the drag ends or is called off. */
	preview(target: PageRect, rect: UserRect | null): void
	/**
	 * Let go somewhere new: the owner changes the area (once). Called before `preview(null)`.
	 * @param e - the pointer let go (where a menu opens, `region-tool.ts`)
	 */
	moved(target: PageRect, rect: UserRect, e: PointerEvent): void
}

/** How far a press inside may move and still be a click (screen pixels), as `page-pointer.ts` tells them apart. */
const clickSlop = 4

/** The smallest an area is made, across or down (screen pixels), as the area tools' smallest drag. */
const leastSize = 6

/** A press on a knob or inside, until it's let go. */
interface Drag {
	grip: RectGrip
	pointer: number
	target: PageRect
	/** The area's box when pressed, and its page's place and matrix. */
	box: DisplayBox
	page: { slot: DisplayBox; matrix: Matrix }
	/** Where the press began (client pixels, and world). */
	from: DisplayPoint
	world: DisplayPoint
	/** Moved past a click's reach (always for a knob): the area follows. */
	moving: boolean
	/** The area now, while moving. */
	rect: UserRect | null
	el: HTMLElement
}

/** The handles of one area (see the file's notes). */
export class RectHandles {
	#layer: HTMLDivElement | null = null
	#body: HTMLDivElement | null = null
	#knobs = new Map<RectGrip, HTMLDivElement>()
	#drag: Drag | null = null
	#edge: EdgeScroll

	constructor(private host: RectHandlesHost) {
		this.#edge = new EdgeScroll(
			() => host.el.ownerDocument.defaultView,
			() => host.el.querySelector('.oxidian-drawing-background')?.getBoundingClientRect() ?? null,
			(dx, dy) => host.pan(dx, dy),
			(x, y) => this.#follow(x, y)
		)
	}

	/**
	 * Shows the handles on the area the owner names, following it, the camera and the pages.
	 * @returns what takes them away
	 */
	listen(): () => void {
		const layer = this.host.el.createDiv({ cls: ['oxidian-pdf-handles', 'is-rect'], attr: { 'aria-hidden': 'true' } })
		this.#layer = layer
		this.#body = this.#grip(layer.createDiv({ cls: 'oxidian-pdf-handle-body' }), 'move')
		for (const grip of knobs) this.#knobs.set(grip, this.#grip(layer.createDiv({ cls: ['oxidian-pdf-handle', 'is-rect', `is-${grip}`] }), grip))
		const stop = watch(
			() => ({ target: this.host.target(), camera: this.host.camera(), placed: this.host.pagesPlaced() }),
			() => this.#draw()
		)
		const view = this.host.el.ownerDocument.defaultView as (Window & { ResizeObserver?: typeof ResizeObserver }) | null
		const observer = view?.ResizeObserver ? new view.ResizeObserver(() => this.#draw()) : null
		observer?.observe(this.host.el)
		return () => {
			stop()
			observer?.disconnect()
			this.cancel()
			layer.remove()
			this.#layer = this.#body = null
			this.#knobs.clear()
		}
	}

	/**
	 * Calls a drag off, the area left as it was (Escape, the owner letting go of it).
	 * @returns whether one was moving it
	 */
	cancel(): boolean {
		const drag = this.#drag
		if (!drag) return false
		this.#drag = null
		this.#edge.stop()
		drag.el.releasePointerCapture?.(drag.pointer)
		this.#layer?.removeClass('is-dragging')
		if (drag.moving) this.host.preview(drag.target, null)
		this.#draw()
		return drag.moving
	}

	/** Makes an element drag the area by a grip. */
	#grip(el: HTMLDivElement, grip: RectGrip): HTMLDivElement {
		el.addEventListener('pointerdown', (e) => this.#pressed(grip, el, e))
		el.addEventListener('pointermove', (e) => this.#moved(e))
		el.addEventListener('pointerup', (e) => this.#released(e))
		el.addEventListener('pointercancel', (e) => {
			if (e.pointerId === this.#drag?.pointer) this.cancel()
		})
		return el
	}

	/** The area's box in the layer's pixels (over the canvas, whose top-left is the camera's origin), from a world box. */
	#screen(box: DisplayBox): DisplayBox {
		const { x, y, zoom } = this.host.camera()
		return { x: box.x * zoom + x, y: box.y * zoom + y, w: box.w * zoom, h: box.h * zoom }
	}

	/** The area's box in the world now: as dragged so far, else as the owner names it. */
	#worldBox(): { target: PageRect; box: DisplayBox } | null {
		const drag = this.#drag
		const target = drag?.target ?? this.host.target()
		const page = target && this.host.page(target.page)
		if (!target || !page) return null
		const shown = rectToDisplay(page.matrix, drag?.rect ?? target.rect)
		return { target, box: { ...shown, x: page.slot.x + shown.x, y: page.slot.y + shown.y } }
	}

	/** Places the knobs and the inside on the area, or hides them. */
	#draw(): void {
		const layer = this.#layer
		const canvas = this.host.el.querySelector<HTMLElement>('.oxidian-drawing-background')
		const drag = this.#drag
		// (The owner let go of the area while it was dragged: the drag goes with it.)
		const now = drag && this.host.target()
		if (drag && (now?.page !== drag.target.page || now.id !== drag.target.id)) return void this.cancel()
		const shown = this.#worldBox()
		if (!layer || !canvas || !shown) return void layer?.removeClass('is-shown')
		const around = this.host.el.getBoundingClientRect()
		const frame = canvas.getBoundingClientRect()
		Object.assign(layer.style, { left: `${frame.left - around.left}px`, top: `${frame.top - around.top}px`, width: `${frame.width}px`, height: `${frame.height}px` })
		layer.addClass('is-shown')
		const box = this.#screen(shown.box)
		if (this.#body) Object.assign(this.#body.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` })
		for (const [grip, knob] of this.#knobs) {
			const sides = sidesOf(grip)
			const x = box.x + (sides.x === -1 ? 0 : sides.x === 1 ? box.w : box.w / 2)
			const y = box.y + (sides.y === -1 ? 0 : sides.y === 1 ? box.h : box.h / 2)
			Object.assign(knob.style, { left: `${x}px`, top: `${y}px` })
			knob.toggleClass('is-dragging', drag?.grip === grip && drag.moving)
		}
	}

	#pressed(grip: RectGrip, el: HTMLDivElement, e: PointerEvent): void {
		if (e.pointerType === 'mouse' && e.button !== 0) return
		const shown = this.#worldBox()
		const page = shown && this.host.page(shown.target.page)
		const world = this.host.worldAt(e.clientX, e.clientY)
		if (!shown || !page || !world) return
		// (A knob's press is its own. The inside's goes on to the pages' clicks and holds: see the file's notes. Its
		// default isn't prevented: the mouse press that follows closes a menu open over the pages, as any press does.)
		if (grip !== 'move') e.stopPropagation()
		this.cancel()
		el.setPointerCapture?.(e.pointerId)
		this.#drag = { grip, pointer: e.pointerId, target: shown.target, box: shown.box, page, from: { x: e.clientX, y: e.clientY }, world, moving: grip !== 'move', rect: null, el }
		this.#layer?.addClass('is-dragging')
	}

	#moved(e: PointerEvent): void {
		const drag = this.#drag
		if (!drag || e.pointerId !== drag.pointer) return
		if (!drag.moving && Math.hypot(e.clientX - drag.from.x, e.clientY - drag.from.y) <= clickSlop) return
		this.#follow(e.clientX, e.clientY)
		this.#edge.moved(e.clientX, e.clientY)
	}

	/** The area follows the pointer (at `clientX`, `clientY`): drawn where it would be let go now. */
	#follow(clientX: number, clientY: number): void {
		const drag = this.#drag
		if (!drag) return
		const world = this.host.worldAt(clientX, clientY)
		if (!world) return
		drag.moving = true
		const least = leastSize / this.host.camera().zoom
		const box = draggedBox(drag.box, drag.grip, world.x - drag.world.x, world.y - drag.world.y, drag.page.slot, least)
		const rect = boxToUser(box, drag.page.slot, drag.page.matrix)
		if (drag.rect?.every((n, i) => n === rect[i])) return
		drag.rect = rect
		this.host.preview(drag.target, rect)
		this.#draw()
	}

	#released(e: PointerEvent): void {
		const drag = this.#drag
		if (!drag || e.pointerId !== drag.pointer) return
		this.#drag = null
		this.#edge.stop()
		this.#layer?.removeClass('is-dragging')
		const rect = drag.rect
		const moved = !!rect && rect.some((n, i) => n !== drag.target.rect[i])
		if (moved) this.host.moved(drag.target, rect, e)
		if (drag.moving) this.host.preview(drag.target, null)
		this.#draw()
	}

	/** Places the handles again, on the area as the owner names it now (it changed in a way they don't follow). */
	redraw(): void {
		this.#draw()
	}
}
