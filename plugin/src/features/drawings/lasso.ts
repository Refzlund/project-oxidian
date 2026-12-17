import { center, rotate, type Point } from './geometry'
import { drawnPoints, type SelectMode } from './marquee'
import { isBox, isComment, isPath, type DrawingElement } from './model'

/*
	──────────────────────────────
	          The lasso
	──────────────────────────────
	What a freehand selection (the pointer's path, closed from its last point back to its first) selects.
	Inside means inside by the even-odd rule, so a lasso that loops over itself leaves the overlap out, as
	a filled path would draw it.

	→ An element is judged by its outline: a box's four turned corners (a diamond's four tips, points round
	  an ellipse), a line's or stroke's points as drawn. So an element sitting in a concave lasso's notch,
	  between two of its arms, is outside it.
	→ `touch` also counts an outline crossing the lasso's edges, so a long line the lasso cuts across is
	  selected though none of its points is inside.
	→ GOTCHA: a lasso drawn wholly INSIDE a big shape doesn't touch it (no corner inside, no edge crossing).
	  That's on purpose: a loop drawn within a shape, round what sits on it, means what sits on it.
	→ Frames always need `contain` (as with the selection box: a lasso round what's in a frame crosses it),
	  and comment pins are never selected.
*/

/** How many points stand for an ellipse's outline: enough that one bulging past a lasso's edge is caught. */
const ellipseSamples = 32

/**
 * An element's outline as drawn, in drawing coordinates, with whether its last point joins its first.
 * Boxes are closed: their turned corners (a diamond's tips, points round an ellipse). Lines and strokes
 * are their drawn points, open unless the line is closed.
 */
/** The box around some points. */
function boundsOfPoints(points: readonly Point[]): { x0: number; y0: number; x1: number; y1: number } {
	let x0 = Infinity
	let y0 = Infinity
	let x1 = -Infinity
	let y1 = -Infinity
	for (const p of points) {
		x0 = Math.min(x0, p.x)
		y0 = Math.min(y0, p.y)
		x1 = Math.max(x1, p.x)
		y1 = Math.max(y1, p.y)
	}
	return { x0, y0, x1, y1 }
}

/** Whether two boxes touch or overlap. */
const boxesMeet = (a: ReturnType<typeof boundsOfPoints>, b: ReturnType<typeof boundsOfPoints>) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1

function outlineOf(el: DrawingElement): { points: Point[]; closed: boolean } {
	if (!isBox(el)) return { points: drawnPoints(el), closed: isPath(el) && el.closed === true }
	const c = center(el)
	const angle = el.angle ?? 0
	const { x, y, w, h } = el
	let local: Point[]
	if (el.type === 'ellipse') {
		// (An ellipse cut to an arc is judged by its whole ellipse: a little generous, never missing it.)
		local = Array.from({ length: ellipseSamples }, (_, i) => {
			const a = (i / ellipseSamples) * Math.PI * 2
			return { x: c.x + (w / 2) * Math.cos(a), y: c.y + (h / 2) * Math.sin(a) }
		})
	} else if (el.type === 'diamond') {
		local = [
			{ x: c.x, y },
			{ x: x + w, y: c.y },
			{ x: c.x, y: y + h },
			{ x, y: c.y }
		]
	} else {
		local = [
			{ x, y },
			{ x: x + w, y },
			{ x: x + w, y: y + h },
			{ x, y: y + h }
		]
	}
	return { points: local.map((p) => rotate(p, c, angle)), closed: true }
}

/**
 * Whether `p` is inside the polygon by the even-odd rule (a ray to the right crosses its edges an odd
 * number of times). The polygon is closed from its last point back to its first.
 * @param polygon - its corners in order; fewer than three encloses nothing
 */
export function insidePolygon(polygon: readonly Point[], p: Point): boolean {
	if (polygon.length < 3) return false
	let inside = false
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const a = polygon[i]
		const b = polygon[j]
		// (Half-open on y, so a ray through a corner shared by two edges counts it once.)
		if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
	}
	return inside
}

/** Which side of the line through `a` and `b` the point `c` is on: positive, negative, or 0 on it. */
const side = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)

/** Whether `p`, known to be on the line through `a` and `b`, lies between them. */
const between = (a: Point, b: Point, p: Point) =>
	Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x) && Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y)

/** Whether the segments `a`–`b` and `c`–`d` meet, touching at an end or lying along each other included. */
function segmentsMeet(a: Point, b: Point, c: Point, d: Point): boolean {
	const d1 = side(c, d, a)
	const d2 = side(c, d, b)
	const d3 = side(a, b, c)
	const d4 = side(a, b, d)
	if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true
	return (d1 === 0 && between(c, d, a)) || (d2 === 0 && between(c, d, b)) || (d3 === 0 && between(a, b, c)) || (d4 === 0 && between(a, b, d))
}

/** The segments of a run of points: each to the next, and the last back to the first when `closed`. */
function edgesOf(points: readonly Point[], closed: boolean): [Point, Point][] {
	const edges: [Point, Point][] = []
	for (let i = 1; i < points.length; i++) edges.push([points[i - 1], points[i]])
	if (closed && points.length > 2) edges.push([points[points.length - 1], points[0]])
	return edges
}

/**
 * Whether a lasso selects `el`.
 * @param lasso - the pointer's path in drawing coordinates, closed from its last point back to its first;
 *   fewer than three points selects nothing
 * @param el - the element as the canvas shows it (routed, laid out)
 * @param mode - `contain` needs every point of its outline inside; `touch` any of them, or its outline
 *   crossing the lasso. Frames always need `contain`.
 */
export function lassoSelects(lasso: readonly Point[], el: DrawingElement, mode: SelectMode): boolean {
	if (isComment(el) || lasso.length < 3) return false
	const outline = outlineOf(el)
	if (!outline.points.length) return false
	// (Bounds first: a lasso far from an element can't take it, and the point and edge tests below are slow
	// for a long lasso over many pen strokes.)
	if (!boxesMeet(boundsOfPoints(lasso), boundsOfPoints(outline.points))) return false
	if (mode === 'contain' || el.type === 'frame') return outline.points.every((p) => insidePolygon(lasso, p))
	if (outline.points.some((p) => insidePolygon(lasso, p))) return true
	const lassoEdges = edgesOf(lasso, true)
	return edgesOf(outline.points, outline.closed).some(([a, b]) => lassoEdges.some(([c, d]) => segmentsMeet(a, b, c, d)))
}

/**
 * The lasso's points with those closer than `minStep` to the last one kept dropped, so a slow drag
 * doesn't pile up points every test then walks. The first point is always kept.
 * @param points - the pointer's path as it came in
 * @param minStep - the shortest step kept, in drawing units (divide screen pixels by the zoom); 0 or less
 *   keeps every point
 * @returns a new array; `points` is left as it was
 */
export function simplifyLasso(points: readonly Point[], minStep: number): Point[] {
	const kept: Point[] = []
	for (const p of points) {
		const last = kept[kept.length - 1]
		if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= minStep) kept.push(p)
	}
	return kept
}
