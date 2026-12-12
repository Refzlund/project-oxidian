/*
	──────────────────────────────
	   Eigenvalues and eigenvectors
	──────────────────────────────
	A square matrix's eigenvalues λ and eigenvectors v (Av = λv), in floating point, ordered by real part
	and then by imaginary part, each eigenvector of length 1 in the column of its eigenvalue.

	Two methods, by the matrix:
	- **Real symmetric**: Jacobi rotations. Its eigenvalues are real and its eigenvectors orthonormal, even
	  where an eigenvalue repeats (the identity's are the unit vectors).
	- **Any other**, complex ones included: the Schur form A = QTQᴴ, T upper triangular, by Hessenberg
	  reduction and shifted QR steps in complex arithmetic; T's diagonal holds the eigenvalues, and each
	  eigenvector is found by back substitution in T (as LAPACK's ZTREVC does).

	→ KEY: a part below n machine epsilons of the matrix's size (its backward error, what any stable method
	  leaves) is 0: `EIGENVALUES({1, 2, 3; 4, 5, 6; 7, 8, 9})` has 0, not 1.6E-16, while `{1E8, 0; 0, 1E-7}`
	  keeps its 1E-7.
	→ KEY: a real matrix's answers keep a real matrix's structure, which complex steps only approximate: its
	  non-real eigenvalues come as exact conjugate pairs (`conjugatePairs`; one left over is real), and its
	  real eigenvalues have real eigenvectors (`realEigenvectors`), as NumPy gives.
	→ GOTCHA: a matrix without enough independent eigenvectors (`{1, 1; 0, 1}`, "defective") gives columns
	  that repeat, as LAPACK and NumPy do: there is no eigenvector to give.
	→ NOTE: each vector's sign (its phase, for complex ones) is chosen so its largest entry is real and
	  positive: an eigenvector is only defined up to that factor, and a fixed rule keeps answers stable.
*/

import {
	conjugate,
	frobenius,
	identityPairs,
	minus,
	modulus,
	over,
	pair,
	plus,
	root,
	rotateColumns,
	rotateRows,
	rotation,
	scaled,
	times,
	type Pair
} from './rotation'

/** Every eigenvalue of a matrix with its eigenvector, in order. */
export interface Eigen {
	/** The eigenvalues, ordered by real part, then by imaginary part. */
	values: Pair[]
	/** `vectors[i]` is the unit eigenvector of `values[i]`. */
	vectors: Pair[][]
}

/** Machine epsilon: the gap between 1 and the next float. */
const epsilon = Number.EPSILON

/** Shifted QR steps allowed per eigenvalue before the matrix counts as not converging. */
const stepsPerValue = 60

/**
 * The eigenvalues and eigenvectors of a square matrix (the header says how).
 * @returns null when the QR steps don't converge (no matrix met in testing), or an entry is too large to measure
 */
export function eigen(matrix: Pair[][]): Eigen | null {
	const real = matrix.every((row) => row.every((value) => value.im === 0))
	const symmetric = real && matrix.every((row, i) => row.every((value, j) => value.re === matrix[j][i].re))
	const size = frobenius(matrix)
	// Entries past a float's range (1E308) leave no size to measure rounding against.
	if (!Number.isFinite(size)) return null
	const found = symmetric ? jacobi(matrix.map((row) => row.map((value) => value.re))) : schur(matrix)
	if (!found) return null
	return tidy(found, size, real)
}

/*
	──────────────────────────────
	      Real symmetric: Jacobi
	──────────────────────────────
*/

/** Jacobi's method on a real symmetric matrix: rotations zeroing the off-diagonal until it is rounding. */
function jacobi(matrix: number[][]): Eigen | null {
	const size = matrix.length
	const a = matrix.map((row) => [...row])
	const v = Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => (i === j ? 1 : 0)))
	const total = Math.hypot(...a.flat())

	for (let sweep = 0; sweep < 100; sweep++) {
		let off = 0
		for (let p = 0; p < size; p++) for (let q = p + 1; q < size; q++) off += a[p][q] * a[p][q]
		if (Math.sqrt(off) <= epsilon * total) return symmetricAnswer(a, v)

		for (let p = 0; p < size; p++) {
			for (let q = p + 1; q < size; q++) {
				if (a[p][q] === 0) continue
				const theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
				const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.hypot(theta, 1))
				const c = 1 / Math.hypot(t, 1)
				const s = t * c
				rotatePlane(a, v, p, q, c, s)
			}
		}
	}
	return null
}

/** Applies one Jacobi rotation in the (p, q) plane: A ← JᵀAJ and V ← VJ. Changes `a` and `v`. */
function rotatePlane(a: number[][], v: number[][], p: number, q: number, c: number, s: number): void {
	for (const row of [...a, ...v]) {
		const x = row[p]
		const y = row[q]
		row[p] = c * x - s * y
		row[q] = s * x + c * y
	}
	for (let k = 0; k < a.length; k++) {
		const x = a[p][k]
		const y = a[q][k]
		a[p][k] = c * x - s * y
		a[q][k] = s * x + c * y
	}
}

/** The eigenvalues on a diagonalised matrix's diagonal, with the columns of V as their eigenvectors. */
function symmetricAnswer(a: number[][], v: number[][]): Eigen {
	return {
		values: a.map((row, i) => pair(row[i])),
		vectors: a.map((_, col) => v.map((row) => pair(row[col])))
	}
}

/*
	──────────────────────────────
	     Any matrix: Schur form
	──────────────────────────────
*/

/** The Schur form by Hessenberg reduction and shifted QR, then the eigenvectors from it. */
function schur(matrix: Pair[][]): Eigen | null {
	const size = matrix.length
	const t = matrix.map((row) => row.map((value) => pair(value.re, value.im)))
	const q = identityPairs(size)
	hessenberg(t, q)
	if (!triangularise(t, q)) return null
	return { values: t.map((row, i) => row[i]), vectors: t.map((_, k) => schurVector(t, q, k)) }
}

/** Reduces a matrix to upper Hessenberg form (zeros below the subdiagonal) by a similarity. Changes `t` and `q`. */
function hessenberg(t: Pair[][], q: Pair[][]): void {
	const size = t.length
	for (let col = 0; col < size - 2; col++) {
		for (let row = size - 1; row > col + 1; row--) {
			const turn = rotation(t[row - 1][col], t[row][col])
			rotateRows(t, turn, row - 1, row, col, size)
			rotateColumns(t, turn, row - 1, row, 0, size)
			rotateColumns(q, turn, row - 1, row, 0, size)
			t[row][col] = pair(0)
		}
	}
}

/**
 * Shifted QR steps on a Hessenberg matrix until it is upper triangular, keeping T = QᴴAQ. Each step
 * works on the bottom block not yet split off, with Wilkinson's shift (and now and then an exceptional
 * one, so a step can't cycle). Changes `t` and `q`.
 * @returns false when it doesn't converge in `stepsPerValue` steps per eigenvalue
 */
function triangularise(t: Pair[][], q: Pair[][]): boolean {
	const size = t.length
	const scale = frobenius(t) || 1
	let steps = 0
	let sinceSplit = 0
	let hi = size - 1

	while (hi > 0) {
		const lo = blockStart(t, hi, scale)
		if (lo === hi) {
			hi--
			sinceSplit = 0
			continue
		}
		if (++steps > stepsPerValue * size) return false
		sinceSplit++
		const shift = sinceSplit % 11 === 10 ? plus(t[hi][hi], pair(modulus(t[hi][hi - 1]))) : wilkinson(t, hi)
		qrStep(t, q, lo, hi, shift)
	}
	return true
}

/** Where the unreduced block ending at `hi` starts: below a subdiagonal entry that is rounding (set to 0). */
function blockStart(t: Pair[][], hi: number, scale: number): number {
	for (let row = hi; row > 0; row--) {
		const beside = modulus(t[row - 1][row - 1]) + modulus(t[row][row]) || scale
		if (modulus(t[row][row - 1]) <= epsilon * beside) {
			t[row][row - 1] = pair(0)
			return row
		}
	}
	return 0
}

/** Wilkinson's shift: the eigenvalue of the trailing 2×2 block nearer its bottom-right entry. */
function wilkinson(t: Pair[][], hi: number): Pair {
	const a = t[hi - 1][hi - 1]
	const b = t[hi - 1][hi]
	const c = t[hi][hi - 1]
	const d = t[hi][hi]
	const half = scaled(minus(a, d), 0.5)
	const spread = root(plus(times(half, half), times(b, c)))
	const middle = scaled(plus(a, d), 0.5)
	const first = plus(middle, spread)
	const second = minus(middle, spread)
	return modulus(minus(first, d)) <= modulus(minus(second, d)) ? first : second
}

/**
 * One explicitly shifted QR step on the block `lo`…`hi`: T − μI = GR, then RG + μI, with every rotation
 * also applied to the rest of T and to Q, so T stays QᴴAQ. Changes `t` and `q`.
 */
function qrStep(t: Pair[][], q: Pair[][], lo: number, hi: number, shift: Pair): void {
	const size = t.length
	for (let k = lo; k <= hi; k++) t[k][k] = minus(t[k][k], shift)
	const turns = []
	for (let k = lo; k < hi; k++) {
		const turn = rotation(t[k][k], t[k + 1][k])
		rotateRows(t, turn, k, k + 1, k, size)
		t[k + 1][k] = pair(0)
		turns.push(turn)
	}
	turns.forEach((turn, i) => {
		const k = lo + i
		rotateColumns(t, turn, k, k + 1, 0, k + 2)
		rotateColumns(q, turn, k, k + 1, 0, size)
	})
	for (let k = lo; k <= hi; k++) t[k][k] = plus(t[k][k], shift)
}

/**
 * The eigenvector of T's k-th eigenvalue, as a vector of A: back substitution for (T − λI)y = 0 with
 * y_k = 1, then Qy. A denominator that is rounding is replaced by a tiny one, as LAPACK does.
 */
function schurVector(t: Pair[][], q: Pair[][], k: number): Pair[] {
	const size = t.length
	const lambda = t[k][k]
	const smallest = Math.max(epsilon * frobenius(t), Number.MIN_VALUE)
	const y: Pair[] = Array.from({ length: size }, (_, i) => pair(i === k ? 1 : 0))
	for (let i = k - 1; i >= 0; i--) {
		let sum = pair(0)
		for (let j = i + 1; j <= k; j++) sum = plus(sum, times(t[i][j], y[j]))
		let denominator = minus(t[i][i], lambda)
		if (modulus(denominator) < smallest) denominator = pair(smallest)
		y[i] = scaled(over(sum, denominator), -1)
	}
	return q.map((row) => row.reduce((total, value, j) => plus(total, times(value, y[j])), pair(0)))
}

/*
	──────────────────────────────
	        Tidying the answer
	──────────────────────────────
*/

/** How close two real parts may be, relative to themselves (plus rounding), and still count as the same. */
const sameRealPart = 1e-9

/** How long a part of a real eigenvector must stay, out of 1, once a group's earlier vectors are taken out of it, to count as new. */
const independent = 1e-6

/** An eigenvalue with its eigenvector, while the answer is tidied. */
interface EigenPair {
	value: Pair
	vector: Pair[]
}

/**
 * The eigenvalues ordered, rounding set to 0, a real matrix's real eigenvalues given real eigenvectors, and each
 * vector of length 1 with its largest entry real and positive (the header's rules).
 * @param size - the matrix's Frobenius norm, which an eigenvalue's rounding is measured against
 * @param real - whether the matrix is real
 */
function tidy({ values, vectors }: Eigen, size: number, real: boolean): Eigen {
	const noise = values.length * epsilon * (size || 1)
	const pairs: EigenPair[] = values.map((value, i) => ({ value: pair(rounding(value.re, noise), rounding(value.im, noise)), vector: vectors[i] }))
	if (real) conjugatePairs(pairs)
	// Real parts within rounding of each other count as equal, so 1 − i, 1 and 1 + i keep that order: rounding can
	// leave the real one at 0.9999999999999998, which would otherwise seat it before 1 − i.
	pairs.sort((a, b) => (sameReal(a.value.re, b.value.re, noise) ? a.value.im - b.value.im : a.value.re - b.value.re))
	if (real) realEigenvectors(pairs, noise)
	return { values: pairs.map((entry) => entry.value), vectors: pairs.map((entry) => unitVector(entry.vector)) }
}

/** A part that is rounding next to a tolerance, as 0. */
const rounding = (part: number, tolerance: number): number => (Math.abs(part) <= tolerance ? 0 : part)

/**
 * Makes a real matrix's non-real eigenvalues exact conjugate pairs: each, the most clearly complex first, is
 * matched with the remaining value nearest its conjugate, and both take their mean (the second's eigenvector
 * the conjugate of the first's, as Av̄ = λ̄v̄). One left without a partner is real: a real matrix can't have an
 * odd number of non-real eigenvalues, so its imaginary part was rounding (a repeated eigenvalue's, as
 * `{0, 1, 0; 3, 1, 1; 23, -10, 5}`'s triple 2 comes out). Changes the pairs.
 */
function conjugatePairs(pairs: EigenPair[]): void {
	const open = pairs.filter((entry) => entry.value.im !== 0).sort((a, b) => Math.abs(b.value.im) - Math.abs(a.value.im))
	while (open.length > 0) {
		const first = open.shift() as EigenPair
		const distance = (other: EigenPair) => modulus(minus(other.value, conjugate(first.value)))
		const nearest = open.reduce<EigenPair | null>((best, other) => (best === null || distance(other) < distance(best) ? other : best), null)
		if (!nearest) {
			first.value = pair(first.value.re)
			continue
		}
		open.splice(open.indexOf(nearest), 1)
		const re = (first.value.re + nearest.value.re) / 2
		const im = (Math.abs(first.value.im) + Math.abs(nearest.value.im)) / 2
		const sign = first.value.im > 0 ? 1 : -1
		first.value = pair(re, sign * im)
		nearest.value = pair(re, -sign * im)
		nearest.vector = first.vector.map(conjugate)
	}
}

/** Whether two real parts count as the same: within `sameRealPart` of the larger, plus rounding. */
const sameReal = (a: number, b: number, noise: number): boolean => Math.abs(a - b) <= sameRealPart * Math.max(Math.abs(a), Math.abs(b)) + noise

/**
 * Gives a real matrix's real eigenvalues real eigenvectors. Complex QR steps can return a genuinely complex
 * combination from a real eigenspace (where an eigenvalue repeats beside a complex pair), not just rounding.
 * For a real λ of a real A, Av = λv holds for v's real part and its imaginary part alike, so the parts span the
 * eigenspace: each group of equal real eigenvalues gets an orthonormal basis of its vectors' parts (largest
 * first), one vector per member; a defective group, with fewer independent parts than members, repeats its last.
 * Changes the pairs' vectors; the pairs must be ordered, so equal eigenvalues are next to each other.
 */
function realEigenvectors(pairs: EigenPair[], noise: number): void {
	let start = 0
	while (start < pairs.length) {
		let end = start + 1
		const value = pairs[start].value
		if (value.im !== 0) {
			start = end
			continue
		}
		while (end < pairs.length && pairs[end].value.im === 0 && sameReal(value.re, pairs[end].value.re, noise)) end++
		const basis = realBasis(pairs.slice(start, end).map((entry) => entry.vector))
		for (let i = start; i < end; i++) pairs[i].vector = basis[Math.min(i - start, basis.length - 1)].map((entry) => pair(entry))
		start = end
	}
}

/**
 * An orthonormal basis of vectors' real and imaginary parts, each part measured against its vector's length,
 * the longest first (Gram–Schmidt), up to one vector per vector given. Never empty: one part of a vector is at
 * least 1/√2 of it.
 */
function realBasis(vectors: Pair[][]): number[][] {
	const parts = vectors.flatMap((vector) => {
		const length = Math.hypot(...vector.map(modulus)) || 1
		return [vector.map((entry) => entry.re / length), vector.map((entry) => entry.im / length)]
	})
	parts.sort((a, b) => Math.hypot(...b) - Math.hypot(...a))
	const basis: number[][] = []
	for (const part of parts) {
		if (basis.length === vectors.length) break
		const rest = [...part]
		for (const kept of basis) {
			const along = kept.reduce((total, entry, i) => total + entry * rest[i], 0)
			for (let i = 0; i < rest.length; i++) rest[i] -= along * kept[i]
		}
		const length = Math.hypot(...rest)
		if (length > independent) basis.push(rest.map((entry) => entry / length))
	}
	return basis
}

/** A vector scaled to length 1 with its largest entry real and positive, and parts that are rounding next to 1 as 0. */
function unitVector(vector: Pair[]): Pair[] {
	const largest = Math.max(...vector.map(modulus))
	// The first entry within rounding of the largest, so noise between two equal entries can't swap which leads.
	const lead = vector.find((value) => modulus(value) >= largest * (1 - 1e-9)) ?? pair(1)
	const phase = scaled(conjugate(lead), 1 / (modulus(lead) || 1))
	const turned = vector.map((value) => times(value, phase))
	const length = Math.hypot(...turned.map(modulus)) || 1
	// Wider than an eigenvalue's: a defective eigenvalue's back substitution divides by eps·‖T‖ (`schurVector`),
	// which leaves a few epsilons, not one, beside the vector's 1.
	const noise = 64 * epsilon
	return turned.map((value) => pair(rounding(value.re / length, noise), rounding(value.im / length, noise)))
}
