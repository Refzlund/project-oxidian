/*
	──────────────────────────────
	  Implicit curves and regions
	──────────────────────────────
	Draws `$x^2 + $y^2 = 4` (the points where two sides are equal) and shades `$x^2 + $y^2 <= 4` or
	`y < SIN($x)` (the points where a comparison holds), by MARCHING SQUARES: the difference of the two sides
	is sampled on a grid over the part of the plane shown, and each grid cell is cut where that difference
	changes sign, by straight-line interpolation along the cell's edges.

	→ KEY: work is bounded by the grid: at most `maxGridCells` cells for all a plot's implicit curves and
	  regions together (`gridSize`), one evaluation per grid corner and a few per crossing found. A slow
	  difference (one reading spreadsheet cells) gets a coarser grid (`affordableGrid`), and once the
	  drawing's time is up a crossing is placed by the straight line alone (`work-limit.ts`).
	→ KEY: a sign change is believed only where the difference really is (nearly) 0 on the edge (`edgeRoot`:
	  the straight-line guess, else halving the edge). At a pole (`TAN($x) = $y`) the sign flips across the
	  asymptote but the value there is huge, so no false segment is drawn along it.
	→ KEY: regions compare the TRUE values (`MAX($x, 0) <= 0` holds where it is exactly 0); only the contour
	  counts a corner of exactly 0 as just above it. A saddle cell is joined the same way in both (`saddleJoins`).
	→ NOTE: a cell whose four corners don't all have a value is left out (the curve isn't defined there), and
	  a saddle cell (two opposite corners on each side) is split by its centre's sign.
*/

import type { PlanePoint } from './sampling'
import type { WorkLimit } from './work-limit'

/** A function of a point of the plane, `null` where it isn't defined. */
export type PlaneFunction = (x: number, y: number) => number | null

/** How two sides are compared: `=` draws where they're equal, the others shade where the comparison holds. */
export type Relation = '=' | '<' | '<=' | '>' | '>='

/** The most grid cells all a plot's implicit curves and regions get together. */
export const maxGridCells = 48_000

/** How far apart grid lines are, at most, in px: finer than this is wasted on screen. */
const minCellPx = 3

/** A sampled grid: the function's value at each corner, `NaN` where it has none. */
export interface Grid {
	x: readonly [number, number]
	y: readonly [number, number]
	cols: number
	rows: number
	/** `(cols + 1) × (rows + 1)` values, row by row from the bottom (`y[0]`). */
	values: Float64Array
}

/**
 * How many cells across and up a grid gets: about one per `minCellPx` px, scaled down so that `count`
 * grids together stay within `maxGridCells`.
 * @param width - the plot's size in px
 * @param count - how many implicit curves and regions share the budget
 */
export function gridSize(width: number, height: number, count: number): { cols: number; rows: number } {
	let cols = Math.max(2, Math.ceil(width / minCellPx))
	let rows = Math.max(2, Math.ceil(height / minCellPx))
	const allowed = maxGridCells / Math.max(1, count)
	if (cols * rows > allowed) {
		const shrink = Math.sqrt(allowed / (cols * rows))
		cols = Math.max(2, Math.floor(cols * shrink))
		rows = Math.max(2, Math.floor(rows * shrink))
	}
	return { cols, rows }
}

/**
 * A grid no finer than `limit` leaves time for: `cols × rows` when it does, else fewer cells of the same
 * shape (at least 4 × 4), with `limit.coarser` set. The cost of one evaluation is measured on rows of
 * the grid first: the faster of two, after a few untimed points (the first calls of a new function, and
 * a pause to collect garbage, are many times slower than the rest). A slow function is timed on part of
 * one row only, so measuring takes at most a tenth of the time left.
 * @param share - the part of the time left this grid may use (1 / the grids still to sample)
 */
export function affordableGrid(g: PlaneFunction, x: readonly [number, number], y: readonly [number, number], size: { cols: number; rows: number }, limit: WorkLimit, share: number): { cols: number; rows: number } {
	const probes = size.cols + 1
	for (let i = 0; i < 8; i++) g(x[0] + ((x[1] - x[0]) * i) / 8, y[0])
	const measuring = limit.left() / 10
	/** The time one evaluation took along the row a part `at` of the way up, and whether the row was cut short. */
	const row = (at: number) => {
		const py = y[0] + (y[1] - y[0]) * at
		const started = limit.now()
		let count = 0
		while (count < probes && limit.now() - started < measuring) g(x[0] + ((x[1] - x[0]) * count++) / size.cols, py)
		return { each: (limit.now() - started) / Math.max(1, count), short: count < probes }
	}
	const first = row(1 / 3)
	// (A row too slow to finish is no pause: no need for a second.)
	const perEvaluation = first.short ? first.each : Math.min(first.each, row(2 / 3).each)
	const corners = (size.cols + 1) * (size.rows + 1)
	// (Refining the crossings costs a few evaluations each: allow a quarter more than the corners.)
	const affordable = perEvaluation > 0 ? (limit.left() * share) / (1.25 * perEvaluation) : Infinity
	if (corners <= affordable) return size
	limit.coarser = true
	const scale = Math.sqrt(affordable / corners)
	return { cols: Math.max(4, Math.floor(size.cols * scale)), rows: Math.max(4, Math.floor(size.rows * scale)) }
}

/** Samples `g` at every corner of a `cols × rows` grid over `x` × `y`. */
export function sampleGrid(g: PlaneFunction, x: readonly [number, number], y: readonly [number, number], cols: number, rows: number): Grid {
	const values = new Float64Array((cols + 1) * (rows + 1))
	for (let j = 0; j <= rows; j++) {
		const py = y[0] + ((y[1] - y[0]) * j) / rows
		for (let i = 0; i <= cols; i++) {
			const v = g(x[0] + ((x[1] - x[0]) * i) / cols, py)
			values[j * (cols + 1) + i] = v !== null && Number.isFinite(v) ? v : Number.NaN
		}
	}
	return { x, y, cols, rows, values }
}

/** A cell's corners, counter-clockwise from the bottom left: their places and values. */
function cellCorners(grid: Grid, i: number, j: number): { p: PlanePoint; v: number }[] {
	const { x, y, cols, rows, values } = grid
	const at = (ci: number, cj: number) => ({
		p: { x: x[0] + ((x[1] - x[0]) * ci) / cols, y: y[0] + ((y[1] - y[0]) * cj) / rows },
		v: values[cj * (cols + 1) + ci]
	})
	return [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]
}

/** A grid corner: its place and the value there. */
type Corner = { p: PlanePoint; v: number }

/**
 * An edge's two ends in one fixed order (left to right, then bottom to top), so the two cells sharing an
 * edge work its crossing out the same way and get the same point, which `joinSegments` relies on.
 */
const ordered = (a: Corner, b: Corner): [Corner, Corner] => (b.p.x < a.p.x || (b.p.x === a.p.x && b.p.y < a.p.y) ? [b, a] : [a, b])

/** The point a fraction `t` of the way from `a` to `b`. */
const along = (a: Corner, b: Corner, t: number): PlanePoint => ({ x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t })

/** Where `g` is 0 along an edge whose ends have opposite signs, by straight-line interpolation. */
function crossing(first: Corner, second: Corner): PlanePoint {
	const [a, b] = ordered(first, second)
	return along(a, b, a.v / (a.v - b.v))
}

/** Halvings of an edge, at most, to tell a crossing the straight line misplaces from a pole. */
const edgeHalvings = 40

/**
 * Where `g` really is 0 along an edge whose ends have opposite signs, or null when it isn't anywhere (a pole:
 * `TAN($x) = $y` changes sign across its asymptote without being 0). The straight-line crossing is kept when
 * `g` is nearer 0 there than at either end; otherwise the edge is halved towards the sign change until `g`
 * is close to 0 (a real crossing the straight line misplaced, where the curve bends inside the cell) or the
 * edge is used up with `g` still large (a pole). Once `limit`'s time is up: the straight-line crossing, unchecked.
 */
function edgeRoot(g: PlaneFunction, first: Corner, second: Corner, limit: WorkLimit | undefined): PlanePoint | null {
	const [a, b] = ordered(first, second)
	const guess = crossing(a, b)
	if (limit?.spent()) {
		limit.coarser = true
		return guess
	}
	const small = Math.min(Math.abs(a.v), Math.abs(b.v))
	const atGuess = g(guess.x, guess.y)
	if (atGuess !== null && Number.isFinite(atGuess) && Math.abs(atGuess) <= small * 0.5) return guess
	const scale = Math.max(Math.abs(a.v), Math.abs(b.v))
	let lo = 0
	let hi = 1
	let low = a.v
	for (let k = 0; k < edgeHalvings; k++) {
		const t = (lo + hi) / 2
		const at = along(a, b, t)
		const v = g(at.x, at.y)
		if (v === null || !Number.isFinite(v)) return null
		if (Math.abs(v) <= scale * 1e-9) return at
		if (v > 0 === low > 0) {
			lo = t
			low = v
		} else hi = t
	}
	const at = along(a, b, (lo + hi) / 2)
	const v = g(at.x, at.y)
	return v !== null && Math.abs(v) <= scale * 1e-6 ? at : null
}

/**
 * The curve where `g` is 0, as straight segments, one or two per grid cell it passes through.
 * @param g - checked again at each crossing (see the section note)
 * @param limit - the drawing's time; absent: every crossing is checked
 * @returns segments as pairs of points in the plane
 */
export function contourSegments(g: PlaneFunction, grid: Grid, limit?: WorkLimit): [PlanePoint, PlanePoint][] {
	const segments: [PlanePoint, PlanePoint][] = []
	const tiny = Math.hypot((grid.x[1] - grid.x[0]) / grid.cols, (grid.y[1] - grid.y[0]) / grid.rows) * 1e-9
	for (let j = 0; j < grid.rows; j++) {
		for (let i = 0; i < grid.cols; i++) {
			// (A corner exactly on the curve counts as just above it, HERE only: else the cells around it each cut it
			// off with a segment of no length, and the curve falls apart into loops there. Regions use true values.)
			const corners = cellCorners(grid, i, j).map((c) => (c.v === 0 ? { p: c.p, v: Number.MIN_VALUE } : c))
			if (corners.some((c) => Number.isNaN(c.v))) continue
			// The edges (0-1, 1-2, 2-3, 3-0) where the sign changes, each with its crossing.
			const cuts: PlanePoint[] = []
			for (let e = 0; e < 4; e++) {
				const a = corners[e]
				const b = corners[(e + 1) % 4]
				if (a.v > 0 === b.v > 0) continue
				const p = edgeRoot(g, a, b, limit)
				if (p) cuts.push(p)
			}
			// (Shorter than a billionth of a cell is no segment: two cuts at the same corner, apart only by rounding.)
			const add = (a: PlanePoint, b: PlanePoint) => {
				if (Math.hypot(a.x - b.x, a.y - b.y) > tiny) segments.push([a, b])
			}
			if (cuts.length === 2) add(cuts[0], cuts[1])
			else if (cuts.length === 4) {
				// A saddle: the corners on the centre's side are joined through it (`saddleJoins`, as regions do).
				const joined = saddleJoins(corners.map((c) => c.v > 0), corners.reduce((sum, c) => sum + c.v, 0) / 4 > 0)
				if (joined[0]) {
					add(cuts[0], cuts[1])
					add(cuts[2], cuts[3])
				} else {
					add(cuts[0], cuts[3])
					add(cuts[1], cuts[2])
				}
			}
		}
	}
	return segments
}

/**
 * At a saddle cell (opposite corners alike: `side` is each corner's side, alternating), which corners are
 * joined through the middle: those on the centre's side. Contours and regions both ask this, so a region's
 * shading and its edge agree.
 * @param centreSide - the side the cell's centre (its corners' average) is on
 * @returns for each corner, whether it is joined to the opposite corner through the middle
 */
function saddleJoins(side: boolean[], centreSide: boolean): boolean[] {
	return side.map((s) => s === centreSide)
}

/** Whether a value satisfies a comparison of `g` with 0. */
const holds = (v: number, relation: Exclude<Relation, '='>) => (relation === '<' ? v < 0 : relation === '<=' ? v <= 0 : relation === '>' ? v > 0 : v >= 0)

/** A shaded region: whole runs of cells as rectangles, and the part of each boundary cell as a polygon. */
export interface Region {
	/** Rectangles of whole cells inside, a run of a row each. */
	rects: { x: number; y: number; width: number; height: number }[]
	/** The inside part of each cell the boundary crosses. */
	polygons: PlanePoint[][]
}

/**
 * The part of the grid where `g` compared with 0 holds (`g < 0` for `<`, and so on).
 * @returns the region, in the plane's units
 */
export function regionShapes(grid: Grid, relation: Exclude<Relation, '='>): Region {
	const { x, y, cols, rows } = grid
	const cellW = (x[1] - x[0]) / cols
	const cellH = (y[1] - y[0]) / rows
	const region: Region = { rects: [], polygons: [] }
	for (let j = 0; j < rows; j++) {
		let runStart = -1
		const endRun = (i: number) => {
			if (runStart >= 0) region.rects.push({ x: x[0] + runStart * cellW, y: y[0] + j * cellH, width: (i - runStart) * cellW, height: cellH })
			runStart = -1
		}
		for (let i = 0; i < cols; i++) {
			const corners = cellCorners(grid, i, j)
			if (corners.some((c) => Number.isNaN(c.v))) {
				endRun(i)
				continue
			}
			const inside = corners.map((c) => holds(c.v, relation))
			if (inside.every(Boolean)) {
				if (runStart < 0) runStart = i
				continue
			}
			endRun(i)
			if (!inside.some(Boolean)) continue
			const saddle = inside[0] === inside[2] && inside[1] === inside[3] && inside[0] !== inside[1]
			const centre = corners.reduce((sum, c) => sum + c.v, 0) / 4
			if (saddle && !saddleJoins(inside, holds(centre, relation))[inside.indexOf(true)]) {
				// The two inside corners aren't joined through the middle: a triangle at each.
				for (const k of [0, 1, 2, 3].filter((k) => inside[k])) {
					const before = corners[(k + 3) % 4]
					const after = corners[(k + 1) % 4]
					region.polygons.push([crossing(before, corners[k]), corners[k].p, crossing(corners[k], after)])
				}
				continue
			}
			// Walk the cell's outline, keeping the corners inside and the crossings between them.
			const polygon: PlanePoint[] = []
			for (let e = 0; e < 4; e++) {
				const a = corners[e]
				const b = corners[(e + 1) % 4]
				if (inside[e]) polygon.push(a.p)
				if (inside[e] !== inside[(e + 1) % 4]) polygon.push(crossing(a, b))
			}
			region.polygons.push(polygon)
		}
		endRun(cols)
	}
	return region
}

/** A region's area, in the plane's units squared (for checking it, and in tests). */
export function regionArea(region: Region): number {
	const rects = region.rects.reduce((sum, r) => sum + r.width * r.height, 0)
	const polygons = region.polygons.reduce((sum, poly) => {
		let twice = 0
		for (let k = 0; k < poly.length; k++) {
			const a = poly[k]
			const b = poly[(k + 1) % poly.length]
			twice += a.x * b.y - b.x * a.y
		}
		return sum + Math.abs(twice) / 2
	}, 0)
	return rects + polygons
}

/**
 * The largest coordinate, by size, of any segment's end (at least 1e-300).
 * → GOTCHA: a loop, never `Math.max(...points)`: spreading that many arguments throws a RangeError (in V8
 *   from about 130,000, in JavaScriptCore about 500,000), and a fine grid has that many.
 */
export function segmentsExtent(segments: readonly (readonly [PlanePoint, PlanePoint])[]): number {
	let extent = 1e-300
	for (const segment of segments) for (const p of segment) extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y))
	return extent
}

/**
 * Joins segments that meet end to end into longer lines, so a dashed edge dashes along the whole curve
 * (a dash pattern starts again at every separate segment) and the path is shorter.
 * @param segments - from `contourSegments`; two cells' segments meet at the crossing on their shared edge
 * @returns the lines, each as its points in order
 */
export function joinSegments(segments: readonly (readonly [PlanePoint, PlanePoint])[]): PlanePoint[][] {
	// (A crossing is worked out once from each side of its edge: equal up to rounding, so ends are matched
	// to a billionth of the lines' extent. Not to significant digits: near 0 those tell noise apart.)
	const extent = segmentsExtent(segments)
	const unit = extent * 1e-9
	const key = (p: PlanePoint) => `${Math.round(p.x / unit)},${Math.round(p.y / unit)}`
	const ends = new Map<string, number[]>()
	segments.forEach(([a, b], k) => {
		for (const p of [a, b]) ends.set(key(p), [...(ends.get(key(p)) ?? []), k])
	})
	const used = new Uint8Array(segments.length)
	/** The unused segment meeting `p`, other than `from`, with its far end. */
	const next = (p: PlanePoint): PlanePoint | null => {
		for (const k of ends.get(key(p)) ?? []) {
			if (used[k]) continue
			used[k] = 1
			const [a, b] = segments[k]
			return key(a) === key(p) ? b : a
		}
		return null
	}
	const lines: PlanePoint[][] = []
	segments.forEach(([a, b], k) => {
		if (used[k]) return
		used[k] = 1
		const forward: PlanePoint[] = [a, b]
		for (let p = next(b); p; p = next(p)) forward.push(p)
		const backward: PlanePoint[] = []
		for (let p = next(a); p; p = next(p)) backward.push(p)
		lines.push([...backward.reverse(), ...forward])
	})
	return lines
}
