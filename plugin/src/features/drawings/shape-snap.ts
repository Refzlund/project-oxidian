import { distanceToSegment, type Point } from './geometry'
import { cornersOf, inkPoint, type InkPoint } from './ink'

/*
	Hold to make a shape: a pen stroke held still at its end becomes the shape it looks like (a straight
	line, a bent line, a triangle, a rectangle or square, any polygon, a regular N-gon, an ellipse or a
	circle). It stays a pen stroke, in the pen's colour, size and look; only its points change.

	→ Shapes keep the angles they were drawn with. Only what was nearly exact is made exact: a corner
	  within a few degrees of square, sides nearly equal, an edge nearly level.
	→ Pure: the drawing view times the hold and shows the shape (`Drawing.svelte`).
*/

/** What a held stroke was taken for. */
export type ShapeKind = 'line' | 'polyline' | 'triangle' | 'rectangle' | 'square' | 'polygon' | 'regular' | 'ellipse' | 'circle'

/** A recognised shape, as the points of the stroke that draws it. */
export interface SnappedShape {
	kind: ShapeKind
	/** In the stroke's units, corners marked (`ink.ts`); closed shapes end where they start. */
	points: InkPoint[]
}

const degrees = (radians: number) => (radians * 180) / Math.PI
const radians = (deg: number) => (deg * Math.PI) / 180

/**
 * The smallest stroke taken for a shape, corner to corner on screen in pixels (about 1.5 cm on a phone). Handwriting is
 * smaller, and its letters are shapes: an "o" is an ellipse, an "l" a line. Someone writing slowly rests the pen at the
 * end of one, and must get back the letter they wrote.
 */
const smallestShape = 80
/** The same for a highlighter, which isn't written with: one held over a short word is meant to be straight. */
const smallestMark = 16

/**
 * The shape a stroke was meant to be, or null when it isn't clearly one (a squiggle stays a squiggle).
 *
 * @param raw - The stroke's points as drawn, in drawing units (x, y, width).
 * @param zoom - Screen pixels per drawing unit: how small is "too small to be a shape" is felt on screen.
 * @param written - Whether the tool is one people write with, so a small stroke may be a letter.
 */
export function recognizeShape(raw: readonly (readonly number[])[], zoom = 1, written = true): SnappedShape | null {
	const pts: Point[] = []
	for (const p of raw) if (!pts.length || pts[pts.length - 1].x !== p[0] || pts[pts.length - 1].y !== p[1]) pts.push({ x: p[0], y: p[1] })
	if (pts.length < 4) return null
	const xs = pts.map((p) => p.x)
	const ys = pts.map((p) => p.y)
	const size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
	if (size * zoom < (written ? smallestShape : smallestMark)) return null
	const width = median(raw.map((p) => p[2] ?? 0.5))

	const gap = Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y)
	const enclosed = Math.abs(area(pts)) > 0.04 * size * size
	const shape = gap < Math.max(0.2 * size, 12 / zoom) && enclosed ? closedShape(pts, size, zoom) : openShape(pts, size, zoom)
	if (!shape) return null
	return { kind: shape.kind, points: shape.points.map((p, i) => inkPoint(p.x, p.y, width, shape.corners[i] ? 1 : 0)) }
}

/** A shape's points before they're stroke points: where, and which are corners. */
interface Outline {
	kind: ShapeKind
	points: Point[]
	corners: boolean[]
}

/*
	──────────────────────────────
	         Open strokes
	──────────────────────────────
*/

/** A straight line, or a line of straight pieces, or null. */
function openShape(pts: Point[], size: number, zoom: number): Outline | null {
	const first = pts[0]
	const last = pts[pts.length - 1]
	const chord = Math.hypot(last.x - first.x, last.y - first.y)
	if (chord > 0 && straight(pts, first, last, zoom)) {
		const end = levelled(first, last)
		return { kind: 'line', points: [first, end], corners: [true, true] }
	}

	const marks = cornersOf(asArrays(pts), reachFor(size, zoom), 35)
	const at = [0, ...marks.flatMap((m, i) => (m ? [i] : [])), pts.length - 1]
	if (at.length > 9) return null
	for (let k = 1; k < at.length; k++) if (!straight(pts.slice(at[k - 1], at[k] + 1), pts[at[k - 1]], pts[at[k]], zoom)) return null
	// Each piece levelled from where the last one ended, so the pieces stay joined.
	const points = [pts[0]]
	for (let k = 1; k < at.length; k++) points.push(levelled(points[k - 1], pts[at[k]]))
	return { kind: 'polyline', points, corners: points.map(() => true) }
}

/** Whether the points stay close to the straight line from `a` to `b`. */
function straight(pts: Point[], a: Point, b: Point, zoom: number): boolean {
	const length = Math.hypot(b.x - a.x, b.y - a.y)
	const allowed = Math.max(0.06 * length, 3 / zoom)
	return pts.every((p) => distanceToSegment(p, a, b) <= allowed)
}

/** `to`, moved so the line from `from` is exactly level, upright or diagonal when it's within 5° of one. */
function levelled(from: Point, to: Point): Point {
	const length = Math.hypot(to.x - from.x, to.y - from.y)
	const angle = degrees(Math.atan2(to.y - from.y, to.x - from.x))
	const nearest = Math.round(angle / 45) * 45
	if (Math.abs(angle - nearest) > 5) return to
	return { x: from.x + Math.cos(radians(nearest)) * length, y: from.y + Math.sin(radians(nearest)) * length }
}

/*
	──────────────────────────────
	        Closed strokes
	──────────────────────────────
	Corners decide between a polygon and an ellipse: a drawn circle turns gently everywhere, a drawn
	square turns sharply four times. Corners are looked for round the loop, so one where the stroke
	started (where people often start a square) counts too.
*/

/** A polygon or an ellipse, or null. */
function closedShape(pts: Point[], size: number, zoom: number): Outline | null {
	const n = pts.length
	const thrice = asArrays([...pts, ...pts, ...pts])
	const marks = cornersOf(thrice, reachFor(size, zoom), 35).slice(n, 2 * n)
	const vertices = pts.filter((_, i) => marks[i])
	if (vertices.length >= 3 && vertices.length <= 12 && meanDistance(pts, vertices) < 0.035 * size) return polygon(vertices)
	return ellipse(pts, size)
}

/** How far to look either side of a point for a corner: a share of the shape, at least a few screen pixels. */
const reachFor = (size: number, zoom: number) => Math.max(0.08 * size, 6 / zoom)

/** The shape the corners make: a rectangle or square, a regular polygon, or the polygon as drawn (levelled). */
function polygon(vertices: Point[]): Outline {
	const k = vertices.length
	const angles = vertices.map((v, i) => interiorAngle(vertices[(i - 1 + k) % k], v, vertices[(i + 1) % k]))
	const regularAngle = ((k - 2) * 180) / k

	let points: Point[]
	let kind: ShapeKind
	if (k === 4 && angles.every((a) => Math.abs(a - 90) < 14)) {
		const fitted = rectangle(vertices)
		points = fitted.points
		kind = fitted.square ? 'square' : 'rectangle'
	} else if (isRegular(vertices, angles, regularAngle, k === 3 ? 7 : 15)) {
		points = regular(vertices)
		kind = 'regular'
	} else {
		points = levelPolygon(vertices)
		kind = k === 3 ? 'triangle' : 'polygon'
	}
	return { kind, points: [...points, points[0]], corners: [...points.map(() => true), true] }
}

/** Sides of about one length and angles of about one size (`tolerance` degrees either way). */
function isRegular(vertices: Point[], angles: number[], regularAngle: number, tolerance: number): boolean {
	const sides = vertices.map((v, i) => Math.hypot(vertices[(i + 1) % vertices.length].x - v.x, vertices[(i + 1) % vertices.length].y - v.y))
	const mean = sides.reduce((a, b) => a + b, 0) / sides.length
	const spread = Math.sqrt(sides.reduce((a, s) => a + (s - mean) ** 2, 0) / sides.length) / mean
	return spread < (vertices.length === 3 ? 0.08 : 0.2) && angles.every((a) => Math.abs(a - regularAngle) < tolerance)
}

/** A rectangle fitted to four corners: turned as the drawing was, level when it's within 7° of level. */
function rectangle(vertices: Point[]): { points: Point[]; square: boolean } {
	// The sides' common direction, folded to a quarter turn (each side counts, whichever way it goes).
	let c = 0
	let s = 0
	vertices.forEach((v, i) => {
		const next = vertices[(i + 1) % 4]
		const a = 4 * Math.atan2(next.y - v.y, next.x - v.x)
		c += Math.cos(a)
		s += Math.sin(a)
	})
	let turn = Math.atan2(s, c) / 4
	if (Math.abs(degrees(turn)) < 7) turn = 0
	const centre = centroid(vertices)
	const local = vertices.map((v) => rotate(v, centre, -turn))
	const sortedX = local.map((p) => p.x).sort((a, b) => a - b)
	const sortedY = local.map((p) => p.y).sort((a, b) => a - b)
	let left = (sortedX[0] + sortedX[1]) / 2
	let right = (sortedX[2] + sortedX[3]) / 2
	let top = (sortedY[0] + sortedY[1]) / 2
	let bottom = (sortedY[2] + sortedY[3]) / 2
	const w = right - left
	const h = bottom - top
	const square = Math.abs(w - h) < 0.12 * Math.max(w, h)
	if (square) {
		const side = (w + h) / 2
		const mx = (left + right) / 2
		const my = (top + bottom) / 2
		left = mx - side / 2
		right = mx + side / 2
		top = my - side / 2
		bottom = my + side / 2
	}
	const corners = [
		{ x: left, y: top },
		{ x: right, y: top },
		{ x: right, y: bottom },
		{ x: left, y: bottom }
	]
	return { points: corners.map((p) => rotate(p, centre, turn)), square }
}

/** A regular polygon through the corners' middle, turned as drawn; upright or flat-bottomed when within 6° of it. */
function regular(vertices: Point[]): Point[] {
	const k = vertices.length
	const centre = centroid(vertices)
	const radius = vertices.reduce((a, v) => a + Math.hypot(v.x - centre.x, v.y - centre.y), 0) / k
	// Which way round they were drawn.
	const way = area(vertices) >= 0 ? 1 : -1
	const step = (2 * Math.PI) / k
	let c = 0
	let s = 0
	vertices.forEach((v, i) => {
		const a = Math.atan2(v.y - centre.y, v.x - centre.x) - way * i * step
		c += Math.cos(a)
		s += Math.sin(a)
	})
	let start = Math.atan2(s, c)
	// A corner straight up (or, the same set of turns, a flat bottom) when nearly so.
	const unit = Math.PI / k
	const fromUp = start + Math.PI / 2
	const snapped = Math.round(fromUp / unit) * unit
	if (Math.abs(degrees(fromUp - snapped)) < 6) start = snapped - Math.PI / 2
	return vertices.map((_, i) => ({ x: centre.x + radius * Math.cos(start + way * i * step), y: centre.y + radius * Math.sin(start + way * i * step) }))
}

/** The polygon as drawn, turned a little so its most nearly level or upright side is exactly so (within 6°). */
function levelPolygon(vertices: Point[]): Point[] {
	let best = Infinity
	vertices.forEach((v, i) => {
		const next = vertices[(i + 1) % vertices.length]
		const angle = degrees(Math.atan2(next.y - v.y, next.x - v.x))
		const off = angle - Math.round(angle / 90) * 90
		if (Math.abs(off) < Math.abs(best)) best = off
	})
	if (Math.abs(best) >= 6) return vertices
	const centre = centroid(vertices)
	return vertices.map((v) => rotate(v, centre, -radians(best)))
}

/** An ellipse fitted to the loop (a circle when its axes are within a tenth), or null when the loop isn't round. */
function ellipse(pts: Point[], size: number): Outline | null {
	const loop = resample(pts, 64)
	const centre = centroid(loop)
	let xx = 0
	let yy = 0
	let xy = 0
	for (const p of loop) {
		xx += (p.x - centre.x) ** 2
		yy += (p.y - centre.y) ** 2
		xy += (p.x - centre.x) * (p.y - centre.y)
	}
	xx /= loop.length
	yy /= loop.length
	xy /= loop.length
	let turn = 0.5 * Math.atan2(2 * xy, xx - yy)
	const along = (p: Point) => (p.x - centre.x) * Math.cos(turn) + (p.y - centre.y) * Math.sin(turn)
	const across = (p: Point) => -(p.x - centre.x) * Math.sin(turn) + (p.y - centre.y) * Math.cos(turn)
	// Points spread evenly round an ellipse have a spread of half its radius squared along each axis.
	const a0 = Math.sqrt(2 * loop.reduce((t, p) => t + along(p) ** 2, 0) / loop.length)
	const b0 = Math.sqrt(2 * loop.reduce((t, p) => t + across(p) ** 2, 0) / loop.length)
	if (a0 < 0.05 * size || b0 < 0.05 * size) return null
	const reach = loop.map((p) => Math.hypot(along(p) / a0, across(p) / b0))
	const mean = reach.reduce((t, r) => t + r, 0) / reach.length
	const misfit = reach.reduce((t, r) => t + Math.abs(r / mean - 1), 0) / reach.length
	if (misfit > 0.09) return null

	let a = a0 * mean
	let b = b0 * mean
	const circle = Math.abs(a - b) < 0.1 * Math.max(a, b)
	if (circle) {
		a = b = (a + b) / 2
		turn = 0
	} else {
		// Level or upright when within 8° of it.
		const off = degrees(turn) - Math.round(degrees(turn) / 90) * 90
		if (Math.abs(off) < 8) turn -= radians(off)
	}
	const points = Array.from({ length: 73 }, (_, i) => {
		const t = (i / 72) * 2 * Math.PI
		const x = a * Math.cos(t)
		const y = b * Math.sin(t)
		return { x: centre.x + x * Math.cos(turn) - y * Math.sin(turn), y: centre.y + x * Math.sin(turn) + y * Math.cos(turn) }
	})
	return { kind: circle ? 'circle' : 'ellipse', points, corners: points.map(() => false) }
}

/*
	──────────────────────────────
	          Geometry
	──────────────────────────────
*/

const asArrays = (pts: Point[]) => pts.map((p) => [p.x, p.y])

/** Twice the signed area (positive when the points go clockwise on screen, y pointing down). */
function area(pts: Point[]): number {
	let sum = 0
	for (let i = 0; i < pts.length; i++) {
		const a = pts[i]
		const b = pts[(i + 1) % pts.length]
		sum += a.x * b.y - b.x * a.y
	}
	return sum / 2
}

function centroid(pts: Point[]): Point {
	return { x: pts.reduce((t, p) => t + p.x, 0) / pts.length, y: pts.reduce((t, p) => t + p.y, 0) / pts.length }
}

function rotate(p: Point, about: Point, angle: number): Point {
	const dx = p.x - about.x
	const dy = p.y - about.y
	return { x: about.x + dx * Math.cos(angle) - dy * Math.sin(angle), y: about.y + dx * Math.sin(angle) + dy * Math.cos(angle) }
}

/** The angle inside the polygon at `b`, in degrees (assuming it isn't bent inwards there). */
function interiorAngle(a: Point, b: Point, c: Point): number {
	const u = Math.atan2(a.y - b.y, a.x - b.x)
	const v = Math.atan2(c.y - b.y, c.x - b.x)
	const d = Math.abs(degrees(u - v)) % 360
	return d > 180 ? 360 - d : d
}

/** How far the points are, on average, from the closed polygon through `vertices`. */
function meanDistance(pts: Point[], vertices: Point[]): number {
	const k = vertices.length
	let total = 0
	for (const p of pts) {
		let nearest = Infinity
		for (let i = 0; i < k; i++) nearest = Math.min(nearest, distanceToSegment(p, vertices[i], vertices[(i + 1) % k]))
		total += nearest
	}
	return total / pts.length
}

/** `count` points spread evenly round the closed loop. */
function resample(pts: Point[], count: number): Point[] {
	const loop = [...pts, pts[0]]
	const along = [0]
	for (let i = 1; i < loop.length; i++) along.push(along[i - 1] + Math.hypot(loop[i].x - loop[i - 1].x, loop[i].y - loop[i - 1].y))
	const total = along[along.length - 1]
	const out: Point[] = []
	let j = 1
	for (let k = 0; k < count; k++) {
		const at = (k / count) * total
		while (j < loop.length - 1 && along[j] < at) j++
		const span = along[j] - along[j - 1] || 1
		const t = (at - along[j - 1]) / span
		out.push({ x: loop[j - 1].x + (loop[j].x - loop[j - 1].x) * t, y: loop[j - 1].y + (loop[j].y - loop[j - 1].y) * t })
	}
	return out
}

function median(values: number[]): number {
	if (!values.length) return 0.5
	const sorted = [...values].sort((a, b) => a - b)
	return sorted[Math.floor(sorted.length / 2)]
}

/*
	──────────────────────────────
	  Sizing a shape after it forms
	──────────────────────────────
	Once a held stroke has become a shape, the pen can keep moving to size and turn it before lifting.
	A line keeps its start and its other end goes where the pen goes, still straight. Other shapes grow,
	shrink and turn about their start (open ones) or their middle (closed ones), as the pen moves
	nearer or further, and round.
*/

/** Whether a shape is a closed outline (it ends where it starts). */
const isClosed = (shape: SnappedShape) => !['line', 'polyline'].includes(shape.kind)

/**
 * The shape's points after the pen moved from `from` (where it was when the shape formed) to `to`.
 * Turns of under 5° are left out, so only meaning to turn it turns it; a line stays level, upright or
 * diagonal when within 5° of one.
 */
export function adjustShape(shape: SnappedShape, from: Point, to: Point): InkPoint[] {
	const at = shape.points.map((p) => ({ x: p[0], y: p[1] }))
	const keep = (moved: Point[]) => moved.map((p, i) => inkPoint(p.x, p.y, shape.points[i][2], shape.points[i][3]))
	if (shape.kind === 'line') return keep([at[0], levelled(at[0], to)])

	const anchor = isClosed(shape) ? centroid(at.slice(0, -1)) : at[0]
	const before = { x: from.x - anchor.x, y: from.y - anchor.y }
	const after = { x: to.x - anchor.x, y: to.y - anchor.y }
	const reach = Math.hypot(before.x, before.y)
	// (Too near the anchor to tell a size or a turn from.)
	if (reach < 1e-6 || Math.hypot(after.x, after.y) < 1e-6) return shape.points.map((p) => [...p] as InkPoint)
	const grow = Math.hypot(after.x, after.y) / reach
	let turn = Math.atan2(after.y, after.x) - Math.atan2(before.y, before.x)
	turn = Math.atan2(Math.sin(turn), Math.cos(turn))
	if (Math.abs(degrees(turn)) < 5) turn = 0
	return keep(at.map((p) => rotate({ x: anchor.x + (p.x - anchor.x) * grow, y: anchor.y + (p.y - anchor.y) * grow }, anchor, turn)))
}
