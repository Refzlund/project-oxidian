import type { DrawingCamera } from '../../drawings/session.svelte'
import { rectToDisplay, rectToUser, type DisplayBox, type DisplayPoint, type Matrix } from '../core/coords'
import type { UserRect } from '../core/types'
import { keepToRay, rayLine, type Ray } from '../../../shared/axis-lock'
import { EdgeScroll } from './edge-scroll'
import { canvasBox, fitOverCanvas, handleLayer } from './handle-layer'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Handles on an area of a page
	──────────────────────────────
	A rectangle on one page that can be moved and resized: a cleared area or a redaction mark clicked
	(`highlighter.ts`), and the *Embed region* tool's region before it's copied (`region/region-tool.ts`). Eight
	knobs on its corners and sides resize it; a press inside it, once it moves, moves it. As it moves the owner
	shows it at its new place (`RectHandlesHost.preview`); let go somewhere new, the owner changes it once
	(`RectHandlesHost.moved`). Mouse, pen and finger alike. Held near the editor's edge, the view moves that way
	(`edge-scroll.ts`).

	→ KEY: the rectangle stays on its page (as the tools that make one clip it there, `area-marks.ts`), and never
	  shrinks below a few screen pixels: a knob dragged past the opposite side stops there.
	→ KEY: only the knobs are elements over the pages, and they are the view's chrome to the pages' clicks
	  (`page-pointer.ts`). The inside is the editor's canvas: the owner hears a press there first and hands it
	  over (`pressInside`) only when it's on the area itself, so the wheel, a shape drawn over the area, another
	  tool and a double-click all stay the editor's. A click inside still selects what's there, and pressing and
	  holding a cleared area still shows what it covers: it moves only once the press has moved more than a
	  click may, and the click that ends a move is nobody's.
	→ KEY: Shift held while the inside moves keeps it to one of eight lines out of where it was, a dashed line showing
	  which, as the editor's own drags (`shared/axis-lock.ts`); at the page's edge it stops on that line.
	→ GOTCHA: a second finger down while the inside is moved calls the move off (the area stays): it is a pinch.
	  The editor didn't hear the first finger, so that pinch doesn't zoom; lifting both and pinching again does.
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

/**
 * @description A move of a box shortened so the box stays inside `bounds`, its direction kept: moved along a line
 *   (Shift), it stops at the edge rather than sliding along it.
 */
export function moveWithin(box: DisplayBox, dx: number, dy: number, bounds: DisplayBox): { dx: number; dy: number } {
	const share = (start: number, size: number, by: number, from: number, room: number) => {
		const most = by > 0 ? from + room - size - start : from - start
		return by === 0 ? 1 : Math.min(1, Math.max(0, most / by))
	}
	const part = Math.min(share(box.x, box.w, dx, bounds.x, bounds.w), share(box.y, box.h, dy, bounds.y, bounds.h))
	return { dx: dx * part, dy: dy * part }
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
	/** The pointer's last place (client pixels), and whether Shift is held, for either changing without the other. */
	at: DisplayPoint
	shift: boolean
	/** The line Shift keeps the move to; null while it's free. */
	ray: Ray | null
	/** Stops hearing the pointer (the window's listeners). */
	stop: () => void
}

/** How long the click that ends a move may take to come (ms): a finger's comes after its pointerup, as its own task. */
const clickWait = 400

/** The handles of one area (see the file's notes). */
export class RectHandles {
	#layer: HTMLDivElement | null = null
	#knobs = new Map<RectGrip, HTMLDivElement>()
	/** The dashed line a move is kept to, while it is. */
	#axis: HTMLDivElement | null = null
	#drag: Drag | null = null
	#edge: EdgeScroll

	constructor(private host: RectHandlesHost) {
		this.#edge = new EdgeScroll(
			() => host.el.ownerDocument.defaultView,
			() => canvasBox(host.el),
			(dx, dy) => host.pan(dx, dy),
			(x, y) => this.#follow(x, y)
		)
	}

	/**
	 * Shows the handles on the area the owner names, following it, the camera and the pages.
	 * @returns what takes them away
	 */
	listen(): () => void {
		const { layer, remove } = handleLayer(this.host.el, ['is-rect'])
		this.#layer = layer
		this.#axis = layer.createDiv({ cls: ['oxidian-pdf-axis', 'is-hidden'] })
		for (const grip of knobs) {
			const knob = layer.createDiv({ cls: ['oxidian-pdf-handle', 'is-rect', `is-${grip}`] })
			knob.addEventListener('pointerdown', (e) => this.#pressedKnob(grip, knob, e))
			this.#knobs.set(grip, knob)
		}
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
			remove()
			this.#layer = null
			this.#axis = null
			this.#knobs.clear()
		}
	}

	/**
	 * A press on the area's inside, which the owner heard first on the editor's canvas and found on the area: it
	 * moves the area once it moves more than a click may (see the file's notes).
	 * @returns whether it's taken: the owner keeps it from the editor then
	 */
	pressInside(e: PointerEvent): boolean {
		if (e.pointerType === 'mouse' && e.button !== 0) return false
		return this.#start('move', e)
	}

	/**
	 * Calls a drag off, the area left as it was (Escape, the owner letting go of it, a second finger).
	 * @returns whether it was moving the area
	 */
	cancel(): boolean {
		const drag = this.#drag
		if (!drag) return false
		this.#drag = null
		drag.stop()
		this.#edge.stop()
		this.#layer?.removeClass('is-dragging')
		if (drag.moving) this.host.preview(drag.target, null)
		this.#draw()
		return drag.moving
	}

	/** Places the handles again, on the area as the owner names it now (it changed in a way they don't follow). */
	redraw(): void {
		this.#draw()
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

	/** Places the knobs on the area, or hides them. */
	#draw(): void {
		const layer = this.#layer
		const drag = this.#drag
		// (The owner let go of the area while it was dragged: the drag goes with it.)
		const now = drag && this.host.target()
		if (drag && (now?.page !== drag.target.page || now.id !== drag.target.id)) return void this.cancel()
		const shown = this.#worldBox()
		if (!layer || !shown || !fitOverCanvas(layer, this.host.el)) return void layer?.removeClass('is-shown')
		layer.addClass('is-shown')
		const box = this.#screen(shown.box)
		this.#drawAxis()
		for (const [grip, knob] of this.#knobs) {
			const sides = sidesOf(grip)
			const x = box.x + (sides.x === -1 ? 0 : sides.x === 1 ? box.w : box.w / 2)
			const y = box.y + (sides.y === -1 ? 0 : sides.y === 1 ? box.h : box.h / 2)
			Object.assign(knob.style, { left: `${x}px`, top: `${y}px` })
			knob.toggleClass('is-dragging', drag?.grip === grip && drag.moving)
		}
	}

	/** Draws the line a move is kept to, through the middle of where the area was, or takes it away. */
	#drawAxis(): void {
		const drag = this.#drag
		const { x, y, w, h } = drag?.ray ? this.#screen(drag.box) : { x: 0, y: 0, w: 0, h: 0 }
		this.#axis?.toggleClass('is-hidden', !drag?.ray)
		if (!drag?.ray || !this.#axis || !this.#layer) return
		const line = rayLine({ x: x + w / 2, y: y + h / 2 }, drag.ray, { w: this.#layer.offsetWidth, h: this.#layer.offsetHeight })
		const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1)
		Object.assign(this.#axis.style, { left: `${line.x1}px`, top: `${line.y1}px`, width: `${length}px`, transform: `rotate(${Math.atan2(drag.ray.y, drag.ray.x)}rad)` })
	}

	/**
	 * A knob pressed: its press is its own (kept from the pages and the editor), and it resizes as it moves. Its
	 * default isn't prevented: the mouse press that follows closes a menu open over the pages, as any press does.
	 */
	#pressedKnob(grip: RectGrip, knob: HTMLDivElement, e: PointerEvent): void {
		if (e.pointerType === 'mouse' && e.button !== 0) return
		if (!this.#start(grip, e)) return
		e.stopPropagation()
		knob.setPointerCapture?.(e.pointerId)
	}

	/**
	 * Starts a drag by a grip: the window is heard for the pointer's moves and release until it's let go.
	 * @returns false when there's no area to drag
	 */
	#start(grip: RectGrip, e: PointerEvent): boolean {
		const shown = this.#worldBox()
		const page = shown && this.host.page(shown.target.page)
		const world = this.host.worldAt(e.clientX, e.clientY)
		const win = this.host.el.ownerDocument.defaultView
		if (!shown || !page || !world || !win) return false
		this.cancel()
		const pointer = e.pointerId
		const moved = (event: PointerEvent) => {
			if (event.pointerId === pointer) this.#moved(event)
		}
		const released = (event: PointerEvent) => {
			if (event.pointerId === pointer) this.#released(event)
		}
		const called = (event: PointerEvent) => {
			if (event.pointerId === pointer) this.cancel()
		}
		// (Another pointer down meanwhile: a second finger, a pinch. The area isn't moved by half of it.)
		const another = (event: PointerEvent) => {
			if (event.pointerId !== pointer) this.cancel()
		}
		// (Shift pressed or let go with the pointer still answers at once.)
		const shifted = (event: KeyboardEvent) => {
			const drag = this.#drag
			if (event.key !== 'Shift' || !drag || drag.shift === event.shiftKey) return
			drag.shift = event.shiftKey
			if (drag.moving) this.#follow(drag.at.x, drag.at.y)
		}
		win.addEventListener('keydown', shifted, true)
		win.addEventListener('keyup', shifted, true)
		win.addEventListener('pointermove', moved, true)
		win.addEventListener('pointerup', released, true)
		win.addEventListener('pointercancel', called, true)
		win.addEventListener('pointerdown', another, true)
		const stop = () => {
			win.removeEventListener('keydown', shifted, true)
			win.removeEventListener('keyup', shifted, true)
			win.removeEventListener('pointermove', moved, true)
			win.removeEventListener('pointerup', released, true)
			win.removeEventListener('pointercancel', called, true)
			win.removeEventListener('pointerdown', another, true)
		}
		this.#drag = { grip, pointer, target: shown.target, box: shown.box, page, from: { x: e.clientX, y: e.clientY }, world, moving: grip !== 'move', rect: null, at: { x: e.clientX, y: e.clientY }, shift: e.shiftKey, ray: null, stop }
		this.#layer?.addClass('is-dragging')
		return true
	}

	#moved(e: PointerEvent): void {
		const drag = this.#drag
		if (!drag) return
		drag.shift = e.shiftKey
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
		drag.at = { x: clientX, y: clientY }
		const { zoom } = this.host.camera()
		const kept = keepToRay(drag.world, world, drag.shift && drag.grip === 'move', drag.ray, zoom)
		drag.ray = kept.ray
		const free = { dx: kept.at.x - drag.world.x, dy: kept.at.y - drag.world.y }
		const { dx, dy } = kept.ray ? moveWithin(drag.box, free.dx, free.dy, drag.page.slot) : free
		const box = draggedBox(drag.box, drag.grip, dx, dy, drag.page.slot, leastSize / zoom)
		const rect = boxToUser(box, drag.page.slot, drag.page.matrix)
		if (drag.rect?.every((n, i) => n === rect[i])) return void this.#drawAxis()
		drag.rect = rect
		this.host.preview(drag.target, rect)
		this.#draw()
	}

	/** Let go: a new place is the owner's to keep; the click that ends a move of the inside is nobody's. */
	#released(e: PointerEvent): void {
		const drag = this.#drag
		if (!drag) return
		this.#drag = null
		drag.stop()
		this.#edge.stop()
		this.#layer?.removeClass('is-dragging')
		const rect = drag.rect
		const moved = !!rect && rect.some((n, i) => n !== drag.target.rect[i])
		if (drag.grip === 'move' && drag.moving) this.#swallowClick()
		if (moved) this.host.moved(drag.target, rect, e)
		if (drag.moving) this.host.preview(drag.target, null)
		this.#draw()
	}

	/** Keeps the click that ends a move from the editor's canvas (it would act on what's under it). */
	#swallowClick(): void {
		const win = this.host.el.ownerDocument.defaultView
		if (!win) return
		const swallow = (e: MouseEvent) => {
			e.preventDefault()
			e.stopPropagation()
			done()
		}
		const done = () => {
			win.removeEventListener('click', swallow, true)
			win.clearTimeout(timer)
		}
		const timer = win.setTimeout(done, clickWait)
		win.addEventListener('click', swallow, true)
	}
}
