/*
	──────────────────────────────
	   Matrices and vectors
	──────────────────────────────
	Linear algebra under maths names, beside Sheets' own MMULT, MDETERM, MINVERSE, MUNIT
	(`sheets/engine/functions/matrix.ts`) and TRANSPOSE: the product, determinant, inverse, trace, rank, dot and cross
	products, norms, solving a linear system, powers, and the LU, QR and singular value decompositions
	and eigenvalues. A matrix is a range or an array (`{1, 2; 3, 4}`); a vector is one row or one column.

	→ KEY: these work in the numbers the matrix holds (`math/linear/field.ts`): exactly for exact values,
	  in complex numbers for complex ones, and in decimals otherwise, so `DET({1, 2; 3, 4})` is -2 and
	  `EXACTLY(INV({1, 2; 3, 4}))` is `{-2, 1; 3/2, -1/2}`. Sheets' functions keep Sheets' answers (Math Q7).
	→ KEY: `*` stays element by element everywhere, as in Sheets (Math Q8); MATMUL (or MMULT) is the matrix
	  product and MPOWER the matrix power.
	→ NOTE: QR, SVD and the eigenvalues are worked out in decimals (an exact matrix's are, in general, not
	  fractions); SVD takes real matrices only.
	→ NOTE: no name here is Google Sheets' (`registry-names.test.ts`): Sheets' RANK and NORM.DIST are why the
	  rank is MRANK; NORM is free, as Sheets has only NORM.DIST and its family.
	→ GOTCHA: everything here runs while a note is typed. In decimals, elimination is O(n³) like Sheets'
	  MMULT and MPOWER is bounded by `maxPowerWork`; exact work grows with its fractions, so it is costed
	  first and past `maxExactWork` done in decimals; the iterative decompositions stop at
	  `maxIterativeSize` rows or columns.
*/

import { isCellError, type CellError } from '../../sheets/model'
import { define, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import { err, simplify, toMatrix, toNumber, toScalar, type Scalar, type Value } from '../../sheets/engine/values'
import { bitLength, exactToNumber } from '../kinds/exact'
import { determinant, factor, identity, inverse, multiply, rank, solveFactored, transpose } from '../linear/elimination'
import { eigen } from '../linear/eigen'
import { complexField, entryOf, fieldFor, inField, matrixAnswer, realField, type Entries, type Entry, type Field } from '../linear/field'
import { qr } from '../linear/qr'
import { conjugate, pair, plus, times, type Pair } from '../linear/rotation'
import { svd } from '../linear/svd'
import { complex, gcd, type Exact } from '../value'

/**
 * The most rows or columns QR, SVD, the eigenvalues and NORM's 2-norm take: larger would freeze typing (see the
 * header). Measured at 100 × 100, a non-symmetric EIGENVALUES took 387 ms; the cost grows as n³, so 50 is about 50 ms.
 */
export const maxIterativeSize = 50

/*
	──────────────────────────────
	          Arguments
	──────────────────────────────
*/

/** A matrix argument's elements as linear algebra reads them (`entryOf`), or the first error in it. */
function matrixArgument(value: Value, fn: string, position: number): Entries | CellError {
	const rows: Entries = []
	for (const row of toMatrix(value)) {
		const line: Entry[] = []
		for (const cell of row) {
			const entry = entryOf(cell, fn, position)
			if (isCellError(entry)) return entry
			line.push(entry)
		}
		rows.push(line)
	}
	return rows
}

/** A square matrix argument, or `#VALUE!` when it isn't square. */
function squareArgument(value: Value, fn: string, position = 1): Entries | CellError {
	const matrix = matrixArgument(value, fn, position)
	if (isCellError(matrix)) return matrix
	if (matrix.length !== matrix[0].length) {
		return err('#VALUE!', `Function ${fn} parameter ${position} must be a square matrix. It has ${matrix.length} rows and ${matrix[0].length} columns.`)
	}
	return matrix
}

/** A vector argument. */
interface Vector {
	/** Its elements, in order. */
	entries: Entry[]
	/** Whether it was written as a column (CROSS answers in the same orientation). */
	column: boolean
}

/** A vector argument (one row or one column), or `#VALUE!` for a matrix of more. */
function vectorArgument(value: Value, fn: string, position: number): Vector | CellError {
	const matrix = matrixArgument(value, fn, position)
	if (isCellError(matrix)) return matrix
	if (matrix.length === 1) return { entries: matrix[0], column: false }
	if (matrix[0].length === 1) return { entries: matrix.map((row) => row[0]), column: true }
	return err(
		'#VALUE!',
		`Function ${fn} parameter ${position} must be a vector: one row or one column. It has ${matrix.length} rows and ${matrix[0].length} columns.`
	)
}

/**
 * Which part of a decomposition is asked for: one of `parts`, in any case.
 * @returns the part in upper case, `fallback` when the argument was left out, or `#VALUE!`
 */
function partArgument(args: Value[], index: number, fn: string, parts: readonly string[], fallback?: string): string | CellError {
	if (index >= args.length) return fallback ?? err('#VALUE!', `Function ${fn} needs the part to return: ${listed(parts)}.`)
	const scalar = toScalar(args[index])
	if (isCellError(scalar)) return scalar
	const part = typeof scalar === 'string' ? scalar.trim().toUpperCase() : ''
	if (parts.includes(part)) return part
	return err('#VALUE!', `Function ${fn} parameter ${index + 1} must be ${listed(parts)}.`)
}

/** Parts as a message lists them: `"L", "U" or "P"`. */
function listed(parts: readonly string[]): string {
	const quoted = parts.map((part) => `"${part}"`)
	return quoted.length === 1 ? quoted[0] : `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`
}

/** `#NUM!` for a matrix the iterative decompositions won't take while typing (`maxIterativeSize`), else null. */
function tooLarge(matrix: Entries, fn: string): CellError | null {
	if (matrix.length <= maxIterativeSize && matrix[0].length <= maxIterativeSize) return null
	return err(
		'#NUM!',
		`Function ${fn} takes matrices of up to ${maxIterativeSize} rows and columns while a note is typed. This one has ${matrix.length} rows and ${matrix[0].length} columns.`
	)
}

/*
	──────────────────────────────
	        Fields and answers
	──────────────────────────────
*/

/**
 * Runs a calculation in the field its matrices call for (`fieldFor`), with each matrix read into it; an exact
 * calculation whose work (`work`) is past `maxExactWork` runs in decimals instead.
 * @param run - the calculation, written once for every field
 * @param work - its exact work, from the widest number's bits and whether every number is whole (`exactWork`)
 */
function inItsField<R>(matrices: readonly Entries[], run: <T>(field: Field<T>, ...read: T[][][]) => R, work: ExactWork): R {
	let field = fieldFor(matrices) as Field<unknown>
	if (field.kind === 'exact' && exactWork(matrices, work) > maxExactWork) field = realField as Field<unknown>
	return run(field, ...matrices.map((matrix) => inField(field, matrix)))
}

/*
	──────────────────────────────
	          Exact work
	──────────────────────────────
	Exact fractions grow as they are worked with, and each operation reduces one by a gcd, so an exact answer
	can cost far more than the same answer in decimals: a 40 × 40 exact inverse once took a second. Every exact
	calculation is costed before it runs; past `maxExactWork` it is worked out in decimals instead, as any
	other answer is (Math Q5).
*/

/**
 * The most exact work done while a note is typed, in units of one exact product of small whole numbers, about
 * 0.5 µs: so about 25 ms. Measured on a desktop: an exact 20 × 20 inverse (78,000 units) took 49 ms, a 15 × 15
 * one (18,500) 14 ms, a 50 × 50 product (125,000) 57 ms.
 */
const maxExactWork = 50_000

/** A calculation's exact work from its numbers' widest bits and whether all of them are whole. */
type ExactWork = (bits: number, whole: boolean) => number

/**
 * The cost of one exact operation on numbers of so many bits, in `maxExactWork`'s units: a whole number's
 * product grows with its words; a fraction's, with their square, as its gcd does.
 */
function exactOperation(bits: number, whole: boolean): number {
	const words = Math.max(1, bits / 64)
	return whole ? words : words ** 2
}

/** The exact work of a calculation over matrices (`ExactWork`), from their widest number. */
function exactWork(matrices: readonly Entries[], work: ExactWork): number {
	let bits = 1
	let whole = true
	for (const matrix of matrices) {
		for (const row of matrix) {
			for (const entry of row) {
				// Only exact values and whole floats reach an exact field (`fieldFor`).
				const value = typeof entry === 'number' ? { num: BigInt(entry), den: 1n } : (entry as Exact)
				bits = Math.max(bits, bitLength(value.num) + bitLength(value.den))
				whole &&= value.den === 1n
			}
		}
	}
	return work(bits, whole)
}

/**
 * Elimination's exact work on an n × n matrix: n³ operations on numbers that grow to about n times the
 * entries' bits (Hadamard's bound on a determinant), fractions all once anything is divided. Each costs about
 * four products of whole numbers, as measured (a sum of fractions is three products and a gcd).
 */
const eliminationWork =
	(size: number): ExactWork =>
	(bits) =>
		4 * size ** 3 * exactOperation(size * bits, false)

/** A product's exact work: rows × inner × columns operations on numbers twice the entries' bits. */
const productWork =
	(rows: number, inner: number, cols: number): ExactWork =>
	(bits, whole) =>
		rows * inner * cols * exactOperation(2 * bits + Math.log2(inner), whole)

/** Work too small to cost: a handful of operations (a trace, a dot or a cross product). */
const littleWork: ExactWork = () => 0

/** A matrix as an answer: 1×1 as its one value, and an element that isn't finite as `#NUM!`. */
function answer<T>(field: Field<T>, matrix: T[][]): Value {
	const scalars = matrixAnswer(field, matrix)
	return isCellError(scalars) ? scalars : simplify(scalars)
}

/** A matrix of entries as complex floats, for the decompositions that iterate. */
function asPairs(matrix: Entries): Pair[][] {
	return matrix.map((row) =>
		row.map((entry) => (typeof entry === 'number' ? pair(entry) : entry.kind === 'exact' ? pair(exactToNumber(entry)) : pair(entry.re, entry.im)))
	)
}

/** Whether any element of a matrix is complex. */
const holdsComplex = (matrix: Entries): boolean => matrix.some((row) => row.some((entry) => typeof entry !== 'number' && entry.kind === 'complex'))

/**
 * A float pair as an answer: a complex value for a complex matrix's answers (a complex answer stays complex,
 * `kinds/complex.ts`); for a real matrix's, a number unless it has an imaginary part (a complex eigenvalue).
 */
function pairScalar(value: Pair, isComplex: boolean): Scalar {
	if (!isComplex && value.im === 0) return realField.scalar(value.re)
	return complexField.scalar(complex(value.re, value.im))
}

/** A matrix of float pairs as an answer (see `pairScalar`). */
function pairsAnswer(matrix: Pair[][], isComplex: boolean): Value {
	const scalars: Scalar[][] = []
	for (const row of matrix) {
		const line = row.map((value) => pairScalar(value, isComplex))
		const failure = line.find(isCellError)
		if (failure) return failure
		scalars.push(line)
	}
	return simplify(scalars)
}

/*
	──────────────────────────────
	        Products and powers
	──────────────────────────────
*/

/** MATMUL: the product of two or more matrices, left to right. */
function matmul(args: Value[]): Value {
	const matrices: Entries[] = []
	for (const [i, arg] of args.entries()) {
		const matrix = matrixArgument(arg, 'MATMUL', i + 1)
		if (isCellError(matrix)) return matrix
		matrices.push(matrix)
	}
	for (let i = 1; i < matrices.length; i++) {
		const columns = matrices[i - 1][0].length
		const rows = matrices[i].length
		// Each product so far has as many columns as its last matrix.
		if (columns !== rows) {
			const left = i === 1 ? 'parameter 1' : `parameter ${i}`
			return err('#VALUE!', `Function MATMUL ${left} has ${columns} columns but parameter ${i + 1} has ${rows} rows. They must be equal.`)
		}
	}
	// Each product of the chain, on numbers widening as it goes.
	const work: ExactWork = (bits, whole) =>
		matrices.slice(1).reduce((total, next, i) => total + productWork(matrices[0].length, next.length, next[0].length)((i + 1) * bits, whole), 0)
	return inItsField(
		matrices,
		(field, first, ...rest) =>
			answer(
				field,
				rest.reduce((product, next) => multiply(field, product, next), first)
			),
		work
	)
}

/**
 * How much work MPOWER does while a note is typed, in multiplications of two numbers: n³ per matrix product,
 * two products per bit of the power. About 100 ms of plain numbers (measured: 2E7 took 245 ms); past it the
 * answer is `#NUM!`.
 */
const maxPowerWork = 8_000_000

/** MPOWER: a square matrix to a whole power, by repeated squaring; a negative power is of the inverse. */
function mpower(args: Value[]): Value {
	const matrix = squareArgument(args[0], 'MPOWER')
	if (isCellError(matrix)) return matrix
	const power = toNumber(toScalar(args[1]), 'MPOWER', 2)
	if (isCellError(power)) return power
	if (!Number.isSafeInteger(power)) return err('#NUM!', `Function MPOWER parameter 2 must be a whole number. It is ${power}.`)
	const size = matrix.length
	const steps = 2 * Math.ceil(Math.log2(Math.abs(power) + 1))
	if (size ** 3 * steps > maxPowerWork) {
		return err('#NUM!', `Function MPOWER: a ${size} × ${size} matrix to the power ${power} is too much work to do while a note is typed.`)
	}

	// A negative power first inverts, which is elimination's work; the power's own is costed on the inverse below.
	return inItsField(
		[matrix],
		(field, read) => {
			const base = power < 0 ? inverse(field, read) : read
			if (!base) return err('#NUM!', 'Function MPOWER: the matrix is singular, so it has no negative powers.')
			// Measured on the matrix actually powered: an inverse's fractions carry the determinant in their denominators.
			if (field.kind === 'exact' && exactPowerWork(base as unknown as Exact[][], Math.abs(power), steps) > maxExactWork) {
				return powerOf(
					realField,
					(base as unknown as Exact[][]).map((row) => row.map(exactToNumber)),
					Math.abs(power)
				)
			}
			return powerOf(field, base, Math.abs(power))
		},
		power < 0 ? eliminationWork(size) : littleWork
	)
}

/**
 * The exact work of a whole power of a matrix of exact values (`maxExactWork`'s units). Written as M / d, d the lcm of its denominators and M whole, the matrix to the power
 * p is Mᵖ / dᵖ, whose numbers have at most p · (log₂ n + bits of M's largest + bits of d) bits; each step is n³
 * operations on them (the inverse's denominators once made a 5 × 5 to the power −6000 take 19 s).
 */
function exactPowerWork(matrix: Exact[][], power: number, steps: number): number {
	const common = matrix.flat().reduce((lcm, value) => (lcm / gcd(lcm, value.den)) * value.den, 1n)
	const widest = Math.max(...matrix.flat().map((value) => bitLength((value.num * common) / value.den)))
	const bits = power * (Math.log2(matrix.length) + widest + bitLength(common))
	return matrix.length ** 3 * steps * exactOperation(bits, common === 1n)
}

/** A square matrix to a whole power of at least 0 in a field, by repeated squaring, as an answer. */
function powerOf<T>(field: Field<T>, matrix: T[][], power: number): Value {
	let base = matrix
	let result = identity(field, matrix.length)
	for (let left = power; left > 0; left = Math.floor(left / 2)) {
		if (left % 2 === 1) result = multiply(field, result, base)
		if (left > 1) base = multiply(field, base, base)
	}
	return answer(field, result)
}

/*
	──────────────────────────────
	  Determinant, inverse, rank
	──────────────────────────────
*/

/** DET: the determinant of a square matrix; 0 when it is singular. */
function det(args: Value[]): Value {
	const matrix = squareArgument(args[0], 'DET')
	if (isCellError(matrix)) return matrix
	return inItsField([matrix], (field, read) => field.scalar(determinant(field, read)), eliminationWork(matrix.length))
}

/** INV: the inverse of a square matrix, or `#NUM!` when it is singular. */
function inv(args: Value[]): Value {
	const matrix = squareArgument(args[0], 'INV')
	if (isCellError(matrix)) return matrix
	return inItsField(
		[matrix],
		(field, read) => {
			const inverted = inverse(field, read)
			return inverted ? answer(field, inverted) : err('#NUM!', 'Function INV: the matrix is singular, so it has no inverse.')
		},
		eliminationWork(matrix.length)
	)
}

/** TRACE: the sum of a square matrix's diagonal. */
function trace(args: Value[]): Value {
	const matrix = squareArgument(args[0], 'TRACE')
	if (isCellError(matrix)) return matrix
	return inItsField([matrix], (field, read) => field.scalar(read.reduce((total, row, i) => field.add(total, row[i]), field.zero)), littleWork)
}

/** MRANK: how many rows (or columns) of a matrix are independent. */
function mrank(args: Value[]): Value {
	const matrix = matrixArgument(args[0], 'MRANK', 1)
	if (isCellError(matrix)) return matrix
	return inItsField([matrix], (field, read) => rank(field, read), eliminationWork(Math.max(matrix.length, matrix[0].length)))
}

/** LINSOLVE: the x that solves Ax = b for a square A that isn't singular; b may hold several right-hand sides. */
function linsolve(args: Value[]): Value {
	const matrix = squareArgument(args[0], 'LINSOLVE')
	if (isCellError(matrix)) return matrix
	let rhs = matrixArgument(args[1], 'LINSOLVE', 2)
	if (isCellError(rhs)) return rhs
	// A row with one value per equation is the right-hand side written across; the answer is written across too.
	const across = rhs.length === 1 && rhs[0].length === matrix.length && matrix.length > 1
	if (across) rhs = rhs[0].map((entry) => [entry])
	if (rhs.length !== matrix.length) {
		return err('#VALUE!', `Function LINSOLVE parameter 1 has ${matrix.length} rows but parameter 2 has ${rhs.length}. They must be equal.`)
	}
	return inItsField(
		[matrix, rhs],
		(field, a, b) => {
			const factored = factor(field, a)
			if (factored.singular) return err('#NUM!', 'Function LINSOLVE: the matrix is singular, so the system has no single solution.')
			const solution = solveFactored(field, factored, b)
			return answer(field, across ? transpose(field, solution) : solution)
		},
		eliminationWork(Math.max(matrix.length, rhs[0].length))
	)
}

/*
	──────────────────────────────
	           Vectors
	──────────────────────────────
*/

/**
 * DOT: the dot product of two vectors of the same length, in either orientation. For complex vectors the
 * first is conjugated (Σ āᵢbᵢ, as mathjs does), so `DOT($v, $v)` is the squared length.
 */
function dot(args: Value[]): Value {
	const left = vectorArgument(args[0], 'DOT', 1)
	if (isCellError(left)) return left
	const right = vectorArgument(args[1], 'DOT', 2)
	if (isCellError(right)) return right
	if (left.entries.length !== right.entries.length) {
		return err('#VALUE!', `Function DOT parameter 1 has ${left.entries.length} values but parameter 2 has ${right.entries.length}. They must be equal.`)
	}
	return inItsField(
		[[left.entries], [right.entries]],
		(field, [a], [b]) => field.scalar(a.reduce((total, value, i) => field.add(total, field.mul(field.conj(value), b[i])), field.zero)),
		productWork(1, left.entries.length, 1)
	)
}

/** CROSS: the cross product of two vectors of 3 values, written as the first one is (a row or a column). */
function cross(args: Value[]): Value {
	const left = vectorArgument(args[0], 'CROSS', 1)
	if (isCellError(left)) return left
	const right = vectorArgument(args[1], 'CROSS', 2)
	if (isCellError(right)) return right
	for (const [position, vector] of [left, right].entries()) {
		if (vector.entries.length !== 3) return err('#VALUE!', `Function CROSS parameter ${position + 1} must have 3 values. It has ${vector.entries.length}.`)
	}
	return inItsField(
		[[left.entries], [right.entries]],
		(field, [a], [b]) => {
			const part = (i: number, j: number) => field.sub(field.mul(a[i], b[j]), field.mul(a[j], b[i]))
			const product = [part(1, 2), part(2, 0), part(0, 1)]
			return answer(field, left.column ? product.map((value) => [value]) : [product])
		},
		littleWork
	)
}

/*
	──────────────────────────────
	            Norms
	──────────────────────────────
*/

/** Which norm NORM works out: a p for a p-norm, the largest entry (`INF`) or the Frobenius norm (`FRO`). */
type NormType = number | 'INF' | 'FRO'

/** NORM's second argument: a number (at least 1) or the text "inf" or "fro"; `fallback` when it is left out. */
function normType(args: Value[], fallback: NormType): NormType | CellError {
	if (args.length < 2) return fallback
	const scalar = toScalar(args[1])
	if (isCellError(scalar)) return scalar
	if (typeof scalar === 'string') {
		const name = scalar.trim().toUpperCase()
		return name === 'INF' || name === 'FRO'
			? name
			: err('#VALUE!', `Function NORM parameter 2 must be a number of at least 1, "inf" or "fro". It is '${scalar}'.`)
	}
	const p = toNumber(scalar, 'NORM', 2)
	if (isCellError(p)) return p
	return p >= 1 ? p : err('#NUM!', `Function NORM parameter 2 value is ${p}. It should be at least 1, "inf" or "fro".`)
}

/** An element's magnitude as a float. */
function magnitude(entry: Entry): number {
	if (typeof entry === 'number') return Math.abs(entry)
	return entry.kind === 'exact' ? Math.abs(exactToNumber(entry)) : Math.hypot(entry.re, entry.im)
}

/**
 * NORM: a vector's length (or its p-norm, or its largest value), or a matrix's norm: Frobenius by default,
 * 1 (largest column sum), 2 (largest singular value) or "inf" (largest row sum). A norm is a decimal.
 */
function norm(args: Value[]): Value {
	const matrix = matrixArgument(args[0], 'NORM', 1)
	if (isCellError(matrix)) return matrix
	const isVector = matrix.length === 1 || matrix[0].length === 1
	const type = normType(args, isVector ? 2 : 'FRO')
	if (isCellError(type)) return type
	const sizes = matrix.map((row) => row.map(magnitude))
	const result = isVector ? vectorNorm(sizes.flat(), type) : matrixNorm(matrix, sizes, type)
	return isCellError(result) ? result : realField.scalar(result)
}

/** A vector's norm of a type, from its elements' magnitudes. */
function vectorNorm(sizes: number[], type: NormType): number {
	if (type === 'INF') return Math.max(...sizes)
	if (type === 'FRO' || type === 2) return Math.hypot(...sizes)
	if (type === 1) return sizes.reduce((total, size) => total + size, 0)
	// Scaled by the largest, so a high power of a large value can't overflow.
	const largest = Math.max(...sizes)
	if (largest === 0) return 0
	return largest * sizes.reduce((total, size) => total + (size / largest) ** type, 0) ** (1 / type)
}

/** A matrix's norm of a type: 1, 2, "inf" or "fro". */
function matrixNorm(matrix: Entries, sizes: number[][], type: NormType): number | CellError {
	if (type === 'FRO') return Math.hypot(...sizes.flat())
	if (type === 'INF') return Math.max(...sizes.map((row) => row.reduce((total, size) => total + size, 0)))
	if (type === 1) return Math.max(...sizes[0].map((_, col) => sizes.reduce((total, row) => total + row[col], 0)))
	if (type !== 2) return err('#VALUE!', `Function NORM parameter 2 for a matrix must be 1, 2, "inf" or "fro". It is ${type}.`)
	return spectralNorm(matrix)
}

/** A matrix's 2-norm, its largest singular value: from the SVD, or for a complex matrix √(largest eigenvalue of AᴴA). */
function spectralNorm(matrix: Entries): number | CellError {
	const large = tooLarge(matrix, 'NORM')
	if (large) return large
	const pairs = asPairs(matrix)
	if (!holdsComplex(matrix)) {
		const found = svd(pairs.map((row) => row.map((value) => value.re)))
		return found ? found.values[0] : notConverged('NORM')
	}
	// AᴴA, whose eigenvalues are the squared singular values.
	const gram = pairs[0].map((_, i) => pairs[0].map((_, j) => pairs.reduce((total, row) => plus(total, times(conjugate(row[i]), row[j])), pair(0))))
	const found = eigen(gram)
	return found ? Math.sqrt(Math.max(0, ...found.values.map((value) => value.re))) : notConverged('NORM')
}

/*
	──────────────────────────────
	        Decompositions
	──────────────────────────────
*/

/** The error for an iteration that didn't converge (none met in testing). */
const notConverged = (fn: string): CellError => err('#NUM!', `Function ${fn} could not work this matrix out: its iteration did not converge.`)

/**
 * LU: one part of PA = LU, partial pivoting: "L" (unit lower triangular), "U" (upper triangular) or "P"
 * (the row permutation, as 0s and 1s). An m×n matrix gives an m×k L and a k×n U, k = min(m, n). Exact and
 * complex matrices give exact and complex parts.
 */
function lu(args: Value[]): Value {
	const matrix = matrixArgument(args[0], 'LU', 1)
	if (isCellError(matrix)) return matrix
	const part = partArgument(args, 1, 'LU', ['L', 'U', 'P'])
	if (isCellError(part)) return part
	return inItsField(
		[matrix],
		(field, read) => {
			const { lu: combined, order } = factor(field, read)
			const rows = read.length
			const steps = Math.min(rows, read[0].length)
			if (part === 'P') return simplify(order.map((from) => order.map((_, col) => (col === from ? 1 : 0))))
			if (part === 'L')
				return answer(
					field,
					combined.map((row, i) => row.slice(0, steps).map((value, j) => (j < i ? value : j === i ? field.one : field.zero)))
				)
			return answer(
				field,
				combined.slice(0, steps).map((row, i) => row.map((value, j) => (j >= i ? value : field.zero)))
			)
		},
		eliminationWork(Math.max(matrix.length, matrix[0].length))
	)
}

/** QR: one part of A = QR, "Q" (orthonormal columns) or "R" (upper triangular, diagonal ≥ 0), reduced as NumPy's. */
function qrFunction(args: Value[]): Value {
	const matrix = matrixArgument(args[0], 'QR', 1)
	if (isCellError(matrix)) return matrix
	const part = partArgument(args, 1, 'QR', ['Q', 'R'])
	if (isCellError(part)) return part
	const large = tooLarge(matrix, 'QR')
	if (large) return large
	const { q, r } = qr(asPairs(matrix))
	return pairsAnswer(part === 'Q' ? q : r, holdsComplex(matrix))
}

/**
 * SVD: a real matrix's singular values, largest first, as a column; or one part of A = U·S·Vᵀ: "U", "S" (a
 * diagonal matrix) or "V", reduced as NumPy's.
 */
function svdFunction(args: Value[]): Value {
	const matrix = matrixArgument(args[0], 'SVD', 1)
	if (isCellError(matrix)) return matrix
	const part = partArgument(args, 1, 'SVD', ['U', 'S', 'V'], 'VALUES')
	if (isCellError(part)) return part
	if (holdsComplex(matrix)) return err('#VALUE!', 'Function SVD takes real matrices only; this one holds a complex number.')
	const large = tooLarge(matrix, 'SVD')
	if (large) return large
	const found = svd(asPairs(matrix).map((row) => row.map((value) => value.re)))
	if (!found) return notConverged('SVD')
	const values = found.values
	const parts: Record<string, number[][]> = {
		VALUES: values.map((value) => [value]),
		U: found.u,
		S: values.map((value, i) => values.map((_, j) => (i === j ? value : 0))),
		V: found.v
	}
	return answer(realField, parts[part])
}

/** The eigenvalues and eigenvectors of a square matrix argument, or the error that stops them. */
function eigenOf(args: Value[], fn: string): { values: Pair[]; vectors: Pair[][]; isComplex: boolean } | CellError {
	const matrix = squareArgument(args[0], fn)
	if (isCellError(matrix)) return matrix
	const large = tooLarge(matrix, fn)
	if (large) return large
	const found = eigen(asPairs(matrix))
	return found ? { ...found, isComplex: holdsComplex(matrix) } : notConverged(fn)
}

/** EIGENVALUES: a square matrix's eigenvalues as a column, ordered by real part and then imaginary part. */
function eigenvalues(args: Value[]): Value {
	const found = eigenOf(args, 'EIGENVALUES')
	if (isCellError(found)) return found
	return pairsAnswer(
		found.values.map((value) => [value]),
		found.isComplex
	)
}

/** EIGENVECTORS: a square matrix's unit eigenvectors as columns, in EIGENVALUES' order. */
function eigenvectors(args: Value[]): Value {
	const found = eigenOf(args, 'EIGENVECTORS')
	if (isCellError(found)) return found
	const columns = found.vectors
	return pairsAnswer(
		columns[0].map((_, row) => columns.map((column) => column[row])),
		found.isComplex
	)
}

/** The linear algebra functions. */
export const linearFunctions: FunctionDefinition[] = [
	define(
		'Array',
		'MATMUL(matrix1, matrix2, [matrix3, …])',
		'Returns the matrix product of two or more matrices; exact and complex values stay exact and complex.',
		matmul
	),
	define('Array', 'MPOWER(square_matrix, power)', 'Returns a square matrix to a whole power (matrix products); a negative power is of the inverse.', mpower),
	define('Array', 'DET(square_matrix)', 'Returns the determinant of a square matrix, exactly for exact values.', det),
	define('Array', 'INV(square_matrix)', 'Returns the inverse of a square matrix, exactly for exact values; a singular matrix is #NUM!.', inv),
	define('Array', 'TRACE(square_matrix)', 'Returns the sum of the diagonal of a square matrix.', trace),
	define('Array', 'MRANK(matrix)', 'Returns the rank of a matrix: how many of its rows are independent.', mrank),
	define('Array', 'LINSOLVE(square_matrix, b)', 'Returns the x that solves the linear system Ax = b.', linsolve),
	define('Array', 'DOT(vector1, vector2)', 'Returns the dot product of two vectors of the same length.', dot),
	define('Array', 'CROSS(vector1, vector2)', 'Returns the cross product of two vectors of 3 values.', cross),
	define('Array', 'NORM(vector_or_matrix, [type])', 'Returns the length of a vector or the norm of a matrix; type is a p of at least 1, "inf" or "fro".', norm),
	define('Array', 'LU(matrix, part)', 'Returns part "L", "U" or "P" of the LU decomposition PA = LU.', lu),
	define('Array', 'QR(matrix, part)', 'Returns part "Q" or "R" of the QR decomposition A = QR.', qrFunction),
	define('Array', 'SVD(matrix, [part])', 'Returns the singular values of a matrix, or part "U", "S" or "V" of A = USVᵀ.', svdFunction),
	define('Array', 'EIGENVALUES(square_matrix)', 'Returns the eigenvalues of a square matrix as a column, complex where they are.', eigenvalues),
	define('Array', 'EIGENVECTORS(square_matrix)', 'Returns the unit eigenvectors of a square matrix as columns, in the order of EIGENVALUES.', eigenvectors)
]
