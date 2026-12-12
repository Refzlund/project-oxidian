/*
	──────────────────────────────
	      Matrix functions
	──────────────────────────────
	MMULT, MDETERM and MINVERSE over ranges and arrays (`{1,2;3,4}`), as in Google Sheets.
	A blank cell counts as 0; text or TRUE in a matrix is `#VALUE!`; an error in it propagates.

	→ NOTE: formula.js has MMULT but not MDETERM or MINVERSE; all three are written here so they
	  read cells the same way. Determinant and inverse use LU decomposition with partial pivoting.
	→ A matrix is singular when a pivot is negligible (below 1e-13) next to both its original
	  row and its original column, so rounding left by elimination doesn't count as a value but a
	  matrix of very different scales (`{1,1E13;0,1}`) isn't mistaken for singular. MDETERM is
	  then 0, and MINVERSE is `#NUM!`.
*/

import { isCellError, type CellError } from '../../model'
import { err, rangeNumber, toMatrix, toText, type Matrix, type Value } from '../values'
import { define, type FunctionDefinition } from './definition'

/** A matrix of plain numbers, row-major. */
type Numbers = number[][]

/**
 * An argument as a matrix of numbers: blanks are 0, an error propagates, anything else that
 * isn't a number is `#VALUE!`.
 * @param position - the 1-based parameter, for the message
 */
function numbersOf(value: Value, name: string, position: number): Numbers | CellError {
	const rows: Numbers = []
	for (const row of toMatrix(value)) {
		const numbers: number[] = []
		for (const cell of row) {
			if (isCellError(cell)) return cell
			// A rich value counts by the number it stands for (an exact fraction's float), as in the aggregates.
			const number = cell === null ? 0 : rangeNumber(cell)
			if (number === null) return err('#VALUE!', `Function ${name} parameter ${position} expects number values. But '${toText(cell)}' is not a number.`)
			numbers.push(number)
		}
		rows.push(numbers)
	}
	return rows
}

/** A square matrix argument, or `#VALUE!` when it isn't square. */
function squareOf(value: Value, name: string): Numbers | CellError {
	const matrix = numbersOf(value, name, 1)
	if (isCellError(matrix)) return matrix
	if (matrix.length !== matrix[0].length) {
		return err('#VALUE!', `Function ${name} parameter 1 must be a square matrix. It has ${matrix.length} rows and ${matrix[0].length} columns.`)
	}
	return matrix
}

/** An LU decomposition: the combined L and U factors, the row order, and the sign of that permutation. */
interface Decomposition {
	/** U on and above the diagonal, L's multipliers below it (L has a unit diagonal). */
	lu: Numbers
	/** `order[i]` is the original row now at row i. */
	order: number[]
	/** +1 or −1: the parity of the row swaps. */
	sign: number
	/** A pivot was negligible: the matrix has no inverse. */
	singular: boolean
}

/** Decomposes a square matrix as PA = LU with partial pivoting. Doesn't change its input. */
function decompose(matrix: Numbers): Decomposition {
	const size = matrix.length
	const lu = matrix.map((row) => [...row])
	const order = lu.map((_, i) => i)
	let sign = 1
	let singular = false
	const rowScales = matrix.map((row) => Math.max(...row.map(Math.abs)))
	for (let col = 0; col < size; col++) {
		let pivotRow = col
		for (let row = col; row < size; row++) {
			if (Math.abs(lu[row][col]) > Math.abs(lu[pivotRow][col])) pivotRow = row
		}
		const columnScale = Math.max(...matrix.map((row) => Math.abs(row[col])))

		if (pivotRow !== col) {
			;[lu[col], lu[pivotRow]] = [lu[pivotRow], lu[col]]
			;[order[col], order[pivotRow]] = [order[pivotRow], order[col]]
			sign = -sign
		}
		const pivot = lu[col][col]
		if (Math.abs(pivot) <= Math.min(columnScale, rowScales[order[col]]) * 1e-13) {
			singular = true
			continue
		}
		for (let row = col + 1; row < size; row++) {
			const factor = lu[row][col] / pivot
			lu[row][col] = factor
			for (let k = col + 1; k < size; k++) lu[row][k] -= factor * lu[col][k]
		}
	}
	return { lu, order, sign, singular }
}

/** MMULT: the matrix product; matrix1's column count must equal matrix2's row count. */
function mmult(args: Value[]): Value {
	const left = numbersOf(args[0], 'MMULT', 1)
	if (isCellError(left)) return left
	const right = numbersOf(args[1], 'MMULT', 2)
	if (isCellError(right)) return right
	if (left[0].length !== right.length) {
		return err('#VALUE!', `Function MMULT parameter 1 has ${left[0].length} columns but parameter 2 has ${right.length} rows. They must be equal.`)
	}
	const product: Matrix = []
	for (const row of left) {
		const line: number[] = []
		for (let col = 0; col < right[0].length; col++) {
			let total = 0
			for (let k = 0; k < row.length; k++) total += row[k] * right[k][col]
			line.push(total)
		}
		product.push(line)
	}
	return product.length === 1 && product[0].length === 1 ? product[0][0] : product
}

/** MDETERM: the determinant of a square matrix (0 when it is singular). */
function mdeterm(args: Value[]): Value {
	const matrix = squareOf(args[0], 'MDETERM')
	if (isCellError(matrix)) return matrix
	const { lu, sign, singular } = decompose(matrix)
	if (singular) return 0
	return lu.reduce((product, row, i) => product * row[i], sign)
}

/** MINVERSE: the inverse of a square matrix, or `#NUM!` when it has none. */
function minverse(args: Value[]): Value {
	const matrix = squareOf(args[0], 'MINVERSE')
	if (isCellError(matrix)) return matrix
	const { lu, order, singular } = decompose(matrix)
	if (singular) return err('#NUM!', 'Function MINVERSE: the matrix is singular, so it has no inverse.')

	const size = matrix.length
	const inverse: Numbers = Array.from({ length: size }, () => new Array<number>(size).fill(0))
	for (let col = 0; col < size; col++) {
		// Solve LU x = P e_col by forward then back substitution.
		const x = order.map((row) => (row === col ? 1 : 0))
		for (let i = 0; i < size; i++) for (let k = 0; k < i; k++) x[i] -= lu[i][k] * x[k]
		for (let i = size - 1; i >= 0; i--) {
			for (let k = i + 1; k < size; k++) x[i] -= lu[i][k] * x[k]
			x[i] /= lu[i][i]
		}
		for (let i = 0; i < size; i++) inverse[i][col] = x[i]
	}
	return size === 1 ? inverse[0][0] : inverse
}

/** The matrix functions. */
export const matrixFunctions: FunctionDefinition[] = [
	define('Array', 'MMULT(matrix1, matrix2)', 'Returns the matrix product of two matrices given as ranges or arrays.', mmult),
	define('Array', 'MDETERM(square_matrix)', 'Returns the determinant of a square matrix given as a range or array.', mdeterm),
	define('Array', 'MINVERSE(square_matrix)', 'Returns the inverse of a square matrix given as a range or array; a singular matrix is #NUM!.', minverse)
]
