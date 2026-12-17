import { absolutePoints, center, distanceToSegment, rotate, withPoints, type Point } from './geometry'
import type { PathElement } from './model'

/*
	──────────────────────────────
	    Closing a line (polygons)
	──────────────────────────────
	A line whose last point joins its first (`closed` in `model.ts`): a polygon, which can be filled.

	→ A polygon is straight pieces and is never attached: closing drops its route, its attachments and its
	  heads, since none of them means anything once the line has no ends.
	→ Pure: the drawing view draws it (`closedPathD`) and picks it (`polygonHits`) (`Drawing.svelte`).
*/

/** How near the last point must be to the first to count as the same corner (it was drawn back onto it). */
const samePlace = 1

/**
 * A line closed into a polygon: `closed`, with no attachments, heads or route, and its last point dropped
 * when it lies within 1 unit of its first (the line was drawn back to its start). A line with fewer than
 * three different corners can't close, and comes back as it is; so does one already closed.
 */
export function closePath<T extends PathElement>(el: T): T {
	if (el.closed) return el
	let points = absolutePoints(el)
	const first = points[0]
	const last = points[points.length - 1]
	if (points.length > 1 && Math.hypot(last.x - first.x, last.y - first.y) <= samePlace) points = points.slice(0, -1)
	if (new Set(points.map((p) => `${p.x},${p.y}`)).size < 3) return el

	const next: T = { ...el, closed: true }
	// (Nor going round shapes, or hopping lines: a polygon is drawn through its corners.)
	for (const key of ['start', 'end', 'startHead', 'endHead', 'route', 'avoid', 'jump'] as const) delete next[key]
	// (The box is worked out again: dropping the last point may shrink it by up to a unit.)
	return withPoints(next, points)
}

/**
 * A polygon opened back into a line: `closed` dropped, and its first point added again at its end, so the
 * outline looks the same (only the fill goes). A line that isn't closed comes back as it is.
 */
export function openPath<T extends PathElement>(el: T): T {
	if (!el.closed || !el.points.length) return el
	const next = { ...el, points: [...el.points, [...el.points[0]] as [number, number]] }
	delete next.closed
	return next
}

/**
 * SVG path data for a polygon through absolute points: `M` to the first, `L` to each other, `Z` back.
 * Nothing for no points.
 * @example closedPathD([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]) // 'M0,0 L10,0 L10,10 Z'
 */
export function closedPathD(points: readonly Point[]): string {
	if (!points.length) return ''
	return `${points.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ')} Z`
}

/** Whether `q` is inside the polygon through `points`, by the even-odd rule (as SVG fills it with `evenodd`). */
function insidePolygon(q: Point, points: readonly Point[]): boolean {
	let inside = false
	for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
		const a = points[i]
		const b = points[j]
		// Does a ray from `q` to the right cross the edge a–b?
		if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
	}
	return inside
}

/**
 * Whether a click at `p` (in the drawing) picks a polygon: within `tolerance` (plus half its line's width,
 * as for lines in `hits`) of any edge, the closing one included, or, when `filled`, anywhere inside it.
 * The points are kept unturned and drawn turned about the box's centre, as every line's are.
 * @param tolerance - how near counts, in drawing units
 * @param filled - whether its inside picks it: true when it has a fill (or a label), as for shapes
 */
export function polygonHits(el: PathElement, p: Point, tolerance = 6, filled = false): boolean {
	const q = rotate(p, center(el), -(el.angle ?? 0))
	const points = absolutePoints(el)
	if (!points.length) return false
	const reach = tolerance + (el.strokeWidth ?? 2) / 2
	for (let i = 0; i < points.length; i++) if (distanceToSegment(q, points[i], points[(i + 1) % points.length]) <= reach) return true
	return filled && insidePolygon(q, points)
}
