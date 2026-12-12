/*
	──────────────────────────────
	   Elimination: LU, determinant, inverse, rank
	──────────────────────────────
	Gaussian elimination with partial pivoting, written once over any `Field` (`field.ts`): plain numbers,
	exact fractions or complex numbers. Sheets' MDETERM and MINVERSE (`sheets/engine/functions/matrix.ts`)
	and the maths functions (`math/functions/linear.ts`) share it, so a determinant is worked out the same
	way wherever it is asked for.

	→ KEY: a matrix is singular when a pivot is negligible next to both its original row and its original
	  column (`Field.negligible`), so rounding left by elimination doesn't count as a value, but a matrix
	  of very different scales (`{1, 1E13; 0, 1}`) isn't mistaken for singular. Exact values have no
	  rounding: a pivot is zero only when it is 0.
	→ NOTE: a negligible pivot that isn't exactly 0 is still divided by, so `factor` is always a true
	  factorization (the LU function shows it); only the determinant, inverse and solving read `singular`.
*/

import type { Field } from './field'

/** An LU factorization PA = LU of an m×n matrix. */
export interface Factored<T> {
	/** U on and above the diagonal, L's multipliers below it (L has a unit diagonal); m×n. */
	lu: T[][]
	/** `order[i]` is the original row now at row i. */
	order: number[]
	/** +1 or −1: the parity of the row swaps. */
	sign: 1 | -1
	/** A pivot was negligible: the matrix has no inverse and its determinant counts as 0. */
	singular: boolean
}

/** The largest magnitude in each row of a matrix. */
function rowScales<T>(field: Field<T>, matrix: T[][]): number[] {
	return matrix.map((row) => Math.max(...row.map((value) => field.size(value))))
}

/** The largest magnitude in one column of a matrix. */
function columnScale<T>(field: Field<T>, matrix: T[][], col: number): number {
	return Math.max(...matrix.map((row) => field.size(row[col])))
}

/**
 * The row from `from` down with the largest pivot in a column; a non-zero one over an exact zero whose
 * magnitude rounds alike (a tiny exact fraction's float can be 0).
 */
function pivotRow<T>(field: Field<T>, lu: T[][], col: number, from: number): number {
	let best = from
	for (let row = from + 1; row < lu.length; row++) {
		const size = field.size(lu[row][col])
		const bestSize = field.size(lu[best][col])
		const better = size > bestSize || (size === bestSize && field.isZero(lu[best][col]) && !field.isZero(lu[row][col]))
		if (better) best = row
	}
	return best
}

/**
 * Factors a matrix as PA = LU with partial pivoting. Doesn't change its input.
 * @param matrix - m×n, in the field's numbers
 */
export function factor<T>(field: Field<T>, matrix: T[][]): Factored<T> {
	const lu = matrix.map((row) => [...row])
	const order = lu.map((_, i) => i)
	const scales = rowScales(field, matrix)
	const steps = Math.min(lu.length, lu[0].length)
	let sign: 1 | -1 = 1
	let singular = false

	for (let col = 0; col < steps; col++) {
		const best = pivotRow(field, lu, col, col)
		if (best !== col) {
			;[lu[col], lu[best]] = [lu[best], lu[col]]
			;[order[col], order[best]] = [order[best], order[col]]
			sign = sign === 1 ? -1 : 1
		}

		const pivot = lu[col][col]
		if (field.negligible(pivot, scales[order[col]], columnScale(field, matrix, col))) singular = true
		// Every entry below a zero pivot is zero too (it is the largest), so there is nothing to eliminate.
		if (field.isZero(pivot)) continue
		for (let row = col + 1; row < lu.length; row++) {
			const multiplier = field.div(lu[row][col], pivot)
			lu[row][col] = multiplier
			for (let k = col + 1; k < lu[0].length; k++) lu[row][k] = field.sub(lu[row][k], field.mul(multiplier, lu[col][k]))
		}
	}
	return { lu, order, sign, singular }
}

/** The determinant of a square matrix; 0 when it is singular. */
export function determinant<T>(field: Field<T>, matrix: T[][]): T {
	const { lu, sign, singular } = factor(field, matrix)
	if (singular) return field.zero
	return lu.reduce((product, row, i) => field.mul(product, row[i]), sign === 1 ? field.one : field.neg(field.one))
}

/**
 * The solution X of AX = B for a square A already factored, column by column: forward substitution with
 * L, then back substitution with U. The caller checks A isn't singular.
 * @param rhs - B, with as many rows as A
 */
export function solveFactored<T>(field: Field<T>, { lu, order }: Factored<T>, rhs: T[][]): T[][] {
	const size = lu.length
	const solution: T[][] = Array.from({ length: size }, () => [])
	for (let col = 0; col < rhs[0].length; col++) {
		const x = order.map((row) => rhs[row][col])
		for (let i = 0; i < size; i++) for (let k = 0; k < i; k++) x[i] = field.sub(x[i], field.mul(lu[i][k], x[k]))
		for (let i = size - 1; i >= 0; i--) {
			for (let k = i + 1; k < size; k++) x[i] = field.sub(x[i], field.mul(lu[i][k], x[k]))
			x[i] = field.div(x[i], lu[i][i])
		}
		for (let i = 0; i < size; i++) solution[i].push(x[i])
	}
	return solution
}

/** The identity matrix of a size, in a field. */
export function identity<T>(field: Field<T>, size: number): T[][] {
	return Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => (i === j ? field.one : field.zero)))
}

/** The inverse of a square matrix, or null when it is singular. */
export function inverse<T>(field: Field<T>, matrix: T[][]): T[][] | null {
	const factored = factor(field, matrix)
	return factored.singular ? null : solveFactored(field, factored, identity(field, matrix.length))
}

/**
 * The rank: how many rows (or columns) are independent, by elimination with column skipping. A pivot
 * counts as zero by the same rule as a singular matrix's, so a square matrix has full rank exactly when
 * its determinant isn't 0.
 */
export function rank<T>(field: Field<T>, matrix: T[][]): number {
	const rows = matrix.map((row) => [...row])
	const origin = rows.map((_, i) => i)
	const scales = rowScales(field, matrix)
	let found = 0
	for (let col = 0; col < rows[0].length && found < rows.length; col++) {
		const best = pivotRow(field, rows, col, found)
		const pivot = rows[best][col]
		if (field.isZero(pivot) || field.negligible(pivot, scales[origin[best]], columnScale(field, matrix, col))) continue
		;[rows[found], rows[best]] = [rows[best], rows[found]]
		;[origin[found], origin[best]] = [origin[best], origin[found]]
		for (let row = found + 1; row < rows.length; row++) {
			const multiplier = field.div(rows[row][col], pivot)
			for (let k = col; k < rows[0].length; k++) rows[row][k] = field.sub(rows[row][k], field.mul(multiplier, rows[found][k]))
		}
		found++
	}
	return found
}

/** The matrix product AB; A's column count must equal B's row count (the caller checks). */
export function multiply<T>(field: Field<T>, left: T[][], right: T[][]): T[][] {
	return left.map((row) =>
		right[0].map((_, col) => {
			let total = field.zero
			for (let k = 0; k < row.length; k++) total = field.add(total, field.mul(row[k], right[k][col]))
			return total
		})
	)
}

/** The transpose; the conjugate transpose when `conjugate` is set (the same matrix outside complex numbers). */
export function transpose<T>(field: Field<T>, matrix: T[][], conjugate = false): T[][] {
	return matrix[0].map((_, col) => matrix.map((row) => (conjugate ? field.conj(row[col]) : row[col])))
}
