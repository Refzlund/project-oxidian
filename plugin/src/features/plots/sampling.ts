/*
	──────────────────────────────
	       Adaptive sampling
	──────────────────────────────
	Turns a curve (a function from its parameter to a point of the plane) into the points a line is drawn
	through, judged in SCREEN pixels: an interval is split while the curve bends away from the straight
	line between its ends by more than a fraction of a pixel, and left alone where the line is straight
	or out of view. Where the curve is undefined (`SQRT` of a negative, `1/0`) the line breaks.

	→ KEY: a vertical line is drawn only where the curve really is steep. At the finest level, an interval
	  whose ends are still far apart on screen is tested for a JUMP: it is halved again and again, keeping
	  the half with the larger move; a continuous curve's move shrinks with the interval, a pole's (`1/$x`,
	  `TAN($x)`) or a step's doesn't, and then the line breaks there instead of joining the two sides.
	→ NOTE: work is bounded: at most `maxDepth` halvings per starting interval and `budget` evaluations a
	  curve, so a curve that wiggles without end (`SIN(1/$x)` near 0) costs a fixed amount and is drawn as
	  well as that buys. With a `limit`, once its time is up each starting interval is drawn as a straight
	  line (`work-limit.ts`).
*/

import type { WorkLimit } from './work-limit'

/** A point of the plane, in the plot's own units. */
export interface PlanePoint {
	x: number
	y: number
}

/** A sampled point: where the curve is at parameter `t`. */
export interface CurvePoint extends PlanePoint {
	t: number
}

/** A curve's samples in order; `null` is a break in the line (a gap or a jump). */
export type SampledCurve = (CurvePoint | null)[]

/** A curve: its point at a parameter value, or `null` where it isn't defined. */
export type CurveFunction = (t: number) => PlanePoint | null

/** The part of the plane shown and the pixels it is drawn in, which set what "close enough" means. */
export interface SampleView {
	x: readonly [number, number]
	y: readonly [number, number]
	/** The plot's size in px. */
	width: number
	height: number
}

/** How finely to sample. */
export interface SampleOptions {
	/** Even intervals the range starts as (default 128). */
	intervals?: number
	/** The most halvings of one interval (default 10). */
	maxDepth?: number
	/** How far, in px, the curve may bend away from a drawn segment (default 0.5). */
	tolerance?: number
	/** The most evaluations for the whole curve (default 30 000). */
	budget?: number
	/** The drawing's time; once it's up, no more refining (and `limit.coarser` is set). Absent: no limit. */
	limit?: WorkLimit
}

/** How many more halvings the jump test makes at the finest level. */
const jumpHalvings = 50

/**
 * Samples a curve over a parameter range for drawing; see the section note.
 * @param curve - the curve; it may throw nothing, and returns `null` (or a non-finite point) where undefined
 * @param range - the parameter's range, low to high
 * @param view - what is shown, for judging distances in px
 * @returns the points to draw through, `null` wherever the line must break (never two in a row, never first or last)
 */
export function sampleCurve(curve: CurveFunction, range: readonly [number, number], view: SampleView, options: SampleOptions = {}): SampledCurve {
	const intervals = Math.max(1, Math.floor(options.intervals ?? 128))
	const maxDepth = options.maxDepth ?? 10
	const tolerance = options.tolerance ?? 0.5
	let budget = options.budget ?? 30_000
	const [t0, t1] = range
	if (!(Number.isFinite(t0) && Number.isFinite(t1)) || t1 <= t0) return []

	const xSpan = view.x[1] - view.x[0] || 1
	const ySpan = view.y[1] - view.y[0] || 1
	const sx = view.width / xSpan
	const sy = view.height / ySpan
	// (Screen distance between two points: the unit for every decision here.)
	const px = (a: PlanePoint, b: PlanePoint) => Math.hypot((a.x - b.x) * sx, (a.y - b.y) * sy)
	const jumpPx = Math.max(2, tolerance * 4)

	const at = (t: number): CurvePoint | null => {
		if (budget > 0 && options.limit?.spent()) {
			budget = 0
			options.limit.coarser = true
		}
		budget--
		const p = curve(t)
		return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { t, x: p.x, y: p.y } : null
	}
	/** Which side of the view a point is past: one bit per edge, 0 when inside. */
	const outside = (p: PlanePoint) => (p.x < view.x[0] ? 1 : 0) | (p.x > view.x[1] ? 2 : 0) | (p.y < view.y[0] ? 4 : 0) | (p.y > view.y[1] ? 8 : 0)

	const out: SampledCurve = []
	const emit = (p: CurvePoint | null) => {
		if (p === null && (out.length === 0 || out[out.length - 1] === null)) return
		out.push(p)
	}

	/** At the finest level: whether the curve jumps between `a` and `b` rather than running steeply. */
	const jumps = (a: CurvePoint, b: CurvePoint): boolean => {
		const start = px(a, b)
		let lo = a
		let hi = b
		for (let k = 0; k < jumpHalvings; k++) {
			const t = (lo.t + hi.t) / 2
			if (t <= lo.t || t >= hi.t) break
			const m = at(t)
			if (!m) return true
			if (px(lo, m) >= px(m, hi)) hi = m
			else lo = m
		}
		return px(lo, hi) > start / 4
	}

	/** Emits what lies strictly between `a` and `b` (the points themselves are the caller's). */
	const refine = (ta: number, a: CurvePoint | null, tb: number, b: CurvePoint | null, depth: number) => {
		if (a === null && b === null) {
			// (A gap, unless the curve comes back between: one look at the middle.)
			if (depth >= 2 || budget <= 0) return
			const tm = (ta + tb) / 2
			const m = at(tm)
			if (!m) return
			refine(ta, a, tm, m, depth + 1)
			emit(m)
			refine(tm, m, tb, b, depth + 1)
			return
		}
		if (depth >= maxDepth || budget <= 0) {
			if (a === null || b === null) emit(null)
			else if (px(a, b) > jumpPx && budget > 0 && jumps(a, b)) emit(null)
			return
		}
		const tm = (ta + tb) / 2
		const m = at(tm)
		if (a && b && m) {
			const sameSideOut = (outside(a) & outside(b) & outside(m)) !== 0
			const bend = Math.hypot((m.x - (a.x + b.x) / 2) * sx, (m.y - (a.y + b.y) / 2) * sy)
			// Straight enough, or wholly past one edge of the view (nothing there is seen).
			if (sameSideOut || (bend <= tolerance && px(a, b) <= jumpPx * 8)) return
		}
		refine(ta, a, tm, m, depth + 1)
		emit(m)
		refine(tm, m, tb, b, depth + 1)
	}

	const step = (t1 - t0) / intervals
	let previous = at(t0)
	emit(previous)
	for (let i = 1; i <= intervals; i++) {
		const t = i === intervals ? t1 : t0 + i * step
		const next = at(t)
		refine(t - step, previous, t, next, 0)
		emit(next)
		previous = next
	}
	if (out[out.length - 1] === null) out.pop()
	return out
}

/**
 * Samples a curve evenly, with no refinement: for finding the part of the plane worth showing.
 * @param count - the number of points (at least 2)
 */
export function evenSamples(curve: CurveFunction, range: readonly [number, number], count = 400): PlanePoint[] {
	const [t0, t1] = range
	const points: PlanePoint[] = []
	if (!(Number.isFinite(t0) && Number.isFinite(t1)) || t1 < t0) return points
	const n = Math.max(2, count)
	for (let i = 0; i < n; i++) {
		const p = curve(t0 + ((t1 - t0) * i) / (n - 1))
		if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) points.push(p)
	}
	return points
}

/**
 * The span of values worth showing: all of them, unless a few run far away from the rest (near a pole of
 * `TAN($x)` or `1/$x`), when the middle 90 % is shown with some room around it.
 * @param values - finite values, in any order
 * @returns a span that is never empty: one value `v` gives `[v - 1, v + 1]`; none gives `[-1, 1]`
 */
export function robustSpan(values: number[]): [number, number] {
	if (values.length === 0) return [-1, 1]
	const sorted = [...values].sort((a, b) => a - b)
	const low = sorted[0]
	const high = sorted[sorted.length - 1]
	const quantile = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]
	const q05 = quantile(0.05)
	const q95 = quantile(0.95)
	const core = q95 - q05
	let span: [number, number] = [low, high]
	if (core > 0 && (high - q95 > core * 2 || q05 - low > core * 2)) span = [q05 - core * 0.25, q95 + core * 0.25]
	if (span[1] - span[0] <= Math.abs(span[0]) * 1e-12) return [span[0] - 1, span[1] + 1]
	return span
}
