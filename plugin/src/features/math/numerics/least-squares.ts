/*
	──────────────────────────────
	   Nonlinear least squares
	──────────────────────────────
	The parameters p that make a list of residuals r(p) as small as possible in the sum of their squares, by
	Levenberg–Marquardt: Gauss–Newton steps, damped towards steepest descent (Marquardt's scaling by the
	diagonal of JᵀJ) while a step doesn't lower the sum, the damping set by Nielsen's rule. Pure.

	It serves three callers: a curve fit (the residuals are model − data), a system of equations (the
	residuals are the equations, whose sum of squares is 0 at a root) and the last sharpening of a
	constrained minimum (the residuals are its Karush–Kuhn–Tucker conditions).

	→ KEY: the Jacobian is five-point central differences of r, column by column (4n evaluations of r per
	  step); see `jacobian` for why five.
	→ NOTE: a zero-residual problem (a root) converges quadratically, as Newton's method does, since the damping
	  falls away as steps keep succeeding.
*/

import { noHigher } from './minimize-1d'
import { solveLinear } from './solve-linear'

/** Residuals of parameters; a NaN entry means r has no value there. */
export type Residuals = (p: readonly number[]) => number[]

/** Where the search ended. */
export interface Fitted {
	p: number[]
	/** Σ rᵢ² there. */
	sumOfSquares: number
	/** The residuals there. */
	residuals: number[]
}

/** At most this many steps. */
const maxSteps = 200

/** Σ vᵢ², or +∞ when any is NaN or infinite. */
export function sumOfSquares(values: readonly number[]): number {
	let sum = 0
	for (const v of values) {
		if (!Number.isFinite(v)) return Number.POSITIVE_INFINITY
		sum += v * v
	}
	return sum
}

/**
 * @description The Jacobian of r at p by five-point central differences, (8(r(p+h) − r(p−h)) − (r(p+2h) −
 * r(p−2h)))/12h with h = ε^(1/5)·|pⱼ| (ε^(1/5) at 0). Five points, not three: the Jacobian's own error biases
 * where a fit with residuals left over ends (JᵀR = 0 with a J that is off), and the three-point difference's
 * ε^(2/3) left a straight-line fit 2E−10 from LINEST's; this one's ε^(4/5) leaves under 1E−12. And relative to
 * the parameter itself, not to 1: a rate of 5.5E−4 (NIST's Misra1a) stepped by 1E−3 would be stepped past
 * itself.
 * @returns rows per residual, columns per parameter
 */
export function jacobian(r: Residuals, p: readonly number[], count: number): number[][] {
	const rows = Array.from({ length: count }, () => new Array<number>(p.length).fill(0))
	for (let j = 0; j < p.length; j++) {
		const h = Number.EPSILON ** 0.25 * (p[j] === 0 ? 1 : Math.abs(p[j]))
		const at = (step: number) => {
			const moved = [...p]
			moved[j] += step
			return r(moved)
		}
		const [up, down, up2, down2] = [at(h), at(-h), at(2 * h), at(-2 * h)]
		for (let i = 0; i < count; i++) rows[i][j] = (8 * (up[i] - down[i]) - (up2[i] - down2[i])) / (12 * h)
	}
	return rows
}

/**
 * @description Levenberg–Marquardt from a start (see the header).
 * @param r - the residuals
 * @param start - the first parameters
 * @returns where it ended, or null when r has no value at the start
 * @example levenbergMarquardt(([a]) => [a * a - 2], [1])!.p[0] // √2
 */
export function levenbergMarquardt(r: Residuals, start: readonly number[]): Fitted | null {
	let p = [...start]
	let residuals = r(p)
	let sum = sumOfSquares(residuals)
	if (sum === Number.POSITIVE_INFINITY) return null
	const n = p.length
	const m = residuals.length
	let lambda = -1
	let growth = 2

	search: for (let step = 0; step < maxSteps && sum > 0; step++) {
		const j = jacobian(r, p, m)
		if (j.some((row) => row.some((v) => !Number.isFinite(v)))) break
		// JᵀJ and the gradient Jᵀr.
		const a = Array.from({ length: n }, (_, k) => Array.from({ length: n }, (_, l) => j.reduce((s, row) => s + row[k] * row[l], 0)))
		const g = gradientOf(j, residuals)
		const diagonal = a.map((row, k) => Math.max(row[k], 1e-12 * Math.max(...a.map((rk, i) => rk[i])), Number.MIN_VALUE))
		if (lambda < 0) lambda = 1e-3 * Math.max(...diagonal)

		let accepted = false
		let moved = 0
		for (let attempt = 0; attempt < 60; attempt++) {
			const damped = a.map((row, k) => row.map((v, l) => (k === l ? v + lambda * diagonal[k] : v)))
			const delta = solveLinear(
				damped,
				g.map((v) => -v)
			)
			if (delta) {
				const next = p.map((v, k) => v + delta[k])
				const nextResiduals = r(next)
				const nextSum = sumOfSquares(nextResiduals)
				// The decrease the linear model predicts: δᵀ(λDδ − g).
				const predicted = delta.reduce((s, d, k) => s + d * (lambda * diagonal[k] * d - g[k]), 0)
				if (nextSum < sum) {
					const ratio = predicted > 0 ? (sum - nextSum) / predicted : 1
					lambda *= Math.max(1 / 3, 1 - (2 * ratio - 1) ** 3)
					growth = 2
					moved = Math.max(...delta.map((d, k) => Math.abs(d) / Math.max(Math.abs(p[k]), 1e-300)))
					const gain = (sum - nextSum) / sum
					p = next
					residuals = nextResiduals
					sum = nextSum
					accepted = true
					if (gain <= 1e-15 && moved <= 1e-13) break search
					break
				}
			}
			lambda *= growth
			growth *= 2
			if (lambda > 1e30) break
		}
		if (!accepted) break
	}
	return sharpenFit(r, { p, sumOfSquares: sum, residuals })
}

/** The gradient of half the sum of squares, Jᵀr. */
function gradientOf(j: readonly number[][], residuals: readonly number[]): number[] {
	return j[0].map((_, k) => j.reduce((s, row, i) => s + row[k] * residuals[i], 0))
}

/**
 * @description Gauss–Newton steps from where Levenberg–Marquardt stopped, steered by the gradient JᵀR rather
 * than by the sum of squares: near the best fit the sum is flat to its last digit, so a search that needs it
 * to fall stops about 1E−9 short, while the gradient still points the way (the least-squares form of
 * `minimize-1d.ts` `sharpen`). A step is kept only while the gradient shrinks and the sum stays no higher
 * beyond rounding.
 */
function sharpenFit(r: Residuals, from: Fitted): Fitted {
	let { p, residuals, sumOfSquares: sum } = from
	if (!Number.isFinite(sum) || sum === 0) return from
	const m = residuals.length
	let j = jacobian(r, p, m)
	let g = gradientOf(j, residuals)
	for (let step = 0; step < 6; step++) {
		const a = j[0].map((_, k) => j[0].map((_, l) => j.reduce((s, row) => s + row[k] * row[l], 0)))
		const delta = solveLinear(
			a,
			g.map((v) => -v)
		)
		if (!delta) break
		const next = p.map((v, k) => v + delta[k])
		const nextResiduals = r(next)
		const nextSum = sumOfSquares(nextResiduals)
		if (!noHigher(nextSum, sum)) break
		const nextJ = jacobian(r, next, m)
		const nextG = gradientOf(nextJ, nextResiduals)
		if (!(Math.hypot(...nextG) < Math.hypot(...g))) break
		p = next
		residuals = nextResiduals
		sum = nextSum
		j = nextJ
		g = nextG
	}
	return { p, sumOfSquares: sum, residuals }
}
