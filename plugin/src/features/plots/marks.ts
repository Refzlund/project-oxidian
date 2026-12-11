/*
	──────────────────────────────
	     Zeros, extremes, crossings
	──────────────────────────────
	The marks a plot draws on request (`mark zeros, extremes, intersections`), found numerically on the
	`y = …` curves over the shown range: an even scan finds where something happens between two samples,
	then bisection (zeros, crossings) or golden-section search (extremes) pins it down to the last bits of
	a float.

	→ KEY: a sign change or a peak between two samples is believed only if the curve is continuous there.
	  `1/$x` changes sign at 0 and `1/$x^2` peaks there, but neither has a zero or a maximum: after
	  refining, a zero must be (nearly) 0 and a peak must stay near the samples around it, or it's a pole.
	→ NOTE: two marks closer than a millionth of the range are one mark (a root found from both sides).
	→ NOTE: with a `limit`, a curve (or pair of curves) whose search runs past the drawing's time gets no
	  marks at all rather than the ones found before time ran out, and the rest aren't searched.
*/

import type { MarkKind } from './plot-source'
import type { WorkLimit } from './work-limit'

/** A function of one variable, `null` where it isn't defined. */
export type RealFunction = (x: number) => number | null

/** A marked point of a curve. */
export interface Mark {
	kind: 'zero' | 'maximum' | 'minimum' | 'intersection'
	x: number
	y: number
	/** The curve it's on (for an intersection, the first of the two), as an index into the plot's curves. */
	curve: number
	/** For an intersection: the other curve. */
	other?: number
}

/** How many even samples the scan takes over the range. */
const scanSamples = 2000

/** A finite value of `f` at `x`, or null. */
function valueAt(f: RealFunction, x: number): number | null {
	const y = f(x)
	return y !== null && Number.isFinite(y) ? y : null
}

/** The scan: `count + 1` even samples of `f` over `[a, b]`. */
function scan(f: RealFunction, [a, b]: readonly [number, number], count = scanSamples): { xs: number[]; ys: (number | null)[] } {
	const xs: number[] = []
	const ys: (number | null)[] = []
	for (let i = 0; i <= count; i++) {
		const x = i === count ? b : a + ((b - a) * i) / count
		xs.push(x)
		ys.push(valueAt(f, x))
	}
	return { xs, ys }
}

/** Drops values within `near` of the one before (the list sorted first). */
function distinct(values: number[], near: number): number[] {
	const sorted = [...values].sort((p, q) => p - q)
	return sorted.filter((v, i) => i === 0 || v - sorted[i - 1] > near)
}

/**
 * Bisects a sign change of `f` between `lo` and `hi` down to adjacent floats.
 * @returns the point, or null when `f` isn't defined somewhere on the way
 */
function bisect(f: RealFunction, lo: number, hi: number, ylo: number): number | null {
	for (let i = 0; i < 200; i++) {
		const mid = (lo + hi) / 2
		if (mid <= lo || mid >= hi) break
		const y = valueAt(f, mid)
		if (y === null) return null
		if (y === 0) return mid
		if (Math.sign(y) === Math.sign(ylo)) {
			lo = mid
			ylo = y
		} else hi = mid
	}
	const ylo2 = valueAt(f, lo)
	const yhi = valueAt(f, hi)
	if (ylo2 === null || yhi === null) return null
	return Math.abs(ylo2) <= Math.abs(yhi) ? lo : hi
}

/**
 * Where `f` is zero on `[a, b]`: sign changes found by the scan and bisected, and lone samples that are
 * exactly zero (a stretch where `f` is 0 throughout is no point, and gets none). Touching zeros (`$x^2` at 0) are found when a sample lands on them or as a minimum of 0 (`findExtremes`).
 * @param range - low to high
 * @returns the zeros, low to high
 */
export function findZeros(f: RealFunction, range: readonly [number, number]): number[] {
	const { xs, ys } = scan(f, range)
	const found: number[] = []
	for (let i = 0; i < xs.length; i++) {
		const y = ys[i]
		if (y === 0) {
			// A run of samples that are all exactly 0 is a stretch where the curve IS 0 (`0 * $x`, `FLOOR` on
			// [0, 1), two curves that coincide), not a point: it gets no mark, rather than one per sample.
			let end = i
			while (ys[end + 1] === 0) end++
			if (end === i) found.push(xs[i])
			i = end
			continue
		}
		const next = ys[i + 1]
		if (y === null || next === null || next === undefined || next === 0 || Math.sign(y) === Math.sign(next)) continue
		const x = bisect(f, xs[i], xs[i + 1], y)
		if (x === null) continue
		// A pole changes sign too: there the value only grows as the bisection closes in.
		const at = valueAt(f, x)!
		if (Math.abs(at) <= 1e-6 * Math.max(1, Math.abs(y), Math.abs(next))) found.push(x)
	}
	return distinct(found, (range[1] - range[0]) * 1e-6)
}

/** The golden ratio's inverse, for golden-section search. */
const goldenStep = (Math.sqrt(5) - 1) / 2

/**
 * The highest (or lowest) point of `f` between `lo` and `hi`, by golden-section search.
 * @returns its x, or null when `f` isn't defined somewhere on the way
 */
function golden(f: RealFunction, lo: number, hi: number, highest: boolean): number | null {
	const score = (x: number) => {
		const y = valueAt(f, x)
		return y === null ? null : highest ? y : -y
	}
	let c = hi - goldenStep * (hi - lo)
	let d = lo + goldenStep * (hi - lo)
	let fc = score(c)
	let fd = score(d)
	for (let i = 0; i < 200 && fc !== null && fd !== null; i++) {
		if (hi - lo <= Math.max(Math.abs(lo), Math.abs(hi), 1e-300) * 1e-15) break
		if (fc > fd) {
			hi = d
			d = c
			fd = fc
			c = hi - goldenStep * (hi - lo)
			fc = score(c)
		} else {
			lo = c
			c = d
			fc = fd
			d = lo + goldenStep * (hi - lo)
			fd = score(d)
		}
	}
	return fc === null || fd === null ? null : (lo + hi) / 2
}

/**
 * The local maxima and minima of `f` strictly inside `[a, b]`.
 * @returns them, low x to high
 */
export function findExtremes(f: RealFunction, range: readonly [number, number]): { x: number; y: number; kind: 'maximum' | 'minimum' }[] {
	const { xs, ys } = scan(f, range)
	const found: { x: number; y: number; kind: 'maximum' | 'minimum' }[] = []
	for (let i = 1; i < xs.length - 1; i++) {
		const [before, here, after] = [ys[i - 1], ys[i], ys[i + 1]]
		if (before === null || here === null || after === null) continue
		const rise = here - before
		const fall = after - here
		const kind = rise > 0 && fall < 0 ? 'maximum' : rise < 0 && fall > 0 ? 'minimum' : null
		if (!kind) continue
		const x = golden(f, xs[i - 1], xs[i + 1], kind === 'maximum')
		if (x === null) continue
		const y = valueAt(f, x)!
		// A pole's peak runs away from the samples beside it; a real one stays within their steps.
		if (Math.abs(y - here) > 4 * Math.max(Math.abs(rise), Math.abs(fall))) continue
		found.push({ x, y, kind })
	}
	const near = (range[1] - range[0]) * 1e-6
	return found.sort((p, q) => p.x - q.x).filter((m, i, all) => i === 0 || m.x - all[i - 1].x > near)
}

/**
 * Where two curves `y = f(x)` and `y = g(x)` cross on `[a, b]`: the zeros of their difference.
 * @returns the crossing points, low x to high
 */
export function findIntersections(f: RealFunction, g: RealFunction, range: readonly [number, number]): { x: number; y: number }[] {
	const difference: RealFunction = (x) => {
		const a = valueAt(f, x)
		const b = valueAt(g, x)
		return a === null || b === null ? null : a - b
	}
	return findZeros(difference, range).flatMap((x) => {
		const y = valueAt(f, x)
		return y === null ? [] : [{ x, y }]
	})
}

/** Zeros and extremes are looked for on this many `y = …` curves at most (the first ones). */
export const maxMarkedCurves = 8
/** Intersections are looked for among this many `y = …` curves at most (the first ones): 15 pairs. */
export const maxCrossingCurves = 6

/**
 * Every mark a plot asks for, on its `y = …` curves (the first `maxMarkedCurves`, and crossings among the
 * first `maxCrossingCurves`, so a block of many curves costs a bounded amount).
 * @param curves - the plot's curves in order; `null` for curves that aren't `y = …` (parametric, polar)
 * @param kinds - which marks were asked for
 * @param range - the x range the curves are drawn over
 * @param limit - the drawing's time; sets `limit.marksLeftOut` when some marks are dropped for it
 */
export function plotMarks(curves: (RealFunction | null)[], kinds: readonly MarkKind[], range: readonly [number, number], limit?: WorkLimit): Mark[] {
	const marks: Mark[] = []
	const want = new Set<MarkKind>(kinds)
	// Past the time, every evaluation answers "undefined", and `kept` drops what that curve's search found.
	const timed = (f: RealFunction): RealFunction => (x) => (limit?.spent() ? null : f(x))
	const kept = (found: Mark[]) => {
		if (limit?.spent()) limit.marksLeftOut = true
		else marks.push(...found)
	}
	// (Bounded work: each scan is ~2,000 evaluations, and pairs grow with the square of the curves.)
	let marked = 0
	curves.forEach((plain, curve) => {
		if (!plain || marked++ >= maxMarkedCurves) return
		const f = timed(plain)
		const found: Mark[] = []
		const extremes = want.has('zeros') || want.has('extremes') ? findExtremes(f, range) : []
		if (want.has('zeros')) {
			const zeros = findZeros(f, range)
			for (const x of zeros) found.push({ kind: 'zero', x, y: 0, curve })
			// A touching zero (a minimum or maximum of 0) is a zero the sign test can't see.
			const near = (range[1] - range[0]) * 1e-6
			for (const e of extremes) {
				if (Math.abs(e.y) <= 1e-12 && !zeros.some((z) => Math.abs(z - e.x) <= near)) found.push({ kind: 'zero', x: e.x, y: 0, curve })
			}
		}
		if (want.has('extremes')) {
			for (const e of extremes) found.push({ kind: e.kind, x: e.x, y: e.y, curve })
		}
		kept(found)
	})
	if (want.has('intersections')) {
		const crossing = curves.flatMap((f, i) => (f ? [{ f: timed(f), i }] : [])).slice(0, maxCrossingCurves)
		for (const [k, a] of crossing.entries()) {
			for (const b of crossing.slice(k + 1)) {
				kept(findIntersections(a.f, b.f, range).map((p) => ({ kind: 'intersection' as const, x: p.x, y: p.y, curve: a.i, other: b.i })))
			}
		}
	}
	return marks
}
