/*
	A small dense linear solve for the numerical methods (Newton steps, Levenberg–Marquardt), through the
	linear algebra's own LU with partial pivoting (`math/linear/elimination.ts`) in floats.
*/

import { factor, solveFactored } from '../linear/elimination'
import { realField } from '../linear/field'

/**
 * @description The x that solves Ax = b.
 * @param a - a square matrix, not changed
 * @param b - the right-hand side, as long as a has rows
 * @returns x, or null when A is singular (a negligible pivot) or the answer isn't finite
 */
export function solveLinear(a: readonly (readonly number[])[], b: readonly number[]): number[] | null {
	const factored = factor(
		realField,
		a.map((row) => [...row])
	)
	if (factored.singular) return null
	const x = solveFactored(
		realField,
		factored,
		b.map((v) => [v])
	).map(([v]) => v)
	return x.every(Number.isFinite) ? x : null
}
