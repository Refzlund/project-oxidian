/*
	──────────────────────────────
	        QR decomposition
	──────────────────────────────
	A = QR with Q's columns orthonormal and R upper triangular, by Givens rotations, for real and complex
	matrices alike (`rotation.ts`).

	→ KEY: the reduced form: for an m×n matrix and k = min(m, n), Q is m×k and R is k×n, as NumPy's default.
	→ KEY: R's diagonal is made real and not negative (each column of Q and row of R takes the phase), which
	  makes the decomposition unique for a matrix of full column rank, so an answer doesn't depend on the
	  order rotations happened to run in.
*/

import { identityPairs, modulus, pair, rotateColumns, rotateRows, rotation, scaled, times, conjugate, type Pair } from './rotation'

/** A reduced QR decomposition. */
export interface QR {
	/** m×k, orthonormal columns. */
	q: Pair[][]
	/** k×n, upper triangular, with a real diagonal that isn't negative. */
	r: Pair[][]
}

/** The reduced QR decomposition of an m×n matrix. Doesn't change its input. */
export function qr(matrix: Pair[][]): QR {
	const rows = matrix.length
	const cols = matrix[0].length
	const r = matrix.map((row) => row.map((value) => pair(value.re, value.im)))
	const q = identityPairs(rows)

	for (let col = 0; col < Math.min(rows - 1, cols); col++) {
		for (let row = rows - 1; row > col; row--) {
			const turn = rotation(r[row - 1][col], r[row][col])
			rotateRows(r, turn, row - 1, row, col, cols)
			rotateColumns(q, turn, row - 1, row, 0, rows)
			r[row][col] = pair(0)
		}
	}

	const size = Math.min(rows, cols)
	for (let i = 0; i < size; i++) {
		const diagonal = r[i][i]
		const length = modulus(diagonal)
		if (length === 0) continue
		const phase = scaled(diagonal, 1 / length)
		// Q · diag(phase) · diag(phasē) · R is still A, with R's diagonal now |r_ii|.
		for (let j = 0; j < cols; j++) r[i][j] = times(conjugate(phase), r[i][j])
		for (let j = 0; j < rows; j++) q[j][i] = times(q[j][i], phase)
		r[i][i] = pair(length)
	}
	return { q: q.map((row) => row.slice(0, size)), r: r.slice(0, size) }
}
