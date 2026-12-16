import { absolutePoints, boundsOf, center, elementAt, outlinedShapeAround, rotate, routedLines, type Point, type Rect } from './geometry'
import { History } from './edit'
import { isComment, isPath, isStroke, type CommentElement, type CommentTarget, type DrawingElement } from './model'

/*
	──────────────────────────────
	   Comment pins in a drawing
	──────────────────────────────
	Where a comment's pin is, worked out from the element it's on (Docs/Comments (design).md → In drawings),
	and where a click or a drop would put one. Pure: the editor, the comments host and the tests share it.

	→ KEY: a pin on a shape stores a point of the shape's UNROTATED box as fractions (`fx`, `fy`), and one on a
	  line or stroke a fraction along its path (`t`). Its place is always worked out from the element as it is
	  now, so a pin follows every move, resize and turn without being written to. `x`/`y` are only kept up to
	  date for readers that don't follow `on` (`followTargets`).
	→ GOTCHA: lines and strokes keep their points unturned and are drawn turned about their box's centre
	  (`geometry.ts` `hits`), so the point along the path is turned the same way afterwards.
*/

/** Where a new pin goes, or where a dragged one is dropped: on an element, or on the bare canvas. */
export interface PinSpot {
	/** The element it's on, and where on it; absent on the bare canvas. */
	on?: CommentTarget
	/** The world point the pin's tip is on now. */
	x: number
	y: number
}

/** A pin as the editor draws it now. */
export interface PlacedPin {
	/** The pin element's id. */
	id: string
	thread: string
	/** Its tip, in world coordinates. */
	world: Point
	/** The element it's on, when that element is there. */
	target?: string
	/** That element's box as drawn (rotation included), for outlining it. */
	box?: Rect
	/** Its element isn't drawn now (an idea folded away): the pin isn't either. */
	hidden?: boolean
}

/** Fractions are written with this many decimals: precise to a hundredth of a pixel on a 10 000 px shape. */
const fractionDigits = 4

const round = (value: number, digits: number) => {
	const k = 10 ** digits
	return Math.round(value * k) / k
}
const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

/** The point a fraction `t` (0–1) of the way along a polyline, by length. */
function alongPath(points: readonly Point[], t: number): Point {
	if (!points.length) return { x: 0, y: 0 }
	if (points.length === 1) return points[0]
	const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y))
	const total = lengths.reduce((sum, length) => sum + length, 0)
	if (total === 0) return points[0]
	let left = clamp01(t) * total
	for (let i = 0; i < lengths.length; i++) {
		if (left <= lengths[i] || i === lengths.length - 1) {
			const k = lengths[i] === 0 ? 0 : Math.min(1, left / lengths[i])
			return { x: points[i].x + (points[i + 1].x - points[i].x) * k, y: points[i].y + (points[i + 1].y - points[i].y) * k }
		}
		left -= lengths[i]
	}
	return points[points.length - 1]
}

/** The fraction (0–1, by length) of a polyline nearest to `p`. */
function fractionNearest(points: readonly Point[], p: Point): number {
	if (points.length < 2) return 0
	let total = 0
	let best = { distance: Infinity, at: 0 }
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1]
		const b = points[i]
		const dx = b.x - a.x
		const dy = b.y - a.y
		const length = Math.hypot(dx, dy)
		const k = length === 0 ? 0 : clamp01(((p.x - a.x) * dx + (p.y - a.y) * dy) / (length * length))
		const distance = Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy))
		if (distance < best.distance) best = { distance, at: total + k * length }
		total += length
	}
	return total === 0 ? 0 : best.at / total
}

/** A line's or stroke's points as drawn (its route, when it has one), unturned. */
const pathPointsOf = (el: DrawingElement): Point[] => routedLines.get(el) ?? absolutePoints(el)

/**
 * @description Where a pin's tip is in the drawing now: on its element (after that element's rotation), or at
 *   its own `x`/`y` on the bare canvas, or when its element is gone.
 * @param byId - the elements as drawn (values applied), by id
 * @example pinWorld({ ...pin, on: { id: 'r', fx: 1, fy: 0 } }, () => ({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 100, h: 50 })) // { x: 100, y: 0 }
 */
export function pinWorld(pin: CommentElement, byId: (id: string) => DrawingElement | undefined): Point {
	const target = pin.on ? byId(pin.on.id) : undefined
	if (!pin.on || !target || isComment(target)) return { x: pin.x, y: pin.y }
	const angle = target.angle ?? 0
	if (isPath(target) || isStroke(target)) return rotate(alongPath(pathPointsOf(target), pin.on.t ?? 0), center(target), angle)
	const local = { x: target.x + (pin.on.fx ?? 0.5) * target.w, y: target.y + (pin.on.fy ?? 0.5) * target.h }
	return rotate(local, center(target), angle)
}

/**
 * @description Where a pin goes for a click (or a drop) at `p`: on the topmost element there (a shape's empty
 *   inside counts, as it does for selecting), or on the bare canvas with nothing there or `canvas` asked (Alt).
 * @param elements - what the canvas draws, as drawn (`canvasElements`, values applied), bottom first
 */
export function pinSpotAt(elements: readonly DrawingElement[], p: Point, canvas = false): PinSpot {
	const target = canvas ? null : (elementAt(elements, p) ?? outlinedShapeAround(elements, p))
	if (!target || isComment(target)) return { x: p.x, y: p.y }
	let on: CommentTarget
	if (isPath(target) || isStroke(target)) {
		const local = rotate(p, center(target), -(target.angle ?? 0))
		on = { id: target.id, t: round(fractionNearest(pathPointsOf(target), local), fractionDigits) }
	} else {
		const local = rotate(p, center(target), -(target.angle ?? 0))
		const fx = target.w ? (local.x - target.x) / target.w : 0.5
		const fy = target.h ? (local.y - target.y) / target.h : 0.5
		on = { id: target.id, fx: round(clamp01(fx), fractionDigits), fy: round(clamp01(fy), fractionDigits) }
	}
	const at = pinWorld({ id: '', type: 'comment', x: p.x, y: p.y, w: 0, h: 0, thread: '', on }, (id) => (id === target.id ? target : undefined))
	return { on, x: at.x, y: at.y }
}

/**
 * @description Every pin among `elements`, placed on what's drawn: its tip, the element it's on and that
 *   element's box. A pin whose element is kept but not drawn (an idea folded away) is `hidden`.
 * @param shownById - the elements as drawn, by id (pins aren't among them)
 */
export function placePins(elements: readonly DrawingElement[], shownById: ReadonlyMap<string, DrawingElement>): PlacedPin[] {
	const kept = new Set(elements.map((el) => el.id))
	const placed: PlacedPin[] = []
	for (const el of elements) {
		if (!isComment(el)) continue
		const target = el.on ? shownById.get(el.on.id) : undefined
		const pin: PlacedPin = { id: el.id, thread: el.thread, world: pinWorld(el, (id) => shownById.get(id)) }
		if (target) {
			pin.target = target.id
			pin.box = boundsOf(target)
		} else if (el.on && kept.has(el.on.id)) pin.hidden = true
		placed.push(pin)
	}
	return placed
}

/**
 * @description Keeps pins with what they're on after a change: a pin whose element the change took away goes
 *   too (its thread is left detached, and undo brings both back), and every other attached pin's `x`/`y` is
 *   brought up to date. The same array when nothing changed.
 * @param next - the elements after the change
 * @param before - the elements before it (a pin whose element was never there is left alone)
 */
export function followTargets(next: DrawingElement[], before: readonly DrawingElement[]): DrawingElement[] {
	const now = new Map(next.map((el) => [el.id, el]))
	const was = new Set(before.map((el) => el.id))
	let changed = false
	const out: DrawingElement[] = []
	for (const el of next) {
		if (!isComment(el) || !el.on) {
			out.push(el)
			continue
		}
		if (!now.has(el.on.id)) {
			if (was.has(el.on.id)) changed = true
			else out.push(el)
			continue
		}
		const at = pinWorld(el, (id) => now.get(id))
		const x = round(at.x, 2)
		const y = round(at.y, 2)
		if (x === el.x && y === el.y) out.push(el)
		else {
			changed = true
			out.push({ ...el, x, y })
		}
	}
	return changed ? out : next
}

/**
 * @description The threads whose pins a change (an undo or redo) took away, and those it brought back.
 * @param before - the elements before the change
 * @param after - the elements after it
 */
export function pinThreadsMoved(before: readonly DrawingElement[], after: readonly DrawingElement[]): { gone: string[]; back: string[] } {
	const threadsOf = (elements: readonly DrawingElement[]) => new Set(elements.flatMap((el) => (isComment(el) ? [el.thread] : [])))
	const was = threadsOf(before)
	const now = threadsOf(after)
	return { gone: [...was].filter((thread) => !now.has(thread)), back: [...now].filter((thread) => !was.has(thread)) }
}

/** What a drawing's history asks of the host's comments (`DrawingComments`). */
export interface HistoryComments {
	travelled(gone: readonly string[], back: readonly string[]): void
	/** The host's own last comment step taken back (pins the editor doesn't hold: a PDF's); true when it was. */
	undo?(): boolean
	redo?(): boolean
	/** Whether the host has a step of its own to take back or do again now. */
	canUndo?(): boolean
	canRedo?(): boolean
}

/**
 * A drawing's undo history that tells its comments which pins each undo or redo takes away and brings back,
 * just before the elements change, so the threads' lines follow their pins (`DrawingComments.travelled`,
 * `thread-undo.ts`). The editor's undo and redo are this, so no editor path can undo a pin alone.
 *
 * → KEY: a host keeping comment steps of its own (a PDF: its pins aren't the editor's elements) is asked first,
 *   by every undo and redo (Ctrl/Cmd+Z and the toolbar's buttons alike): its step is always the newest, since any
 *   change to the elements ends it (`comments/hosts/pdf-pin-history.ts`). It took the step: nothing changes here.
 */
export class DrawingHistory extends History<DrawingElement[]> {
	/**
	 * @param comments - the host's comments now (none: nothing is told)
	 * @param limit - how many steps are kept
	 */
	constructor(
		private readonly comments: () => HistoryComments | undefined,
		limit?: number
	) {
		super(limit)
	}

	override undo(current: DrawingElement[]): DrawingElement[] | null {
		if (this.comments()?.undo?.()) return null
		return this.#travel(current, super.undo(current))
	}

	override redo(current: DrawingElement[]): DrawingElement[] | null {
		if (this.comments()?.redo?.()) return null
		return this.#travel(current, super.redo(current))
	}

	override get canUndo(): boolean {
		return super.canUndo || !!this.comments()?.canUndo?.()
	}

	override get canRedo(): boolean {
		return super.canRedo || !!this.comments()?.canRedo?.()
	}

	/** Tells the comments what a step from `before` to `after` does to the pins; returns `after`. */
	#travel(before: DrawingElement[], after: DrawingElement[] | null): DrawingElement[] | null {
		const comments = after && this.comments()
		if (!after || !comments) return after
		const { gone, back } = pinThreadsMoved(before, after)
		if (gone.length || back.length) comments.travelled(gone, back)
		return after
	}
}

/** The pins on any of `ids`. */
export function pinsOn(elements: readonly DrawingElement[], ids: ReadonlySet<string>): CommentElement[] {
	return elements.filter((el): el is CommentElement => isComment(el) && !!el.on && ids.has(el.on.id))
}

/**
 * @description The pin element for a spot, for a new thread (or one placed again).
 * @param id - the new element's id
 */
export function pinFor(spot: PinSpot, thread: string, id: string): CommentElement {
	const pin: CommentElement = { id, type: 'comment', x: round(spot.x, 2), y: round(spot.y, 2), w: 0, h: 0, thread }
	if (spot.on) pin.on = { ...spot.on }
	return pin
}

/** A pin moved onto a new spot (dragged and dropped): the same pin and thread, on what it was dropped on. */
export function movedPin(pin: CommentElement, spot: PinSpot): CommentElement {
	const next: CommentElement = { ...pin, x: round(spot.x, 2), y: round(spot.y, 2) }
	if (spot.on) next.on = { ...spot.on }
	else delete next.on
	return next
}

/**
 * @description What a paste or a duplicate adds to the editor, and the copied pins it hands its host instead: all
 *   of `made` for a drawing, but the pins for a host that keeps them itself (`DrawingComments.ownPins`, a PDF),
 *   which writes their threads' lines before it adds them. The same array when there is nothing to hand over.
 */
export function pinsHandedOver(made: DrawingElement[], ownPins: boolean | undefined): { elements: DrawingElement[]; pins: CommentElement[] } {
	if (!ownPins || !made.some(isComment)) return { elements: made, pins: [] }
	return { elements: made.filter((el) => !isComment(el)), pins: made.filter(isComment) }
}
