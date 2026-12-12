/*
	──────────────────────────────
	   Minimising in one variable
	──────────────────────────────
	The lowest point of f(x), over a range or over all x: an even scan finds the dips, Brent's method
	(golden section with parabolic steps) refines each, and a root of the slope sharpens the winner past
	what f's own values can tell apart. Pure; f is a plain function.

	→ KEY: a value f can't give (NaN: outside its domain, an error) counts as higher than any other, so a
	  minimum at the edge of a domain (SQRT at 0) is found from the side where f exists.
	→ KEY: without a range the scan starts on [−10, 10] and widens towards any edge where the lowest sample
	  sits, four times wider each step. Still falling past 1E15 means no minimum (`unbounded`).
	→ KEY: several dips are each refined, and the lowest wins; equally low ones (within 1E-12) go to the one
	  nearest 0, so SIN's minimum is −π/2, not whichever dip rounding favoured.
	→ NOTE: a dip narrower than the scan's step can be missed: this finds the lowest point it sees, as
	  any numerical method must. A range makes the scan finer where it matters.
	→ NOTE: f's values near a minimum differ only past √ε, so f alone pins x to about 8 digits. The slope
	  (central differences) changes sign there sharply, so its root pins x to about 11; see `sharpen`.
*/

/** A real function; NaN where it has no value. */
export type RealFunction = (x: number) => number

/** A minimum found: where, and how low. */
export interface Minimum1D {
	x: number
	fx: number
}

/** Why there is no minimum: f falls without end, or has no value anywhere it was looked at. */
export type NoMinimum = { failure: 'unbounded' } | { failure: 'undefined' }

/** Golden ratio's step, (3 − √5)/2. */
const golden = (3 - Math.sqrt(5)) / 2

/** How many even steps the scan takes over its first range, and over each widening. */
const scanSteps = 400

/** How many of the lowest dips the scan finds are refined. */
const dipsRefined = 6

/** Past this |x| a still-falling f has no minimum. */
const farthest = 1e15

/** f's value as the search compares it: NaN and NaN-like (no value) as +∞. */
export function comparable(value: number): number {
	return Number.isNaN(value) ? Number.POSITIVE_INFINITY : value
}

/**
 * @description Brent's method for a minimum of f on [a, b] (Brent 1973, `localmin`): golden-section steps
 * with parabolic interpolation, stopping when the bracket is within `tol` of the best point.
 * @param f - the function
 * @param a - one end; may be larger than `b`
 * @param b - the other end
 * @param tol - relative tolerance, at least √ε (the default) to mean anything
 * @returns the lowest point found inside [a, b]
 */
export function brentMin(f: RealFunction, a: number, b: number, tol = Math.sqrt(Number.EPSILON)): Minimum1D {
	let lo = Math.min(a, b)
	let hi = Math.max(a, b)
	let x = lo + golden * (hi - lo)
	let w = x
	let v = x
	let fx = comparable(f(x))
	let fw = fx
	let fv = fx
	let d = 0
	let e = 0

	for (let iteration = 0; iteration < 200; iteration++) {
		const middle = (lo + hi) / 2
		const tol1 = tol * Math.abs(x) + 1e-300
		const tol2 = 2 * tol1
		if (Math.abs(x - middle) <= tol2 - (hi - lo) / 2) break

		let parabolic = false
		if (Math.abs(e) > tol1) {
			// A parabola through x, w and v.
			let r = (x - w) * (fx - fv)
			let q = (x - v) * (fx - fw)
			let p = (x - v) * q - (x - w) * r
			q = 2 * (q - r)
			if (q > 0) p = -p
			else q = -q
			r = e
			e = d
			if (Math.abs(p) < Math.abs(0.5 * q * r) && p > q * (lo - x) && p < q * (hi - x)) {
				d = p / q
				const u = x + d
				// Not too near the ends.
				if (u - lo < tol2 || hi - u < tol2) d = x < middle ? tol1 : -tol1
				parabolic = true
			}
		}
		if (!parabolic) {
			e = x < middle ? hi - x : lo - x
			d = golden * e
		}

		const u = Math.abs(d) >= tol1 ? x + d : x + (d > 0 ? tol1 : -tol1)
		const fu = comparable(f(u))
		if (fu <= fx) {
			if (u < x) hi = x
			else lo = x
			v = w
			fv = fw
			w = x
			fw = fx
			x = u
			fx = fu
		} else {
			if (u < x) lo = u
			else hi = u
			if (fu <= fw || w === x) {
				v = w
				fv = fw
				w = u
				fw = fu
			} else if (fu <= fv || v === x || v === w) {
				v = u
				fv = fu
			}
		}
	}
	return { x, fx }
}

/**
 * @description The slope of f at x by the five-point central difference, (8(f(x+h) − f(x−h)) − (f(x+2h) −
 * f(x−2h)))/12h, its step balancing truncation (h⁴) against rounding (ε/h): h = ε^(1/5), scaled by |x|. The
 * plain central difference's h² error would move the slope's root off the minimum wherever f''' is large.
 * @returns the slope; NaN where f has no value on one side
 */
export function slope(f: RealFunction, x: number): number {
	const h = Number.EPSILON ** 0.2 * Math.max(1, Math.abs(x))
	return (8 * (f(x + h) - f(x - h)) - (f(x + 2 * h) - f(x - 2 * h))) / (12 * h)
}

/**
 * @description A minimum made sharper by the root of the slope near it, when the slope changes sign within a
 * small distance: f's values alone can't tell points within √ε apart, the slope can. Kept only if f is no
 * higher there.
 * @param found - Brent's minimum
 * @param lo - the lowest x allowed
 * @param hi - the highest x allowed
 */
export function sharpen(f: RealFunction, found: Minimum1D, lo: number, hi: number): Minimum1D {
	const reach = 1e-6 * Math.max(1, Math.abs(found.x))
	const left = Math.max(lo, found.x - reach)
	const right = Math.min(hi, found.x + reach)
	if (!(left < found.x && found.x < right)) return found
	const g = (t: number) => slope(f, t)
	const gl = g(left)
	const gr = g(right)
	if (!(gl < 0 && gr > 0)) return found
	const x = brentRoot(g, left, right, gl, gr)
	const fx = comparable(f(x))
	return noHigher(fx, found.fx) ? { x, fx } : found
}

/**
 * @description Whether a value is no higher than another beyond f's rounding noise, taken as 1E-10 of its
 * size: near a minimum f is flat, and a formula's own rounding (cancellation in a polynomial) can make a
 * point beside the bottom look an ulp or a hundred lower than the bottom itself. Sharpening is steered by
 * the slope; this only stops a step that made f clearly worse. Relative, not absolute: where the minimum is
 * 0 (a sum of squares) f's noise near it is tiny too, and any rise is real.
 */
export function noHigher(value: number, than: number): boolean {
	return value <= than + 1e-10 * Math.max(Math.abs(value), Math.abs(than))
}

/**
 * @description Brent's method for a root of f in [a, b], where f(a) and f(b) have opposite signs (Brent 1973,
 * `zero`): bisection, secant and inverse quadratic steps, down to neighbouring floats.
 * @param fa - f(a), already known
 * @param fb - f(b), already known
 * @returns a point of the final bracket, the one where |f| is smaller
 */
export function brentRoot(f: RealFunction, a: number, b: number, fa: number, fb: number): number {
	let c = a
	let fc = fa
	let d = b - a
	let e = d
	for (let iteration = 0; iteration < 300; iteration++) {
		if (fb === 0) return b
		if (Math.sign(fb) === Math.sign(fc)) {
			c = a
			fc = fa
			d = b - a
			e = d
		}
		if (Math.abs(fc) < Math.abs(fb)) {
			a = b
			b = c
			c = a
			fa = fb
			fb = fc
			fc = fa
		}
		const tol = 2 * Number.EPSILON * Math.abs(b) + 1e-300
		const m = (c - b) / 2
		if (Math.abs(m) <= tol || fb === 0) return b

		if (Math.abs(e) >= tol && Math.abs(fa) > Math.abs(fb)) {
			// Secant (two points) or inverse quadratic interpolation (three).
			const s = fb / fa
			let p: number
			let q: number
			if (a === c) {
				p = 2 * m * s
				q = 1 - s
			} else {
				const qa = fa / fc
				const r = fb / fc
				p = s * (2 * m * qa * (qa - r) - (b - a) * (r - 1))
				q = (qa - 1) * (r - 1) * (s - 1)
			}
			if (p > 0) q = -q
			else p = -p
			if (2 * p < Math.min(3 * m * q - Math.abs(tol * q), Math.abs(e * q))) {
				e = d
				d = p / q
			} else {
				d = m
				e = m
			}
		} else {
			d = m
			e = m
		}
		a = b
		fa = fb
		b += Math.abs(d) > tol ? d : m > 0 ? tol : -tol
		fb = f(b)
		if (Number.isNaN(fb)) return a
	}
	return b
}

/**
 * @description The lowest point of f in [lo, hi], either end possibly infinite (see the header).
 * @param f - the function
 * @param lo - the lowest x allowed, or −∞
 * @param hi - the highest x allowed, or +∞
 * @returns the minimum, or why there is none
 * @example minimize1D((x) => (x - 2) ** 2 + 1, -Infinity, Infinity) // { x: 2, fx: 1 }
 */
export function minimize1D(f: RealFunction, lo: number, hi: number): Minimum1D | NoMinimum {
	const g = (x: number) => comparable(f(x))
	const window = firstWindow(lo, hi)
	const xs: number[] = []
	const ys: number[] = []
	const sample = (from: number, to: number, first: boolean) => {
		const points: number[] = []
		for (let i = first ? 0 : 1; i <= scanSteps; i++) points.push(i === scanSteps ? to : from + ((to - from) * i) / scanSteps)
		return points.map((x) => ({ x, y: g(x) }))
	}
	const all = sample(window[0], window[1], true)

	// Widen towards an edge where the lowest sample sits, unless that edge is a bound; while f has no value
	// anywhere yet, towards both.
	for (;;) {
		const best = lowest(all)
		if (best.y === Number.NEGATIVE_INFINITY) return { failure: 'unbounded' }
		const nowhere = best.y === Number.POSITIVE_INFINITY
		const atLeft = (nowhere || best.x === all[0].x) && all[0].x > lo
		const atRight = (nowhere || best.x === all[all.length - 1].x) && all[all.length - 1].x < hi
		if (nowhere && !atLeft && !atRight) return { failure: 'undefined' }
		if (!atLeft && !atRight) break
		const width = all[all.length - 1].x - all[0].x
		const outcome = nowhere ? 'undefined' : 'unbounded'
		if (atLeft) {
			const edge = all[0].x
			if (edge <= -farthest) return { failure: outcome }
			const next = Math.max(lo, edge - 4 * width)
			all.unshift(...sample(edge, next, false).reverse())
		}
		if (atRight) {
			const edge = all[all.length - 1].x
			if (edge >= farthest) return { failure: outcome }
			const next = Math.min(hi, edge + 4 * width)
			all.push(...sample(edge, next, false))
		}
	}
	for (const point of all) {
		xs.push(point.x)
		ys.push(point.y)
	}
	if (ys.every((y) => y === Number.POSITIVE_INFINITY)) return { failure: 'undefined' }

	// The dips: samples no higher than their neighbours, lowest first.
	const dips: number[] = []
	for (let i = 0; i < xs.length; i++) {
		const left = i === 0 ? Number.POSITIVE_INFINITY : ys[i - 1]
		const right = i === xs.length - 1 ? Number.POSITIVE_INFINITY : ys[i + 1]
		if (ys[i] < Number.POSITIVE_INFINITY && ys[i] <= left && ys[i] <= right) dips.push(i)
	}
	dips.sort((i, j) => ys[i] - ys[j] || Math.abs(xs[i]) - Math.abs(xs[j]))

	let winner: Minimum1D | null = null
	for (const i of dips.slice(0, dipsRefined)) {
		const a = xs[Math.max(0, i - 1)]
		const b = xs[Math.min(xs.length - 1, i + 1)]
		let found = brentMin(g, a, b)
		// Brent never evaluates the bracket's ends; a minimum at a bound (or the sample itself) may be lower, or
		// as low and nearer 0 (a flat stretch, where Brent stops anywhere).
		for (const x of [xs[i], a, b]) {
			const fx = g(x)
			if (fx < found.fx || (fx === found.fx && Math.abs(x) < Math.abs(found.x))) found = { x, fx }
		}
		found = sharpen(g, found, lo, hi)
		if (!winner || lower(found, winner)) winner = found
	}
	return winner ?? { failure: 'undefined' }
}

/** Whether a is a better minimum than b: lower, or equally low (within 1E-12) and nearer 0. */
export function lower(a: Minimum1D, b: Minimum1D): boolean {
	const near = 1e-12 * Math.max(1, Math.abs(a.fx), Math.abs(b.fx))
	if (Math.abs(a.fx - b.fx) <= near) return Math.abs(a.x) < Math.abs(b.x)
	return a.fx < b.fx
}

/**
 * The sample with the lowest value, the one nearest 0 among equals: a flat stretch (a constant, a floor)
 * reaching the scan's edge is no reason to widen it, which would run on for ever.
 */
function lowest(points: { x: number; y: number }[]): { x: number; y: number } {
	return points.reduce((best, point) => (point.y < best.y || (point.y === best.y && Math.abs(point.x) < Math.abs(best.x)) ? point : best))
}

/** The scan's first range: [−10, 10] within the bounds, or 20 wide from the one bound it lies past. */
function firstWindow(lo: number, hi: number): [number, number] {
	if (Number.isFinite(lo) && Number.isFinite(hi)) return [lo, hi]
	const from = Math.max(lo, -10)
	const to = Math.min(hi, 10)
	if (from < to) return [from, to]
	return Number.isFinite(lo) ? [lo, lo + 20 * Math.max(1, Math.abs(lo) / 10)] : [hi - 20 * Math.max(1, Math.abs(hi) / 10), hi]
}
