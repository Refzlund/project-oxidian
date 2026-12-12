/*
	──────────────────────────────
	     Numeric derivatives
	──────────────────────────────
	A derivative's value at a point from the function's values alone: a central difference, its step
	shrunk and the results extrapolated to step 0 (Ridders' method, Numerical Recipes §5.7), which keeps
	about 10 to 13 digits of a smooth function's first derivative and gives an estimate of its own error.

	Used three ways: to check a symbolic derivative or antiderivative at sample points (`checks.ts`), for
	D's value at a point where no symbolic derivative can be formed (`functions/calculus.ts`), and to tell a
	series' Euler–Maclaurin tail its slope (`series.ts`).

	→ KEY: orders 1 to 4 only. Each order is a fixed central stencil whose error runs in even powers of the
	  step, so the same extrapolation applies; past 4th order the cancellation leaves too few digits to show.
	→ NOTE: unlike `variables/solve.ts`'s private central difference, whose step follows an equation's
	  residual to suit Newton's method, the step here follows only the point's size.
*/

/** A derivative worked out numerically, with its estimated error. */
export interface NumericDerivative {
	/** The derivative's value (NaN when the function had no value near the point). */
	value: number
	/** The estimated error of `value`. */
	error: number
}

/** The highest order `numericDerivative` works out. */
export const maxNumericOrder = 4

/**
 * The central difference quotient of each order at step h, error O(h²) in even powers. `f` must be the
 * function; `x` the point.
 */
const stencils: Record<number, (f: (x: number) => number, x: number, h: number) => number> = {
	1: (f, x, h) => (f(x + h) - f(x - h)) / (2 * h),
	2: (f, x, h) => (f(x + h) - 2 * f(x) + f(x - h)) / (h * h),
	3: (f, x, h) => (f(x + 2 * h) - 2 * f(x + h) + 2 * f(x - h) - f(x - 2 * h)) / (2 * h * h * h),
	4: (f, x, h) => (f(x + 2 * h) - 4 * f(x + h) + 6 * f(x) - 4 * f(x - h) + f(x - 2 * h)) / (h * h * h * h)
}

/** Each step is the last divided by this; the extrapolation's factor is its square. */
const shrink = 1.4
/** How many steps are tried. */
const steps = 12
/** The extrapolation stops once an entry is this much worse than the best so far: rounding has taken over. */
const giveUp = 2

/**
 * @description The derivative of `f` of an order at `x`, by Ridders' extrapolation.
 * @param order - 1 to `maxNumericOrder`
 * @param scale - the size of the first step, relative to max(1, |x|); smaller for a function that changes
 *   over a short distance
 * @returns the value and its error estimate; NaN with an infinite error where `f` has no value near `x`
 * @throws RangeError for an order outside 1 to 4
 * @example numericDerivative(Math.sin, 0, 1).value // 1, within about 1e-13
 */
export function numericDerivative(f: (x: number) => number, x: number, order = 1, scale = 0.1): NumericDerivative {
	const stencil = stencils[order]
	if (!stencil) throw new RangeError(`A numeric derivative of order ${order} isn't worked out; 1 to ${maxNumericOrder} are.`)
	let h = scale * Math.max(1, Math.abs(x))
	const table: number[][] = [[stencil(f, x, h)]]
	let best: NumericDerivative = { value: Number.NaN, error: Number.POSITIVE_INFINITY }
	const factor = shrink * shrink
	for (let i = 1; i < steps; i++) {
		h /= shrink
		const row = [stencil(f, x, h)]
		let power = factor
		for (let j = 1; j <= i; j++) {
			row[j] = (row[j - 1] * power - table[i - 1][j - 1]) / (power - 1)
			power *= factor
			const error = Math.max(Math.abs(row[j] - row[j - 1]), Math.abs(row[j] - table[i - 1][j - 1]))
			if (Number.isFinite(row[j]) && error <= best.error) best = { value: row[j], error }
		}
		table.push(row)
		if (Math.abs(row[i] - table[i - 1][i - 1]) >= giveUp * best.error) break
	}
	return best
}
