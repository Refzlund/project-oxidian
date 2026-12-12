/*
	──────────────────────────────
	   Contours, heat maps, fields
	──────────────────────────────
	The geometry of the 2D plots of a function of the plane: a heat map's coloured cells, a contour plot's
	levels, a vector field's arrows, a slope field's dashes and the solution curves through its points.
	Pure: `plot-layout.ts` samples the functions and places what this returns.

	→ KEY: arrows and dashes are laid out in SCREEN px (a `Frame`), not in the plane: a field's look is a
	  question of pixels (one arrow every ~40 px; a dash as long whatever the axes' units), and an x axis
	  from 0 to 1000 against a y axis from 0 to 1 would otherwise draw every dash flat.
	→ KEY: colours come from one ramp (`rampColor`, after viridis): dark to light and blue to yellow, so
	  it reads in light and dark themes, in grey, and to most colour-blind readers. Values never rely on
	  colour alone: the colour bar names its ends and the tooltip gives the value.
	→ NOTE: a solution curve is integrated with fixed RK4 steps of about 2 px, forwards and backwards from its
	  point, until it leaves the view by a margin, meets a point where the slope isn't defined, has taken
	  `maxSolutionSteps` steps each way, or the drawing's time is up (it ends there, and the plot says it
	  was drawn coarser).
*/

import { ticks } from 'd3-array'
import type { Grid, PlaneFunction } from './implicit'
import { robustSpan, type PlanePoint } from './sampling'
import { affordableCount, type WorkLimit } from './work-limit'

/** The ramp's colours, evenly spaced from its low end to its high end (viridis, at nine stops). */
export const rampStops = ['#440154', '#472d7b', '#3b528b', '#2c728e', '#21918c', '#28ae80', '#5ec962', '#addc30', '#fde725'] as const

/** How many colours a heat map's cells take: neighbours of one colour merge into one rectangle. */
export const heatSteps = 48

/**
 * The ramp's colour at `t`, as `#rrggbb`.
 * @param t - from 0 (the low end) to 1 (the high end); clamped
 */
export function rampColor(t: number): string {
	const at = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (rampStops.length - 1)
	const i = Math.min(rampStops.length - 2, Math.floor(at))
	const mix = at - i
	const [a, b] = [rampStops[i], rampStops[i + 1]].map((hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)))
	return `#${a.map((c, k) => Math.round(c + (b[k] - c) * mix).toString(16).padStart(2, '0')).join('')}`
}

/**
 * The span of a grid's values worth colouring: all its finite values, except the few that run off near a
 * pole (`robustSpan`), so `1/($x^2 + $y^2)` isn't one bright point on a dark plane.
 * @returns null when the grid has no finite value
 */
export function valueSpan(values: ArrayLike<number>): [number, number] | null {
	const finite: number[] = []
	for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) finite.push(values[i])
	return finite.length ? robustSpan(finite) : null
}

/** One cell of a heat map, in the plane: a rectangle and its colour. */
export interface HeatCell {
	x: number
	y: number
	width: number
	height: number
	color: string
}

/**
 * A heat map's cells: each grid cell coloured by the average of its corners, in `heatSteps` steps of the
 * ramp over `span`, neighbours in a row with the same colour merged into one rectangle. A cell with a
 * corner where the function has no value is left out.
 */
export function heatCells(grid: Grid, span: readonly [number, number]): HeatCell[] {
	const cells: HeatCell[] = []
	const width = (grid.x[1] - grid.x[0]) / grid.cols
	const height = (grid.y[1] - grid.y[0]) / grid.rows
	const value = (i: number, j: number) => grid.values[j * (grid.cols + 1) + i]
	for (let j = 0; j < grid.rows; j++) {
		let run: { from: number; step: number } | null = null
		const close = (to: number) => {
			if (run) cells.push({ x: grid.x[0] + run.from * width, y: grid.y[0] + j * height, width: (to - run.from) * width, height, color: rampColor(run.step / (heatSteps - 1)) })
			run = null
		}
		for (let i = 0; i < grid.cols; i++) {
			const mean = (value(i, j) + value(i + 1, j) + value(i, j + 1) + value(i + 1, j + 1)) / 4
			if (!Number.isFinite(mean)) {
				close(i)
				continue
			}
			const t = (mean - span[0]) / (span[1] - span[0] || 1)
			const step = Math.round(Math.min(1, Math.max(0, t)) * (heatSteps - 1))
			if (run && (run as { step: number }).step === step) continue
			close(i)
			run = { from: i, step }
		}
		close(grid.cols)
	}
	return cells
}

/**
 * The levels a contour plot draws when the block names none: about `count` round values inside `span`
 * (never its very ends, where a level would only touch the plot's highest or lowest point).
 */
export function contourLevels(span: readonly [number, number], count = 8): number[] {
	return ticks(span[0], span[1], count).filter((v) => v > span[0] && v < span[1])
}

/** The plot's box on screen and the mapping between it and the plane. */
export interface Frame {
	/** The plot's box, px. */
	x: number
	y: number
	width: number
	height: number
	/** The plane to screen px, and back. */
	toScreen(p: PlanePoint): PlanePoint
	toPlane(p: PlanePoint): PlanePoint
}

/** How far apart a field's arrows or dashes are, px. */
export const fieldSpacing = 36

/**
 * The points of the plane a field is drawn at: the centres of `spacing` px cells over the frame.
 * @param spacing - px between them (`fieldSpacing`, or more for a field too slow to work out in time)
 */
export function fieldPoints(frame: Frame, spacing = fieldSpacing): PlanePoint[] {
	const cols = Math.max(2, Math.round(frame.width / spacing))
	const rows = Math.max(2, Math.round(frame.height / spacing))
	const points: PlanePoint[] = []
	for (let j = 0; j < rows; j++) {
		for (let i = 0; i < cols; i++) points.push(frame.toPlane({ x: frame.x + ((i + 0.5) * frame.width) / cols, y: frame.y + ((j + 0.5) * frame.height) / rows }))
	}
	return points
}

/**
 * The spacing a field's points can have in the time left: `fieldSpacing`, or wider for a field too slow
 * to work out at every point (`limit.coarser` is then set).
 * @param probe - works the field out at a point, for timing
 * @param share - the part of the time left this field may use
 */
export function affordableSpacing(probe: (p: PlanePoint) => void, frame: Frame, limit: WorkLimit | undefined, share: number): number {
	if (!limit) return fieldSpacing
	const points = fieldPoints(frame)
	const count = affordableCount((k) => probe(points[k % points.length]), points.length, limit, share)
	return count >= points.length ? fieldSpacing : fieldSpacing * Math.sqrt(points.length / count)
}

/** One arrow of a vector field: where it starts and ends on screen, and the vector it stands for. */
export interface Arrow {
	from: PlanePoint
	to: PlanePoint
	/** Where it starts in the plane, and its vector there. */
	at: PlanePoint
	vector: PlanePoint
}

/**
 * A vector field's arrows, one per field point where the vector is defined and not zero. The longest is
 * 90 % of the spacing and the others are shorter in proportion, so a field's strength reads at a glance.
 * @param vector - the arrow at a point of the plane, in the plane's units
 * @param spacing - px between arrows (`affordableSpacing`)
 */
export function vectorArrows(vector: (x: number, y: number) => PlanePoint | null, frame: Frame, spacing = fieldSpacing): Arrow[] {
	const found: { at: PlanePoint; vector: PlanePoint; screen: PlanePoint }[] = []
	for (const at of fieldPoints(frame, spacing)) {
		const v = vector(at.x, at.y)
		if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.y) || (v.x === 0 && v.y === 0)) continue
		// (Its direction on screen: the plane's units can differ between the axes.)
		const start = frame.toScreen(at)
		const end = frame.toScreen({ x: at.x + v.x, y: at.y + v.y })
		found.push({ at, vector: v, screen: { x: end.x - start.x, y: end.y - start.y } })
	}
	const longest = Math.max(0, ...found.map((f) => Math.hypot(f.screen.x, f.screen.y)))
	if (!(longest > 0) || !Number.isFinite(longest)) return []
	const scale = (spacing * 0.9) / longest
	return found.map((f) => {
		const centre = frame.toScreen(f.at)
		const half = { x: (f.screen.x * scale) / 2, y: (f.screen.y * scale) / 2 }
		return { from: { x: centre.x - half.x, y: centre.y - half.y }, to: { x: centre.x + half.x, y: centre.y + half.y }, at: f.at, vector: f.vector }
	})
}

/** An arrow as SVG path data: its line and a head of two short strokes (none on an arrow under 3 px). */
export function arrowPath(arrow: Arrow): string {
	const dx = arrow.to.x - arrow.from.x
	const dy = arrow.to.y - arrow.from.y
	const length = Math.hypot(dx, dy)
	const r = (v: number) => Math.round(v * 100) / 100
	const line = `M${r(arrow.from.x)} ${r(arrow.from.y)}L${r(arrow.to.x)} ${r(arrow.to.y)}`
	if (length < 3) return line
	const head = Math.min(6, length * 0.4)
	const [ux, uy] = [dx / length, dy / length]
	const wing = (side: number) => `M${r(arrow.to.x)} ${r(arrow.to.y)}L${r(arrow.to.x - head * (ux * 0.87 - side * uy * 0.5))} ${r(arrow.to.y - head * (uy * 0.87 + side * ux * 0.5))}`
	return line + wing(1) + wing(-1)
}

/** One dash of a slope field, on screen: a short line through a field point at the slope there. */
export interface Dash {
	from: PlanePoint
	to: PlanePoint
	/** Its point in the plane, and the slope there. */
	at: PlanePoint
	slope: number
}

/**
 * A slope field's dashes, one per field point where the slope is defined, each 60 % of the spacing long on
 * screen, centred on its point.
 * @param slope - dy/dx at a point of the plane
 * @param spacing - px between dashes (`affordableSpacing`)
 */
export function slopeDashes(slope: PlaneFunction, frame: Frame, spacing = fieldSpacing): Dash[] {
	// (Screen px per unit of the plane along each axis; y's is negative, screen y running down.)
	const origin = frame.toScreen({ x: 0, y: 0 })
	const perX = frame.toScreen({ x: 1, y: 0 }).x - origin.x
	const perY = frame.toScreen({ x: 0, y: 1 }).y - origin.y
	const dashes: Dash[] = []
	for (const at of fieldPoints(frame, spacing)) {
		const m = slope(at.x, at.y)
		if (m === null || !Number.isFinite(m)) continue
		// (The slope's direction on screen: one unit along x, and m along y.)
		const dx = perX
		const dy = m * perY
		const length = Math.hypot(dx, dy)
		if (!(length > 0) || !Number.isFinite(length)) continue
		const half = (spacing * 0.3) / length
		const centre = frame.toScreen(at)
		dashes.push({ from: { x: centre.x - dx * half, y: centre.y - dy * half }, to: { x: centre.x + dx * half, y: centre.y + dy * half }, at, slope: m })
	}
	return dashes
}

/** The most RK4 steps a solution curve takes each way from its point. */
export const maxSolutionSteps = 2000

/**
 * The solution curve of dy/dx = `slope` through `start`, as points of the plane from its left end to its
 * right end: RK4 with steps of about 2 px along x, each way from `start`, ending where it leaves `view` by
 * half its height or width, where the slope isn't defined, or after `maxSolutionSteps` steps.
 * @param view - the plane shown, x and y low to high
 * @param width - the plot's width in px, which sets the step
 * @param limit - the drawing's time; once it is up the curve ends (and `limit.coarser` is set)
 */
export function solutionCurve(slope: PlaneFunction, start: PlanePoint, view: { x: readonly [number, number]; y: readonly [number, number] }, width: number, limit?: WorkLimit): PlanePoint[] {
	const h = ((view.x[1] - view.x[0]) / Math.max(1, width)) * 2
	const marginY = (view.y[1] - view.y[0]) / 2
	const marginX = (view.x[1] - view.x[0]) / 2
	const inside = (p: PlanePoint) => p.x >= view.x[0] - marginX && p.x <= view.x[1] + marginX && p.y >= view.y[0] - marginY && p.y <= view.y[1] + marginY
	const f = (x: number, y: number) => {
		const m = slope(x, y)
		return m === null || !Number.isFinite(m) ? null : m
	}
	/** The points one way from the start (not including it), `dir` = 1 to the right, -1 to the left. */
	const walk = (dir: 1 | -1): PlanePoint[] => {
		const out: PlanePoint[] = []
		let { x, y } = start
		const step = dir * h
		for (let k = 0; k < maxSolutionSteps; k++) {
			if (limit?.spent()) {
				limit.coarser = true
				break
			}
			const k1 = f(x, y)
			const k2 = k1 === null ? null : f(x + step / 2, y + (step / 2) * k1)
			const k3 = k2 === null ? null : f(x + step / 2, y + (step / 2) * k2)
			const k4 = k3 === null ? null : f(x + step, y + step * k3)
			if (k1 === null || k2 === null || k3 === null || k4 === null) break
			y += (step / 6) * (k1 + 2 * k2 + 2 * k3 + k4)
			x += step
			const p = { x, y }
			if (!Number.isFinite(y)) break
			out.push(p)
			if (!inside(p)) break
		}
		return out
	}
	if (f(start.x, start.y) === null) return []
	return [...walk(-1).reverse(), start, ...walk(1)]
}
