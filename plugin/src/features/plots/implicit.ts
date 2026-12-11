/*
	──────────────────────────────
	  Implicit curves and regions
	──────────────────────────────
	Draws `$x^2 + $y^2 = 4` (the points where two sides are equal) and shades `$x^2 + $y^2 <= 4` or
	`y < SIN($x)` (the points where a comparison holds), by MARCHING SQUARES: the difference of the two sides
	is sampled on a grid over the part of the plane shown, and each grid cell is cut where that difference
	changes sign, by straight-line interpolation along the cell's edges.

	→ KEY: work is bounded by the grid: at most `maxGridCells` cells for all a plot's implicit curves and
	  regions together (`gridSize`), one evaluation per grid corner and one per crossing found.
	→ KEY: a sign change is believed only where the difference is (nearly) 0 at the interpolated point. At a
	  pole (`TAN($x) = $y`) the sign flips across the asymptote but the value there is huge, so no false
	  segment is drawn along it.
	→ NOTE: a cell whose four corners don't all have a value is left out (the curve isn't defined there), and
	  a saddle cell (two opposite corners on each side) is split by its centre's sign.
*/

import type { PlanePoint } from './sampling'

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

/** Samples `g` at every corner of a `cols × rows` grid over `x` × `y`. */
export function sampleGrid(g: PlaneFunction, x: readonly [number, number], y: readonly [number, number], cols: number, rows: number): Grid {
	const values = new Float64Array((cols + 1) * (rows + 1))
	for (let j = 0; j <= rows; j++) {
		const py = y[0] + ((y[1] - y[0]) * j) / rows
		for (let i = 0; i <= cols; i++) {
			const v = g(x[0] + ((x[1] - x[0]) * i) / cols, py)
			// (A corner exactly on the curve counts as just above it: else the cells around it each cut it off
			// with a segment of no length, and the curve falls apart into loops there.)
			values[j * (cols + 1) + i] = v === 0 ? Number.MIN_VALUE : v !== null && Number.isFinite(v) ? v : Number.NaN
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

/** Where `g` is 0 along the edge from `a` to `b` (opposite signs), by straight-line interpolation. */
function crossing(a: { p: PlanePoint; v: number }, b: { p: PlanePoint; v: number }): PlanePoint {
	const t = a.v / (a.v - b.v)
	return { x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t }
}

/**
 * Whether a crossing is real: `g` must be near 0 there, not merely change sign (a pole changes sign too).
 * @param scale - the smaller of the two corner values' sizes: at a real crossing `g` is nearer 0 than
 *   either corner; beside a pole, the interpolated point lands on the small side but `g` there isn't smaller
 */
function isRealCrossing(g: PlaneFunction, p: PlanePoint, scale: number): boolean {
	const v = g(p.x, p.y)
	return v !== null && Number.isFinite(v) && Math.abs(v) <= scale * 0.5
}

/**
 * The curve where `g` is 0, as straight segments, one or two per grid cell it passes through.
 * @param g - checked again at each crossing (see the section note)
 * @returns segments as pairs of points in the plane
 */
export function contourSegments(g: PlaneFunction, grid: Grid): [PlanePoint, PlanePoint][] {
	const segments: [PlanePoint, PlanePoint][] = []
	for (let j = 0; j < grid.rows; j++) {
		for (let i = 0; i < grid.cols; i++) {
			const corners = cellCorners(grid, i, j)
			if (corners.some((c) => Number.isNaN(c.v))) continue
			// The edges (0-1, 1-2, 2-3, 3-0) where the sign changes, each with its crossing.
			const cuts: PlanePoint[] = []
			for (let e = 0; e < 4; e++) {
				const a = corners[e]
				const b = corners[(e + 1) % 4]
				if (a.v > 0 === b.v > 0) continue
				const p = crossing(a, b)
				if (isRealCrossing(g, p, Math.min(Math.abs(a.v), Math.abs(b.v)))) cuts.push(p)
			}
			if (cuts.length === 2) segments.push([cuts[0], cuts[1]])
			else if (cuts.length === 4) {
				// A saddle: the centre's side decides which corners the two segments cut off.
				const centre = corners.reduce((sum, c) => sum + c.v, 0) / 4
				const insideFirst = corners[0].v > 0 === centre > 0
				segments.push(insideFirst ? [cuts[0], cuts[1]] : [cuts[0], cuts[3]], insideFirst ? [cuts[2], cuts[3]] : [cuts[1], cuts[2]])
			}
		}
	}
	return segments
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
 * Joins segments that meet end to end into longer lines, so a dashed edge dashes along the whole curve
 * (a dash pattern starts again at every separate segment) and the path is shorter.
 * @param segments - from `contourSegments`; two cells' segments meet at the crossing on their shared edge
 * @returns the lines, each as its points in order
 */
export function joinSegments(segments: readonly (readonly [PlanePoint, PlanePoint])[]): PlanePoint[][] {
	// (A crossing is worked out once from each side of its edge: equal up to rounding, so ends are matched
	// to a billionth of the lines' extent. Not to significant digits: near 0 those tell noise apart.)
	const extent = Math.max(1e-300, ...segments.flat().map((p) => Math.max(Math.abs(p.x), Math.abs(p.y))))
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
