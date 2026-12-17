import { center, distanceToSegment, rotate, type Point } from './geometry'
import type { DrawingElement } from './model'

/*
	──────────────────────────────
	   Pie slices and arcs
	──────────────────────────────
	An ellipse cut to part of itself (`arcFrom`, `arcSweep`, `arcOpen` in `model.ts`): a wedge closed
	through the centre, or with `arcOpen` only the curve.

	→ KEY: every angle here is an angle on the ellipse's own circle (the parametric angle), in degrees
	  clockwise from 3 o'clock, y down. So 90° is the middle of the box's bottom whatever its aspect, and a
	  slice keeps its look when the ellipse is stretched.
	→ Pure: the drawing view draws the path, shows the two handles and drags them (`Drawing.svelte`).
*/

/** Where a slice starts and how far round it goes, in degrees; a whole ellipse is a sweep of 360. */
export interface Slice {
	from: number
	sweep: number
}

/** An angle brought into 0–360. */
const turn = (degrees: number) => ((degrees % 360) + 360) % 360

const radians = (degrees: number) => (degrees * Math.PI) / 180

const round4 = (v: number) => Math.round(v * 10000) / 10000

/** A number as written in path data: at most three decimals, never `-0`. */
const f = (v: number) => String(Math.round(v * 1000) / 1000 || 0)

/** A point given in the drawing, as seen from inside the (unrotated) element. */
const local = (el: DrawingElement, p: Point) => rotate(p, center(el), -(el.angle ?? 0))

/**
 * Whether an element is an ellipse cut to part of itself: one with a sweep strictly between 0 and 360.
 * (A plain boolean, not a type guard: false must not tell the compiler a rectangle isn't a box.)
 */
export function isArc(el: DrawingElement): boolean {
	if (el.type !== 'ellipse') return false
	const sweep = el.arcSweep
	return typeof sweep === 'number' && Number.isFinite(sweep) && sweep > 0 && sweep < 360
}

/** An ellipse's slice: its own when it's an arc, else the whole ellipse from its `arcFrom` (or 3 o'clock). */
export function sliceOf(el: DrawingElement): Slice {
	const from = typeof el.arcFrom === 'number' && Number.isFinite(el.arcFrom) ? turn(el.arcFrom) : 0
	return { from, sweep: isArc(el) ? (el.arcSweep as number) : 360 }
}

/**
 * The point of an ellipse's outline at a parametric angle, unturned, in the box `x, y, w, h`.
 * @param degrees - clockwise from 3 o'clock, on the ellipse's own circle
 */
function onEllipse(x: number, y: number, w: number, h: number, degrees: number): Point {
	const a = radians(degrees)
	return { x: x + w / 2 + (w / 2) * Math.cos(a), y: y + h / 2 + (h / 2) * Math.sin(a) }
}

/**
 * SVG path data for a slice of the ellipse inscribed in a `w` × `h` box, in that box's own coordinates
 * (0, 0 its top-left corner, unturned): the curve from `from` round to `from + sweep`, clockwise on screen,
 * and for a wedge the lines in to the centre and back (`Z`). A sweep of 360 or more draws the whole
 * ellipse (as two halves: a single arc whose ends meet draws nothing).
 * @param from - where it starts, in degrees clockwise from 3 o'clock on the ellipse's own circle
 * @param sweep - how far round it goes, in degrees (0–360)
 * @param open - true for only the curve; false for a wedge closed through the centre
 * @example arcPathD(100, 50, 0, 90, false) // 'M50,25 L100,25 A50,25 0 0 1 50,50 Z'
 */
export function arcPathD(w: number, h: number, from: number, sweep: number, open: boolean): string {
	const rx = w / 2
	const ry = h / 2
	const start = onEllipse(0, 0, w, h, from)
	if (sweep >= 360) {
		const half = onEllipse(0, 0, w, h, from + 180)
		return `M${f(start.x)},${f(start.y)} A${f(rx)},${f(ry)} 0 1 1 ${f(half.x)},${f(half.y)} A${f(rx)},${f(ry)} 0 1 1 ${f(start.x)},${f(start.y)} Z`
	}
	const end = onEllipse(0, 0, w, h, from + Math.max(0, sweep))
	// (Sweep flag 1: the positive-angle way round, which with y down is clockwise on screen.)
	const arc = `A${f(rx)},${f(ry)} 0 ${sweep > 180 ? 1 : 0} 1 ${f(end.x)},${f(end.y)}`
	if (open) return `M${f(start.x)},${f(start.y)} ${arc}`
	return `M${f(rx)},${f(ry)} L${f(start.x)},${f(start.y)} ${arc} Z`
}

/**
 * The point of an ellipse's outline at a parametric angle, in the drawing (turned with the element).
 * @param degrees - clockwise from 3 o'clock, on the ellipse's own circle
 */
export function arcOutlinePoint(el: DrawingElement, degrees: number): Point {
	return rotate(onEllipse(el.x, el.y, el.w, el.h, degrees), center(el), el.angle ?? 0)
}

/** Where a slice's two drag handles go: the outline at its start (`from`) and at its end (`to`), in the drawing. */
export function arcHandles(el: DrawingElement): { from: Point; to: Point } {
	const { from, sweep } = sliceOf(el)
	return { from: arcOutlinePoint(el, from), to: arcOutlinePoint(el, from + sweep) }
}

/**
 * The parametric angle (0–360) of the outline point in the pointer's direction from the centre: what a
 * handle dragged to `p` sets. Rotation and the box's aspect are undone first, so it is the angle `arcPathD`
 * and `arcOutlinePoint` take.
 */
export function arcAngleAt(el: DrawingElement, p: Point): number {
	const q = local(el, p)
	const c = center(el)
	// (A flat ellipse has no aspect to undo on its flat side.)
	const rx = el.w / 2 || 1
	const ry = el.h / 2 || 1
	return turn((Math.atan2((q.y - c.y) / ry, (q.x - c.x) / rx) * 180) / Math.PI)
}

/** A slice's curve as straight pieces, unturned: a point every 3° or closer, 8 pieces at least. */
function curveOf(el: DrawingElement, { from, sweep }: Slice): Point[] {
	const pieces = Math.max(8, Math.ceil(sweep / 3))
	const points: Point[] = []
	for (let i = 0; i <= pieces; i++) points.push(onEllipse(el.x, el.y, el.w, el.h, from + (sweep * i) / pieces))
	return points
}

/** Whether `q` (unturned) is inside the wedge: inside the ellipse, and between the slice's two angles. */
function inWedge(el: DrawingElement, q: Point, { from, sweep }: Slice): boolean {
	const rx = el.w / 2
	const ry = el.h / 2
	if (!rx || !ry) return false
	const c = center(el)
	const nx = (q.x - c.x) / rx
	const ny = (q.y - c.y) / ry
	if (nx * nx + ny * ny > 1) return false
	// (Squashing the box to a circle keeps lines through the centre straight, so the wedge becomes a
	// circle's sector and the point's angle there says which side of its two edges it is.)
	return turn((Math.atan2(ny, nx) * 180) / Math.PI - from) <= sweep
}

/**
 * Whether a click at `p` (in the drawing) picks an ellipse slice: within `tolerance` of what it draws (an
 * arc's curve; a wedge's curve and its two edges to the centre), or, for a wedge, anywhere inside it when
 * `inside` says its inside counts. A whole ellipse (no usable sweep) is taken whole.
 * @param tolerance - how near counts, in drawing units
 * @param inside - whether a wedge's inside picks it: as `hits` does for shapes, true when it is filled or
 *   has a label, and true too where an unfilled shape's empty inside should pick it (`outlinedShapeAround`)
 */
export function arcHits(el: DrawingElement, p: Point, tolerance = 6, inside = true): boolean {
	const slice = sliceOf(el)
	const q = local(el, p)
	const curve = curveOf(el, slice)
	const wedge = isArc(el) && !el.arcOpen
	const outline = wedge ? [center(el), ...curve, center(el)] : curve
	for (let i = 1; i < outline.length; i++) if (distanceToSegment(q, outline[i - 1], outline[i]) <= tolerance) return true
	if (el.arcOpen && isArc(el)) return false
	return inside && inWedge(el, q, slice)
}

/**
 * The ellipse with one end of its slice moved to `angle`, the other end staying where it is. The sweep goes
 * clockwise from the start to the end, so an end dragged past the other one wraps round. When the ends
 * meet (the sweep reaching 0 or 360) it becomes the whole ellipse again, its slice fields dropped. A whole
 * ellipse is cut by dragging either end from 3 o'clock (or its `arcFrom`). Anything but an ellipse, and an
 * ellipse that wouldn't change, is returned as it is.
 * @param which - the end being dragged: `from`, where the slice starts, or `to`, where it ends
 * @param angle - where that end goes, a parametric angle in degrees (`arcAngleAt`)
 * @param snap - the sweep is rounded to a multiple of this many degrees (0 for none); within half of it
 *   of 0 or 360 the ellipse closes whole. Without snapping it closes within half a degree.
 */
export function withArcEnd<T extends DrawingElement>(el: T, which: 'from' | 'to', angle: number, snap = 0): T {
	if (el.type !== 'ellipse') return el
	const { from, sweep } = sliceOf(el)
	const end = from + sweep
	let nextSweep = which === 'to' ? turn(angle - from) : turn(end - angle)
	if (snap > 0) nextSweep = Math.round(nextSweep / snap) * snap
	const closing = snap > 0 ? 0 : 0.5
	if (nextSweep <= closing || nextSweep >= 360 - closing) {
		if (!('arcFrom' in el) && !('arcSweep' in el) && !('arcOpen' in el)) return el
		const whole: DrawingElement = { ...el }
		delete whole.arcFrom
		delete whole.arcSweep
		delete whole.arcOpen
		return whole as T
	}
	const nextFrom = round4(which === 'to' ? from : turn(end - nextSweep))
	nextSweep = round4(nextSweep)
	if (nextFrom === el.arcFrom && nextSweep === el.arcSweep) return el
	return { ...el, arcFrom: nextFrom, arcSweep: nextSweep }
}
