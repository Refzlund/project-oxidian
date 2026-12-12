/*
	──────────────────────────────
	   Complex floats and rotations
	──────────────────────────────
	The arithmetic the iterative decompositions (QR, eigenvalues) work in: complex numbers in floating
	point, as plain pairs rather than rich values (they are never an answer until the end), and the Givens
	rotation that zeroes one entry of a column.

	→ NOTE: a real matrix stays real through every rotation here (a rotation of two real numbers is
	  real), so one implementation serves real and complex matrices alike.
*/

/** A complex number in floating point, as the algorithms hold it. */
export interface Pair {
	/** The real part. */
	re: number
	/** The imaginary part (0 for a real number). */
	im: number
}

/** A complex number from its parts. */
export const pair = (re: number, im = 0): Pair => ({ re, im })

/** The sum, difference and product of two complex numbers, and a complex number times a real one. */
export const plus = (a: Pair, b: Pair): Pair => pair(a.re + b.re, a.im + b.im)
export const minus = (a: Pair, b: Pair): Pair => pair(a.re - b.re, a.im - b.im)
export const times = (a: Pair, b: Pair): Pair => pair(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re)
export const scaled = (a: Pair, k: number): Pair => pair(a.re * k, a.im * k)

/** The quotient a / b (Smith's method, so squaring b's parts can't overflow); b must not be 0. */
export function over(a: Pair, b: Pair): Pair {
	if (Math.abs(b.re) >= Math.abs(b.im)) {
		const ratio = b.im / b.re
		const scale = b.re + b.im * ratio
		return pair((a.re + a.im * ratio) / scale, (a.im - a.re * ratio) / scale)
	}
	const ratio = b.re / b.im
	const scale = b.re * ratio + b.im
	return pair((a.re * ratio + a.im) / scale, (a.im * ratio - a.re) / scale)
}

/** The modulus |a| and the conjugate ā. */
export const modulus = (a: Pair): number => Math.hypot(a.re, a.im)
export const conjugate = (a: Pair): Pair => pair(a.re, -a.im)

/** The principal square root (real part ≥ 0). */
export function root(a: Pair): Pair {
	const size = modulus(a)
	if (size === 0) return pair(0)
	const re = Math.sqrt((size + Math.abs(a.re)) / 2)
	const other = a.im / (2 * re)
	return a.re >= 0 ? pair(re, other) : pair(Math.abs(other), a.im < 0 ? -re : re)
}

/** The Frobenius norm of a matrix: the square root of the sum of every entry's squared modulus. */
export function frobenius(matrix: Pair[][]): number {
	let total = 0
	for (const row of matrix) for (const value of row) total += value.re * value.re + value.im * value.im
	return Math.sqrt(total)
}

/** The identity matrix of a size. */
export function identityPairs(size: number): Pair[][] {
	return Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => pair(i === j ? 1 : 0)))
}

/**
 * A Givens rotation G = [[c, s], [−s̄, c]], c real, which maps the column (a, b) to (r, 0). G is unitary,
 * so applying it on the left and Gᴴ on the right is a similarity.
 */
export interface Rotation {
	/** The cosine: real, between 0 and 1. */
	c: number
	/** The sine, complex for complex entries. */
	s: Pair
}

/** The rotation that zeroes b against a. */
export function rotation(a: Pair, b: Pair): Rotation {
	const sizeA = modulus(a)
	const sizeB = modulus(b)
	if (sizeB === 0) return { c: 1, s: pair(0) }
	if (sizeA === 0) return { c: 0, s: scaled(conjugate(b), 1 / sizeB) }
	const length = Math.hypot(sizeA, sizeB)
	// s = (a / |a|) · b̄ / ρ, so the rotated first entry is (a / |a|) · ρ.
	return { c: sizeA / length, s: scaled(times(scaled(a, 1 / sizeA), conjugate(b)), 1 / length) }
}

/**
 * Applies G on the left to rows `i` and `k`, in the columns from `from` up to (not including) `to`.
 * Changes `matrix`.
 */
export function rotateRows(matrix: Pair[][], { c, s }: Rotation, i: number, k: number, from: number, to: number): void {
	const sBar = conjugate(s)
	for (let j = from; j < to; j++) {
		const x = matrix[i][j]
		const y = matrix[k][j]
		matrix[i][j] = plus(scaled(x, c), times(s, y))
		matrix[k][j] = minus(scaled(y, c), times(sBar, x))
	}
}

/**
 * Applies Gᴴ on the right to columns `i` and `k`, in the rows from `from` up to (not including) `to`.
 * Changes `matrix`.
 */
export function rotateColumns(matrix: Pair[][], { c, s }: Rotation, i: number, k: number, from: number, to: number): void {
	const sBar = conjugate(s)
	for (let r = from; r < to; r++) {
		const x = matrix[r][i]
		const y = matrix[r][k]
		matrix[r][i] = plus(scaled(x, c), times(y, sBar))
		matrix[r][k] = minus(scaled(y, c), times(x, s))
	}
}
