/*
	──────────────────────────────
	  Singular value decomposition
	──────────────────────────────
	A = U·S·Vᵀ for a real matrix, by one-sided Jacobi rotations (Hestenes): columns are rotated in pairs
	until every two are orthogonal; their lengths are then the singular values. Slower than the
	Golub–Kahan method for large matrices, but simple and accurate to the last digits, which is what a
	note's matrices need.

	→ KEY: the reduced form: for an m×n matrix and k = min(m, n), U is m×k, S is k×k and V is n×k, with the
	  singular values in S's diagonal from largest to smallest.
	→ KEY: a singular value that is rounding next to the largest (a rank-deficient matrix) is 0, and its
	  column of U is completed to an orthonormal set, so U's columns are always orthonormal.
	→ NOTE: each column of V has its largest entry positive (U's column flips with it): a singular vector
	  pair is only defined up to sign, and a fixed rule keeps answers stable.
*/

/** A reduced singular value decomposition. */
export interface SVD {
	/** m×k, orthonormal columns. */
	u: number[][]
	/** The k singular values, largest first. */
	values: number[]
	/** n×k, orthonormal columns. */
	v: number[][]
}

/** Machine epsilon: the gap between 1 and the next float. */
const epsilon = Number.EPSILON

/** Sweeps over every pair of columns allowed before giving up; Jacobi converges in far fewer. */
const maxSweeps = 60

/**
 * The reduced singular value decomposition of a real m×n matrix (see the header).
 * @returns null when the rotations don't converge, which no matrix met in testing does
 */
export function svd(matrix: number[][]): SVD | null {
	let found: SVD | null
	if (matrix.length < matrix[0].length) {
		// Aᵀ = U S Vᵀ, so A = V S Uᵀ.
		const turned = tall(matrix[0].map((_, col) => matrix.map((row) => row[col])))
		found = turned && { u: turned.v, values: turned.values, v: turned.u }
	} else found = tall(matrix)
	return found && signed(found)
}

/** The decomposition of a matrix with at least as many rows as columns, before the sign rule. */
function tall(matrix: number[][]): SVD | null {
	const rows = matrix.length
	const cols = matrix[0].length
	const u = matrix.map((row) => [...row])
	const v = Array.from({ length: cols }, (_, i) => Array.from({ length: cols }, (_, j) => (i === j ? 1 : 0)))
	if (!orthogonalise(u, v)) return null

	const lengths = Array.from({ length: cols }, (_, col) => Math.hypot(...u.map((row) => row[col])))
	const order = lengths.map((_, i) => i).sort((a, b) => lengths[b] - lengths[a])
	const tolerance = (lengths[order[0]] || 0) * epsilon * Math.max(rows, cols)

	const values: number[] = []
	const left: number[][] = []
	const right: number[][] = []
	for (const col of order) {
		const length = lengths[col] > tolerance ? lengths[col] : 0
		values.push(length)
		left.push(length > 0 ? u.map((row) => row[col] / length) : completion(left, rows))
		right.push(v.map((row) => row[col]))
	}
	return { u: columnsToMatrix(left, rows), values, v: columnsToMatrix(right, cols) }
}

/** The sign rule in the header: each column of V has its largest entry positive (the first of equals), U's column flipping with it. */
function signed({ u, values, v }: SVD): SVD {
	const flips = values.map((_, col) => {
		const column = v.map((row) => row[col])
		const largest = Math.max(...column.map(Math.abs))
		return (column.find((value) => Math.abs(value) >= largest * (1 - 1e-9)) ?? 1) < 0 ? -1 : 1
	})
	const flipped = (matrix: number[][]) => matrix.map((row) => row.map((value, col) => value * flips[col] + 0))
	return { u: flipped(u), values, v: flipped(v) }
}

/**
 * Rotates pairs of U's columns until every two are orthogonal (to rounding), applying each rotation to V
 * too. Changes `u` and `v`.
 * @returns false when it doesn't converge in `maxSweeps` sweeps
 */
function orthogonalise(u: number[][], v: number[][]): boolean {
	const cols = u[0].length
	// A column this short is rounding next to the matrix (a rank-deficient one's): rotating it against
	// another only stirs the noise, and the relative test below would never pass.
	const negligible = (epsilon * Math.hypot(...u.flat())) ** 2
	for (let sweep = 0; sweep < maxSweeps; sweep++) {
		let rotated = false
		for (let p = 0; p < cols; p++) {
			for (let q = p + 1; q < cols; q++) {
				let alpha = 0
				let beta = 0
				let gamma = 0
				for (const row of u) {
					alpha += row[p] * row[p]
					beta += row[q] * row[q]
					gamma += row[p] * row[q]
				}
				if (gamma === 0 || Math.abs(gamma) <= epsilon * Math.sqrt(alpha * beta) || Math.min(alpha, beta) <= negligible) continue
				rotated = true
				const zeta = (beta - alpha) / (2 * gamma)
				const t = (zeta >= 0 ? 1 : -1) / (Math.abs(zeta) + Math.hypot(1, zeta))
				const c = 1 / Math.hypot(1, t)
				const s = c * t
				for (const row of [...u, ...v]) {
					const x = row[p]
					const y = row[q]
					row[p] = c * x - s * y
					row[q] = s * x + c * y
				}
			}
		}
		if (!rotated) return true
	}
	return false
}

/**
 * A unit vector orthogonal to every column found so far: the unit vector of the axis that stays longest
 * once those columns are taken out of it (Gram–Schmidt), for a zero singular value's column of U.
 */
function completion(columns: number[][], rows: number): number[] {
	let best: number[] = []
	let bestLength = -1
	for (let axis = 0; axis < rows; axis++) {
		const candidate = Array.from({ length: rows }, (_, i) => (i === axis ? 1 : 0))
		for (const column of columns) {
			const along = column[axis]
			for (let i = 0; i < rows; i++) candidate[i] -= along * column[i]
		}
		const length = Math.hypot(...candidate)
		if (length > bestLength + 1e-12) {
			best = candidate
			bestLength = length
		}
	}
	return best.map((value) => value / bestLength)
}

/** Columns (each a list of entries) as a row-major matrix. */
function columnsToMatrix(columns: number[][], rows: number): number[][] {
	return Array.from({ length: rows }, (_, i) => columns.map((column) => column[i]))
}
