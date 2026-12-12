/*
	──────────────────────────────
	        Interpolation
	──────────────────────────────
	A curve through known points, read at any x: piecewise linear, the one polynomial through all of
	them, or a natural cubic spline. Pure, on plain numbers.

	→ KEY: the points are sorted by x here, so the data may come in any order; two points with the same x
	  are refused (the curve would have two heights there), whatever their y.
	→ KEY: past the first and last x, each method carries on as it is: linear and the spline continue their
	  end lines (a natural spline's second derivative is 0 at its ends, so the line joins it smoothly), the
	  polynomial is simply evaluated. Extrapolating is the caller's to warn about, not this file's to refuse.
	→ KEY: the polynomial is evaluated in barycentric form (Berrut & Trefethen 2004), which is as accurate as
	  the points allow, and no more: rounding in the data is multiplied by the Lebesgue function there,
	  which between many equally spaced points grows like 2ⁿ near the ends (50 points on y = x read at 1.5
	  gave 1.49902; 60 gave −4.42). So a reading where it passes `maxLebesgue` is NaN (no value), not a number
	  that looks like an answer, and more than `maxPolynomialPoints` points are refused outright (the weights
	  cost n² while typing). The spline has neither problem.
*/

/** The kinds of curve, as INTERPOLATE's method argument names them. */
export const interpolationMethods = ['linear', 'polynomial', 'spline'] as const
/** One kind of curve. */
export type InterpolationMethod = (typeof interpolationMethods)[number]

/** A curve through the points: its height at any x. */
export type Interpolant = (x: number) => number

/**
 * The largest Lebesgue function (Σ|ℓⱼ(t)|, how much rounding in the data can grow) a polynomial reading may
 * have: its error is then at most about n·1E6·ε of the largest |y|, under 1E-8 of it for any n allowed.
 */
export const maxLebesgue = 1e6

/** The most points a polynomial is put through. */
export const maxPolynomialPoints = 1000

/** Why no curve could be made. */
export type InterpolationProblem =
	/** Fewer points than the method needs (two). */
	| { problem: 'too-few'; needed: number }
	/** Two points share an x. */
	| { problem: 'repeated-x'; x: number }
	/** More points than the method takes (`maxPolynomialPoints`). */
	| { problem: 'too-many'; most: number }

/**
 * @description The curve of a method through points.
 * @param xs - the points' x values, finite, any order
 * @param ys - their y values, finite, as many as `xs`
 * @returns the curve, or why there is none
 * @example interpolant([1, 2], [10, 20], 'linear')(1.5) // 15
 */
export function interpolant(xs: readonly number[], ys: readonly number[], method: InterpolationMethod): Interpolant | InterpolationProblem {
	if (xs.length < 2) return { problem: 'too-few', needed: 2 }
	if (method === 'polynomial' && xs.length > maxPolynomialPoints) return { problem: 'too-many', most: maxPolynomialPoints }
	const order = xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b])
	const x = order.map((i) => xs[i])
	const y = order.map((i) => ys[i])
	for (let i = 1; i < x.length; i++) if (x[i] === x[i - 1]) return { problem: 'repeated-x', x: x[i] }

	switch (method) {
		case 'linear':
			return linear(x, y)
		case 'polynomial':
			return polynomial(x, y)
		case 'spline':
			return x.length === 2 ? linear(x, y) : naturalSpline(x, y)
	}
}

/** The index i of the piece [x[i], x[i+1]] holding t, clamped to the first and last pieces. */
function pieceOf(x: readonly number[], t: number): number {
	let lo = 0
	let hi = x.length - 2
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1
		if (x[mid] <= t) lo = mid
		else hi = mid - 1
	}
	return lo
}

/** Straight lines between neighbours, extended past both ends. */
function linear(x: readonly number[], y: readonly number[]): Interpolant {
	return (t) => {
		const i = pieceOf(x, t)
		// Exactly the data at a data point, rather than y[i] + 0·slope's rounding.
		if (t === x[i]) return y[i]
		if (t === x[i + 1]) return y[i + 1]
		const share = (t - x[i]) / (x[i + 1] - x[i])
		return y[i] + share * (y[i + 1] - y[i])
	}
}

/**
 * The polynomial of degree n − 1 through n points, as the second (true) barycentric formula
 * p(t) = Σ wⱼyⱼ/(t − xⱼ) / Σ wⱼ/(t − xⱼ), with wⱼ = 1/Πₖ≠ⱼ(xⱼ − xₖ); NaN where its Lebesgue function
 * Σ|wⱼ/(t − xⱼ)| / |Σ wⱼ/(t − xⱼ)| passes `maxLebesgue` (see the header).
 */
function polynomial(x: readonly number[], y: readonly number[]): Interpolant {
	const n = x.length
	// Each difference is divided by a quarter of the span first (the interval's capacity), which keeps the
	// products of many differences near 1 instead of overflowing or underflowing; the formula's ratio
	// doesn't depend on a common factor in the weights.
	const capacity = (x[n - 1] - x[0]) / 4
	const w = x.map((xj, j) => {
		let product = 1
		for (let k = 0; k < n; k++) if (k !== j) product *= (xj - x[k]) / capacity
		return 1 / product
	})
	return (t) => {
		let top = 0
		let bottom = 0
		let size = 0
		for (let j = 0; j < n; j++) {
			if (t === x[j]) return y[j]
			const term = w[j] / (t - x[j])
			top += term * y[j]
			bottom += term
			size += Math.abs(term)
		}
		return size / Math.abs(bottom) > maxLebesgue ? Number.NaN : top / bottom
	}
}

/**
 * The natural cubic spline: on each piece a cubic, the pieces joining with equal slope and curvature, and
 * curvature 0 at both ends. Its second derivatives M solve a tridiagonal system (Thomas algorithm).
 */
function naturalSpline(x: readonly number[], y: readonly number[]): Interpolant {
	const n = x.length
	const h = x.slice(1).map((xi, i) => xi - x[i])
	// Rows 1 … n−2: h[i−1]·M[i−1] + 2(h[i−1] + h[i])·M[i] + h[i]·M[i+1] = 6·(slope[i] − slope[i−1]); M[0] = M[n−1] = 0.
	const slope = h.map((hi, i) => (y[i + 1] - y[i]) / hi)
	const m = new Array<number>(n).fill(0)
	const diagonal = new Array<number>(n).fill(0)
	const rhs = new Array<number>(n).fill(0)
	for (let i = 1; i < n - 1; i++) {
		diagonal[i] = 2 * (h[i - 1] + h[i])
		rhs[i] = 6 * (slope[i] - slope[i - 1])
	}
	// Forward elimination below the diagonal, then back substitution.
	for (let i = 2; i < n - 1; i++) {
		const factor = h[i - 1] / diagonal[i - 1]
		diagonal[i] -= factor * h[i - 1]
		rhs[i] -= factor * rhs[i - 1]
	}
	for (let i = n - 2; i >= 1; i--) m[i] = (rhs[i] - (i + 1 < n - 1 ? h[i] * m[i + 1] : 0)) / diagonal[i]

	// The end lines: the spline's value and slope at each end.
	const startSlope = slope[0] - (h[0] * (2 * m[0] + m[1])) / 6
	const endSlope = slope[n - 2] + (h[n - 2] * (m[n - 2] + 2 * m[n - 1])) / 6
	return (t) => {
		if (t < x[0]) return y[0] + startSlope * (t - x[0])
		if (t > x[n - 1]) return y[n - 1] + endSlope * (t - x[n - 1])
		const i = pieceOf(x, t)
		if (t === x[i]) return y[i]
		if (t === x[i + 1]) return y[i + 1]
		const a = x[i + 1] - t
		const b = t - x[i]
		const hi = h[i]
		return (m[i] * a ** 3 + m[i + 1] * b ** 3) / (6 * hi) + (y[i] / hi - (m[i] * hi) / 6) * a + (y[i + 1] / hi - (m[i + 1] * hi) / 6) * b
	}
}
