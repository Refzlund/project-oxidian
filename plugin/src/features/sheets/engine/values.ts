/*
	──────────────────────────────
	      Values and coercion
	──────────────────────────────
	What a formula evaluates to, and the Google Sheets rules for turning one kind of value into
	another: blank → 0 or "", text → number in arithmetic, TRUE → 1, and errors that travel
	through everything they touch.

	→ KEY: a reference evaluates to a `RangeValue` (its values plus where they came from), so
	  functions can tell `SUM(A1)` (a range: text in it is skipped) from `SUM("5")` (a direct
	  argument: text is coerced), and `ROW(A5)` can read the position.
	→ GOTCHA: blank is `null`, an empty string is `""`. They differ: `COUNTA` counts `""`, and
	  `ISBLANK` is only true for `null`.
	→ NOTE: a rich value (an exact fraction, a complex number… see `math/value.ts`) is coerced and
	  compared by the value core's own rules (`math/coerce.ts`, `math/compare.ts`); every branch for
	  plain values is as it was.
*/

import { orderValues, sameValue as sameAnyValue } from '../../math/compare'
import { plainNumber, richToNumber } from '../../math/coerce'
import { unitsDiffer } from '../../math/kinds/quantity'
import { numericValue } from '../../math/symbolic/numeric'
import { complex, isRich } from '../../math/value'
import { exactText } from '../../math/value-text'
import type { CellRange } from '../address'
import { isCellError, type CellError, type CellValue } from '../model'
import { parseLiteral } from './literal'

/** One value in a cell or in an array: number, text, boolean, blank (`null`) or an error. */
export type Scalar = CellValue

/** A 2D array of values, row-major (`matrix[row][col]`). Never empty: at least 1×1. */
export type Matrix = Scalar[][]

/** A reference as evaluated: the values of its cells plus the range they came from. */
export interface RangeValue {
	kind: 'range'
	/** The sheet the cells are on. */
	sheetId: string
	/** The cells, as written (whole columns run to the last row of the grid). */
	range: CellRange
	/** The values, clipped to the sheet's used area for whole columns and rows. */
	values: Matrix
}

/** What evaluating an expression gives: one value, an array, or a reference. */
export type Value = Scalar | Matrix | RangeValue

/** An error value, optionally with the reason shown on hover. */
export const err = (error: CellError['error'], message?: string): CellError => (message === undefined ? { error } : { error, message })

/** Whether a value is a reference (`A1`, `B2:C9`, a named range). */
export const isRange = (value: Value): value is RangeValue =>
	typeof value === 'object' && value !== null && !Array.isArray(value) && (value as RangeValue).kind === 'range'

/** Whether a value is an array (an array literal or an array result, not a reference). */
export const isMatrix = (value: Value): value is Matrix => Array.isArray(value)

/** Any value as a 2D array: a scalar becomes 1×1, a reference gives its values. */
export function toMatrix(value: Value): Matrix {
	if (isRange(value)) return value.values
	if (Array.isArray(value)) return value
	return [[value]]
}

/**
 * A list of solutions (SOLVE's) as the column of its items, one solution a row, as a cell spills it
 * (`solutionCell`); null for any other value, and for an empty list, which no array can hold.
 */
export function solutionsColumn(value: Value): Matrix | null {
	if (!isRich(value) || value.kind !== 'solutions' || value.items.length === 0) return null
	return value.items.map((item) => [solutionCell(item)])
}

/**
 * One solution as a cell of its list: a root written exactly with no unknown in it (`SQRT(2)`) as the number it
 * is, a real one plain and a complex one complex, so COUNT and SUM read it as any number; any other as it is.
 * → NOTE: only a list's roots. Any other expression with no unknown, a factorisation, stays an expression,
 *   which a chart leaves a gap and arithmetic refuses.
 */
function solutionCell(item: Scalar): Scalar {
	if (!isRich(item) || item.kind !== 'expression') return item
	const value = numericValue(item.node, new Map())
	if (!value) return item
	return value.im === 0 ? value.re : complex(value.re, value.im)
}

/**
 * A value as a function's argument or an array's element takes it: a list of solutions is the array it is
 * (`solutionsColumn`), so COUNT, SUM, INDEX, ROWS and SORT read its items, and a function of one value works
 * on each; an empty list is one blank cell, as no array is empty. Anything else comes back as it is.
 * → NOTE: an operator, and a function that works out its own arguments (IF's condition), still take the list
 *   as one value, and refuse one of several items, saying to pick one with INDEX (`math/arithmetic.ts`,
 *   `math/coerce.ts`).
 */
export function asArgument(value: Value): Value {
	if (!isRich(value) || value.kind !== 'solutions') return value
	const column = solutionsColumn(value)
	if (!column) return [[null]]
	if (column.some(([cell]) => isRich(cell) && cell.kind === 'complex')) holdingComplexSolutions.add(column)
	return column
}

/** The arrays `asArgument` made from a list of solutions with a complex one among them (`complexSolutions`). */
const holdingComplexSolutions = new WeakSet<Matrix>()

/**
 * The refusal for a numeric aggregate (SUM, AVERAGE, PRODUCT, MIN, MAX…) given a list of solutions with a complex
 * one among them: it would leave the complex ones out, as it leaves text out of a range, and its answer would
 * look like the whole list's (the roots of `$x^2 + 1 == 0` would add up to 0). Null for any other value.
 * → NOTE: only a list of solutions. A range, the cells a list spilled into included, keeps Sheets' rule and
 *   skips them; COUNT counts the real ones and COUNTA every one, as their names say.
 * @param position - the 1-based parameter position, for the message
 */
export function complexSolutions(value: Value, fn: string, position: number): CellError | null {
	if (!isMatrix(value) || !holdingComplexSolutions.has(value)) return null
	return err('#VALUE!', `Function ${fn} parameter ${position} reads numbers, but the solutions include complex numbers. Use IMSUM or IMPRODUCT for them, or pick one with INDEX.`)
}

/** The single value a scalar context reads: the top-left value of an array or reference. */
export function toScalar(value: Value): Scalar {
	if (isRange(value)) return value.values[0][0]
	if (Array.isArray(value)) return value[0][0]
	return value
}

/** Whether a value holds more than one cell (so a scalar function applied to it works per cell). */
export function isMulti(value: Value): boolean {
	const matrix = isRange(value) ? value.values : Array.isArray(value) ? value : null
	return matrix !== null && (matrix.length > 1 || matrix[0].length > 1)
}

/** Every value of an array or reference, row by row. */
export function flatten(value: Value): Scalar[] {
	const matrix = toMatrix(value)
	if (matrix.length === 1) return matrix[0]
	const out: Scalar[] = []
	for (const row of matrix) for (const cell of row) out.push(cell)
	return out
}

/** An array result collapsed to a scalar when it is 1×1, as a cell shows it. */
export function simplify(matrix: Matrix): Scalar | Matrix {
	return matrix.length === 1 && matrix[0].length === 1 ? matrix[0][0] : matrix
}

/** Whether a value is text. */
export const isText = (value: Scalar): value is string => typeof value === 'string'

/** Whether two values are the same (errors by code and message, rich values by `math/compare.ts`), for change detection. */
export function sameValue(a: Scalar, b: Scalar): boolean {
	if (a === b) return true
	if (isRich(a) || isRich(b)) return sameAnyValue(a, b)
	// (A pending answer's job counts: one that starts showing "working…", or gives up, looks different.)
	if (isCellError(a) && isCellError(b)) return a.error === b.error && a.message === b.message && sameJob(a.job, b.job)
	return typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)
}

/** Whether two errors' jobs (a `#BUSY!` value's, see `math/jobs.ts`) are the same job, shown the same way. */
const sameJob = (a: CellError['job'], b: CellError['job']) => a?.key === b?.key && a?.state === b?.state && !!a?.quiet === !!b?.quiet

/*
	──────────────────────────────
	          Coercion
	──────────────────────────────
	Messages follow Sheets' wording ("Function ADD parameter 1 expects number values…") so the
	hover text reads the same as in Google Sheets.
*/

/**
 * A value as a number, as arithmetic reads it: blank and `""` are 0, TRUE is 1, text is read like
 * typed input (`"12"`, `"1,234"`, `"50%"`, `"2026-12-10"`), anything else is `#VALUE!`.
 * @param fn - the function or operator name, for the error message (`ADD`, `ROUND`)
 * @param position - the 1-based parameter position, for the error message
 */
export function toNumber(value: Scalar, fn = 'ADD', position = 1): number | CellError {
	if (typeof value === 'number') return value
	if (value === null) return 0
	if (typeof value === 'boolean') return value ? 1 : 0
	if (typeof value === 'string') {
		const number = textToNumber(value)
		if (number !== null) return number
		return err('#VALUE!', `Function ${fn} parameter ${position} expects number values. But '${value}' is a text and cannot be coerced to a number.`)
	}
	if (isRich(value)) return richToNumber(value, fn, position)
	return value
}

/**
 * The number a value counts as for the aggregates and range functions (SUM, AVERAGE, COUNT, SUMIF,
 * SUMPRODUCT…) and the status bar: a number as it is, a rich value as the number it stands for (an exact
 * fraction's float, a date's serial, a quantity's amount in its own unit, never radians). Null for the kinds
 * with no number (a complex number, an expression…), which they skip as they skip text.
 * → NOTE: only a single function argument (`SIN(30°)`) reads an angle in radians (`toNumber`); `SUM(30°, 60°)`
 *   is 90. Amounts in two units can't be added: see `unitConflict`.
 */
export function rangeNumber(value: Scalar): number | null {
	if (typeof value === 'number') return value
	return isRich(value) ? plainNumber(value) : null
}

/** The unit of a quantity with one, else null: what `unitConflict` collects. */
export const unitOf = (value: Scalar): string | null => (isRich(value) && value.kind === 'quantity' && value.unit !== '' ? value.unit : null)

/**
 * The error for an aggregate that read quantities in more than one unit (`SUM` over km and mi), whose amounts
 * can't be added up; null for one unit or none. A plain number counts as unitless and never conflicts.
 * → NOTE: units of one kind (km and mi) are refused too, though they would convert: the answer is a plain
 *   number, which would hide the unit it was added up in (adopted under the Math goal, reversible).
 */
export function unitConflict(units: ReadonlySet<string>): CellError | null {
	if (units.size < 2) return null
	const [first, second] = units
	return unitsDiffer(first, second)
}

/** Text as a number when it reads as one (number, percent, date, time, currency); `""` is 0; null otherwise. */
export function textToNumber(text: string): number | null {
	if (text.trim() === '') return 0
	const literal = parseLiteral(text)
	return typeof literal.value === 'number' ? literal.value : null
}

/**
 * A value as text, as `&` and text functions read it: numbers without formatting, TRUE as "TRUE", blank as "",
 * a rich value as its exact text (so `&` joins "1/3").
 */
export function toText(value: Scalar): string | CellError {
	if (typeof value === 'string') return value
	if (value === null) return ''
	if (typeof value === 'number') return numberToText(value)
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
	if (isRich(value)) return exactText(value)
	return value
}

/**
 * A number as text, the way Sheets joins it with `&`: up to 15 significant digits, so
 * `0.1 + 0.2` gives "0.3" and `1/3` gives "0.333333333333333"; very large and very small numbers
 * in E notation ("1E+21").
 */
export function numberToText(value: number): string {
	if (!Number.isFinite(value)) return value > 0 ? '#NUM!' : '-#NUM!'
	if (value === 0) return '0'
	const rounded = Number(value.toPrecision(15))
	const magnitude = Math.abs(rounded)
	if (magnitude >= 1e15 || magnitude < 1e-9) {
		const [mantissa, exponent] = rounded.toExponential().split('e')
		const exp = Number(exponent)
		return `${mantissa}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`
	}
	// String() switches to e-notation below 1e-6; write those out in full.
	if (magnitude < 1e-6) return rounded.toFixed(20).replace(/\.?0+$/, '')
	return String(rounded)
}

/**
 * A value as a boolean, as IF and AND read it: numbers are TRUE unless 0, blank is FALSE, text
 * "TRUE"/"FALSE" (any case) works, other text is `#VALUE!`.
 * @param fn - the function name, for the error message
 * @param position - the 1-based parameter position, for the error message
 */
export function toBoolean(value: Scalar, fn = 'IF', position = 1): boolean | CellError {
	if (typeof value === 'boolean') return value
	if (typeof value === 'number') return value !== 0
	if (value === null) return false
	if (typeof value === 'string') {
		const upper = value.trim().toUpperCase()
		if (upper === 'TRUE') return true
		if (upper === 'FALSE' || upper === '') return false
		return err('#VALUE!', `Function ${fn} parameter ${position} expects boolean values. But '${value}' is a text and cannot be coerced to a boolean.`)
	}
	if (isRich(value)) {
		// As a number is: TRUE unless 0.
		const number = richToNumber(value, fn, position)
		return isCellError(number) ? number : number !== 0
	}
	return value
}

/** The first error among some values, if any, so errors propagate left to right. */
export function firstError(values: readonly Scalar[]): CellError | null {
	for (const value of values) if (isCellError(value)) return value
	return null
}

/*
	──────────────────────────────
	          Comparison
	──────────────────────────────
	Sheets orders values by type first (numbers < text < booleans), then within the type; text
	ignores case. A blank takes the other side's type (0, "" or FALSE).
*/

/** Type rank used when comparing values of different types. */
const typeRank = (value: Scalar) => (typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2)

/**
 * Compares two non-error values the way `<`, `=` and `>` do: negative, 0 or positive.
 * Text compares without case (`"a" = "A"`). With a rich value on either side this is the value core's
 * total order (`orderValues`), which never fails; the `<` and `=` operators ask `math/compare.ts`
 * directly, as they may refuse (complex numbers have no order).
 */
export function compareValues(a: Scalar, b: Scalar): number {
	if (isRich(a) || isRich(b)) return orderValues(a, b)
	let left = a
	let right = b
	if (left === null) left = right === null ? 0 : blankLike(right)
	if (right === null) right = blankLike(left)
	const rankDiff = typeRank(left) - typeRank(right)
	if (rankDiff !== 0) return rankDiff
	if (typeof left === 'number' && typeof right === 'number') {
		// Compare at 15 significant digits, as Sheets does, so `=0.1+0.2=0.3` is TRUE.
		const x = left === right ? left : Number(left.toPrecision(15))
		const y = left === right ? right : Number(right.toPrecision(15))
		return x === y ? 0 : x < y ? -1 : 1
	}
	if (typeof left === 'string' && typeof right === 'string') return compareText(left, right)
	return Number(left) - Number(right)
}

/** The blank stand-in of the same type as `other`: 0, "" or FALSE. */
function blankLike(other: Scalar): 0 | '' | false {
	if (typeof other === 'string') return ''
	if (typeof other === 'boolean') return false
	return 0
}

/** Case-insensitive text comparison: negative, 0 or positive. */
export function compareText(a: string, b: string): number {
	const left = a.toLowerCase()
	const right = b.toLowerCase()
	return left === right ? 0 : left < right ? -1 : 1
}

/*
	──────────────────────────────
	   Arrays: shapes and mapping
	──────────────────────────────
*/

/** The size of a value seen as an array. */
export function dimensions(value: Value): { rows: number; cols: number } {
	const matrix = toMatrix(value)
	return { rows: matrix.length, cols: matrix[0].length }
}

/**
 * The value at a position of a value broadcast to a larger array: a 1×1 value repeats, a single
 * row or column stretches, anything else outside its own size is `#N/A` (as in Sheets).
 */
export function broadcastAt(matrix: Matrix, row: number, col: number): Scalar {
	const r = matrix.length === 1 ? 0 : row
	const c = matrix[0].length === 1 ? 0 : col
	if (r >= matrix.length || c >= matrix[0].length) return err('#N/A', 'Array arguments are of different size.')
	return matrix[r][c]
}

/**
 * Applies a scalar function across arrays, cell by cell, broadcasting smaller arrays. When no
 * argument holds more than one value, the function runs once on scalars.
 * @param values - the arguments; arrays and references are read cell by cell
 * @param fn - the per-cell function, given one scalar per argument
 */
export function mapScalars(values: readonly Value[], fn: (scalars: Scalar[]) => Scalar): Value {
	if (!values.some(isMulti)) return fn(values.map(toScalar))
	const matrices = values.map(toMatrix)
	let rows = 1
	let cols = 1
	for (const matrix of matrices) {
		rows = Math.max(rows, matrix.length)
		cols = Math.max(cols, matrix[0].length)
	}
	const out: Matrix = []
	for (let r = 0; r < rows; r++) {
		const line: Scalar[] = []
		for (let c = 0; c < cols; c++) line.push(fn(matrices.map((m) => broadcastAt(m, r, c))))
		out.push(line)
	}
	return out
}

/** A new rows × cols array filled with one value. */
export function filledMatrix(rows: number, cols: number, value: Scalar): Matrix {
	const out: Matrix = []
	for (let r = 0; r < rows; r++) out.push(new Array<Scalar>(cols).fill(value))
	return out
}

/** The rows and columns of an array swapped. */
export function transposeMatrix(matrix: Matrix): Matrix {
	const out: Matrix = []
	for (let c = 0; c < matrix[0].length; c++) out.push(matrix.map((row) => row[c]))
	return out
}
