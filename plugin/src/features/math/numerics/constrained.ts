/*
	──────────────────────────────
	   Minimising under constraints
	──────────────────────────────
	The lowest point of f where equations hᵢ(x) = 0 and inequalities gⱼ(x) ≤ 0 hold, by the augmented
	Lagrangian method (Powell–Hestenes–Rockafellar): a run of unconstrained minimisations of
	f + Σ λᵢhᵢ + (ρ/2)Σ hᵢ² + (1/2ρ)Σ (max(0, μⱼ + ρgⱼ)² − μⱼ²), the multipliers λ, μ learning the constraints'
	forces between runs and ρ growing only while the constraints aren't converging. Pure.

	→ KEY: bounds on single variables (x ≥ 0) are not constraints here: the caller passes them as the box,
	  which every search keeps to exactly (`minimize-nd.ts` `clamp`).
	→ KEY: the first run starts from all the fixed starts; later runs start where the last ended.
	→ NOTE: a point is feasible when every constraint holds within 1E-9 of the point's size; past 1E-6
	  after the last run, the constraints can't be met together (`infeasible`).
*/

import { levenbergMarquardt, sumOfSquares, type Residuals } from './least-squares'
import { comparable } from './minimize-1d'
import { gradient, minimizeND, type Box, type MinimumND, type NoMinimumND, type VectorFunction } from './minimize-nd'

/** The constraints: each equation's h with h(x) = 0, each inequality's g with g(x) ≤ 0. */
export interface Constraints {
	equalities: readonly VectorFunction[]
	inequalities: readonly VectorFunction[]
}

/** Why there is no constrained minimum. */
export type NoConstrainedMinimum = NoMinimumND | { failure: 'infeasible' }

/** At most this many runs. */
const maxRuns = 40

/**
 * @description How far a point is from meeting the constraints: the largest |hᵢ| and positive gⱼ (NaN, a
 * constraint with no value there, counts as infinitely far).
 */
export function violation(constraints: Constraints, x: readonly number[]): number {
	let worst = 0
	for (const h of constraints.equalities) worst = Math.max(worst, comparable(Math.abs(h(x))))
	for (const g of constraints.inequalities) worst = Math.max(worst, comparable(Math.max(0, g(x))))
	return worst
}

/** The tolerance a constraint is met to at a point: 1E-9 of its size, at least 1E-9. */
export function feasibleWithin(x: readonly number[]): number {
	return 1e-9 * Math.max(1, ...x.map(Math.abs))
}

/**
 * @description The lowest point of f within the box where the constraints hold (see the header).
 * @param f - the function
 * @param n - how many variables
 * @param box - their bounds
 * @param constraints - the equations and inequalities
 * @returns the minimum, or why there is none
 */
export function minimizeConstrained(f: VectorFunction, n: number, box: Box, constraints: Constraints): MinimumND | NoConstrainedMinimum {
	const { equalities, inequalities } = constraints
	const lambda = new Array<number>(equalities.length).fill(0)
	const mu = new Array<number>(inequalities.length).fill(0)
	let rho = 10
	let previous = Number.POSITIVE_INFINITY
	let x: number[] | null = null

	for (let run = 0; run < maxRuns; run++) {
		const penalised: VectorFunction = (point) => {
			let value = f(point)
			for (let i = 0; i < equalities.length; i++) {
				const h = equalities[i](point)
				value += lambda[i] * h + (rho / 2) * h * h
			}
			for (let j = 0; j < inequalities.length; j++) {
				const shifted = Math.max(0, mu[j] + rho * inequalities[j](point))
				value += (shifted * shifted - mu[j] * mu[j]) / (2 * rho)
			}
			return value
		}
		// Later runs start where the last ended, which is near; Newton's sharpening waits for the KKT step.
		const inner = minimizeND(penalised, n, box, x ? { starts: [x], step: 1e-3, sharpen: false } : { sharpen: false })
		if ('failure' in inner) return inner
		x = inner.x

		for (let i = 0; i < equalities.length; i++) lambda[i] += rho * equalities[i](x)
		for (let j = 0; j < inequalities.length; j++) mu[j] = Math.max(0, mu[j] + rho * inequalities[j](x))
		// Infeasibility, and for each inequality how far it is from complementarity (μⱼ > 0 only where gⱼ = 0).
		const off = Math.max(violation(constraints, x), ...inequalities.map((g, j) => Math.abs(Math.min(-g(x!), mu[j] / rho))))
		// Near enough for the KKT step to finish the job; failing that, the runs go on to rounding.
		if (off <= 1e-7 * Math.max(1, ...x.map(Math.abs))) {
			const sharp = sharpenKKT(f, box, constraints, x, lambda, mu)
			if (sharp !== x || off <= feasibleWithin(x) * 1e-3) return { x: sharp, fx: comparable(f(sharp)) }
		}
		if (off > 0.25 * previous) rho = Math.min(rho * 10, 1e12)
		previous = off
	}

	const point = x!
	if (violation(constraints, point) > 1e-6 * Math.max(1, ...point.map(Math.abs))) return { failure: 'infeasible' }
	return { x: point, fx: comparable(f(point)) }
}

/**
 * @description The augmented Lagrangian's answer made sharper by solving the Karush–Kuhn–Tucker conditions
 * at it: the Lagrangian's gradient is 0 in every variable not pressed against a bound, and every equation and
 * active inequality holds exactly. The multipliers' runs leave the constraints met to about 1E-12 and the
 * point a little off; Levenberg–Marquardt on these conditions (`least-squares.ts`) pins both to rounding.
 * Kept only when it stays in the box, meets the constraints at least as well, keeps every inequality's
 * multiplier non-negative and makes the conditions' residual smaller. (It starts at a point that nearly meets
 * the conditions, so Levenberg–Marquardt stays near it.)
 * @param lambda - the equations' multipliers from the runs
 * @param mu - the inequalities' multipliers from the runs
 * @returns the sharper point, or `x` as it was
 */
export function sharpenKKT(f: VectorFunction, box: Box, constraints: Constraints, x: number[], lambda: number[], mu: number[]): number[] {
	const tolerance = feasibleWithin(x)
	const active = constraints.inequalities.map((g, j) => j).filter((j) => mu[j] > 0 || constraints.inequalities[j](x) > -tolerance)
	const parts = [...constraints.equalities, ...active.map((j) => constraints.inequalities[j])]
	const free = x.map((_, i) => i).filter((i) => x[i] > box.lo[i] && x[i] < box.hi[i])
	if (free.length === 0 || free.length + parts.length > 12) return x

	const pointOf = (z: readonly number[]) => {
		const point = [...x]
		free.forEach((i, k) => (point[i] = z[k]))
		return point
	}
	const conditions: Residuals = (z) => {
		const point = pointOf(z)
		const multipliers = z.slice(free.length)
		const lagrangian: VectorFunction = (v) => parts.reduce((sum, c, k) => sum + multipliers[k] * c(v), f(v))
		const slope = gradient(lagrangian, point, box)
		return [...free.map((i) => slope[i]), ...parts.map((c) => c(point))]
	}
	const start = [...free.map((i) => x[i]), ...lambda, ...active.map((j) => mu[j])]
	const before = sumOfSquares(conditions(start))
	const solved = levenbergMarquardt(conditions, start)
	if (!solved || !(solved.sumOfSquares < before)) return x

	const point = pointOf(solved.p)
	const inside = point.every((v, i) => v >= box.lo[i] && v <= box.hi[i])
	// An inequality taken as active whose multiplier comes out negative isn't holding the point back: the
	// minimum is inside it, and pinning the point to it would move it off the minimum.
	const signed = solved.p.slice(free.length + constraints.equalities.length).every((m) => m >= 0)
	// → NOTE: no test reaches this one: Levenberg–Marquardt lowers the conditions' residual, which holds the
	//   constraints' own residuals, so in every case tried the constraints were met better, not worse. It stays
	//   as the contract's last line; a mutant that drops it survives the suite.
	const met = violation(constraints, point) <= Math.max(violation(constraints, x), tolerance * 1e-3)
	return inside && signed && met ? point : x
}
