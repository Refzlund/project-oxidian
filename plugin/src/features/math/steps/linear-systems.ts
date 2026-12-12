/*
	──────────────────────────────
	   Linear systems: the same solutions
	──────────────────────────────
	How a step of solving a system of linear equations is checked: exactly, by linear algebra. Each equation
	is read as a row `a₁x₁ + … + aₙxₙ = c` of exact fractions; two systems have the same solutions when their
	rows span the same space (the rank of each equals the rank of both together). That is exact and holds for
	a system with no solution too.

	→ NOTE: only linear equations are read (each term a constant, or a constant times one unknown); anything
	  else isn't a row here, and the step isn't checked, so it isn't shown.
*/

import type { Equation } from './statements'
import { combined, isZero, negative, plus, reciprocal, termsOf, times, zero } from './terms'
import type { Exact } from '../value'

/**
 * @description An equation as a row of exact coefficients, one per unknown and the constant last
 * (`2 $a - $b = 3` over a, b is `[2, -1, 3]`).
 * @returns the row, or null when the equation isn't linear in these unknowns
 */
export function linearRow(equation: Equation, names: readonly string[]): Exact[] | null {
	const terms = termsOf({ type: 'binary', op: '-', left: equation.left, right: equation.right })
	const collected = terms && combined(terms)
	if (!collected) return null
	const row: Exact[] = Array.from({ length: names.length + 1 }, () => zero)
	for (const term of collected) {
		if (term.powers.length === 0) {
			row[names.length] = plus(row[names.length], negative(term.coefficient))
			continue
		}
		const [power] = term.powers
		const at = power.base.type === 'symbol' ? names.indexOf(power.base.name) : -1
		if (term.powers.length > 1 || power.exponent !== 1 || at < 0) return null
		row[at] = plus(row[at], term.coefficient)
	}
	return row
}

/** The rank of rows of exact fractions, by Gaussian elimination on a copy. */
function rank(rows: readonly Exact[][]): number {
	const matrix = rows.map((row) => [...row])
	let found = 0
	const columns = matrix[0]?.length ?? 0
	for (let column = 0; column < columns && found < matrix.length; column++) {
		const pivot = matrix.findIndex((row, index) => index >= found && !isZero(row[column]))
		if (pivot < 0) continue
		;[matrix[found], matrix[pivot]] = [matrix[pivot], matrix[found]]
		const inverse = reciprocal(matrix[found][column])
		for (let index = 0; index < matrix.length; index++) {
			if (index === found || isZero(matrix[index][column])) continue
			const factor = times(matrix[index][column], inverse)
			matrix[index] = matrix[index].map((value, k) => plus(value, negative(times(factor, matrix[found][k]))))
		}
		found++
	}
	return found
}

/**
 * @description Whether two systems of linear equations have the same solutions.
 * @returns true when every equation of both is linear in `names` and the rows of each span the same space
 */
export function sameSolutions(a: readonly Equation[], b: readonly Equation[], names: readonly string[]): boolean {
	const rowsOf = (equations: readonly Equation[]) => equations.map((equation) => linearRow(equation, names))
	const first = rowsOf(a)
	const second = rowsOf(b)
	if (first.some((row) => !row) || second.some((row) => !row)) return false
	const left = first as Exact[][]
	const right = second as Exact[][]
	const together = rank([...left, ...right])
	return rank(left) === together && rank(right) === together
}
