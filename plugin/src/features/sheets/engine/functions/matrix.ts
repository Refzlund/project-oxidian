/*
	──────────────────────────────
	      Matrix functions
	──────────────────────────────
	MMULT, MDETERM, MINVERSE and MUNIT over ranges and arrays (`{1,2;3,4}`), as in Google Sheets.
	A blank cell counts as 0; text or TRUE in a matrix is `#VALUE!`; an error in it propagates.

	→ NOTE: formula.js has MMULT but not MDETERM or MINVERSE; all three are written here so they
	  read cells the same way. Determinant and inverse use the LU decomposition with partial pivoting
	  the maths functions share (`math/linear/elimination.ts`), over plain numbers: these are Sheets'
	  functions, so an exact element counts as its float (DET and INV are the exact ones).
	→ A matrix is singular when a pivot is negligible (below 1e-13) next to both its original
	  row and its original column, so rounding left by elimination doesn't count as a value but a
	  matrix of very different scales (`{1,1E13;0,1}`) isn't mistaken for singular. MDETERM is
	  then 0, and MINVERSE is `#NUM!`.
*/

import { determinant, identity, inverse } from '../../../math/linear/elimination'
import { realField } from '../../../math/linear/field'
import { isCellError, type CellError } from '../../model'
import { err, rangeNumber, toMatrix, toNumber, toScalar, toText, type Matrix, type Value } from '../values'
import { maxArrayCells } from './array'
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
	return determinant(realField, matrix)
}

/** MINVERSE: the inverse of a square matrix, or `#NUM!` when it has none. */
function minverse(args: Value[]): Value {
	const matrix = squareOf(args[0], 'MINVERSE')
	if (isCellError(matrix)) return matrix
	const inverted = inverse(realField, matrix)
	if (!inverted) return err('#NUM!', 'Function MINVERSE: the matrix is singular, so it has no inverse.')
	return inverted.length === 1 ? inverted[0][0] : inverted
}

/**
 * MUNIT: the identity matrix of a size. As in Excel, whose matrix functions Sheets copies, a size is
 * truncated to a whole number and must be at least 1 (else `#VALUE!`).
 */
function munit(args: Value[]): Value {
	const size = toNumber(toScalar(args[0]), 'MUNIT', 1)
	if (isCellError(size)) return size
	const whole = Math.trunc(size)
	if (whole < 1) return err('#VALUE!', `Function MUNIT parameter 1 value is ${size}. It should be greater than or equal to 1.`)
	// Checked before building it, as SEQUENCE does: a matrix past the grid can't spill, and would only use up memory.
	// (The cell limit is the one that binds: √10,000,000 is far inside a sheet's rows and columns.)
	if (whole * whole > maxArrayCells) {
		return err('#NUM!', `Function MUNIT parameter 1 value is ${whole}: a ${whole} × ${whole} matrix is more cells than a sheet can hold.`)
	}
	return whole === 1 ? 1 : identity(realField, whole)
}

/** The matrix functions. */
export const matrixFunctions: FunctionDefinition[] = [
	define('Array', 'MMULT(matrix1, matrix2)', 'Returns the matrix product of two matrices given as ranges or arrays.', mmult),
	define('Array', 'MDETERM(square_matrix)', 'Returns the determinant of a square matrix given as a range or array.', mdeterm),
	define('Array', 'MINVERSE(square_matrix)', 'Returns the inverse of a square matrix given as a range or array; a singular matrix is #NUM!.', minverse),
	define('Array', 'MUNIT(dimension)', 'Returns the identity matrix of a size.', munit)
]
