/*
	──────────────────────────────
	       Array functions
	──────────────────────────────
	Functions that return arrays. A cell holding one spills the result into the cells to its right
	and below, as in Sheets (see `workbook.ts`).
*/

import { identityOf } from '../../../math/compare'
import { valueKey } from '../../../math/value-key'
import { maxCols, maxRows } from '../../address'
import { isCellError } from '../../model'
import { compareValues, err, simplify, toBoolean, toMatrix, transposeMatrix, type Matrix, type Scalar, type Value } from '../values'
import { booleanArg, failed, numberArg } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** The most cells an array function builds (Google Sheets' limit for a whole spreadsheet). */
export const maxArrayCells = 10_000_000

/** A key that tells rows apart for UNIQUE: values with their type, text keeping its case (as Sheets does; `identityOf`). */
const rowKey = (row: Scalar[]) => valueKey(row.map(identityOf))

/** UNIQUE: the distinct rows (or columns) in first-seen order; with `exactly_once`, only those that occur once. */
function unique(args: Value[]): Value {
	const byColumn = booleanArg(args, 1, false, 'UNIQUE')
	const exactlyOnce = booleanArg(args, 2, false, 'UNIQUE')
	if (failed(byColumn)) return byColumn
	if (failed(exactlyOnce)) return exactlyOnce
	const rows = byColumn ? transposeMatrix(toMatrix(args[0])) : toMatrix(args[0])
	const counts = new Map<string, { row: Scalar[]; count: number }>()
	for (const row of rows) {
		const key = rowKey(row)
		const seen = counts.get(key)
		if (seen) seen.count++
		else counts.set(key, { row, count: 1 })
	}
	const kept = [...counts.values()].filter((entry) => !exactlyOnce || entry.count === 1).map((entry) => entry.row)
	if (kept.length === 0) return err('#N/A', 'No unique values found.')
	return simplify(byColumn ? transposeMatrix(kept) : kept)
}

/**
 * Orders two values for SORT: blanks always last, then Sheets' type order (numbers, text,
 * booleans), text without case.
 */
function sortOrder(a: Scalar, b: Scalar, ascending: boolean): number {
	if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1
	if (isCellError(a) || isCellError(b)) return isCellError(a) === isCellError(b) ? 0 : isCellError(a) ? 1 : -1
	const order = compareValues(a, b)
	return ascending ? order : -order
}

/** SORT: rows ordered by one or more columns (by position in the range, or by a same-height array), stable. */
function sort(args: Value[]): Value {
	const rows = toMatrix(args[0])
	const keys: { values: Scalar[]; ascending: boolean }[] = []
	for (let i = 1; i < args.length || keys.length === 0; i += 2) {
		const column = i < args.length ? args[i] : 1
		const ascending = booleanArg(args, i + 1, true, 'SORT')
		if (failed(ascending)) return ascending
		const columnMatrix = toMatrix(column)
		if (columnMatrix.length > 1) {
			if (columnMatrix.length !== rows.length) return err('#VALUE!', `SORT has mismatched range sizes. Expected row count: ${rows.length}. Actual row count: ${columnMatrix.length}.`)
			keys.push({ values: columnMatrix.map((row) => row[0]), ascending })
			continue
		}
		const index = numberArg([columnMatrix[0][0]], 0, 1, 'SORT')
		if (failed(index)) return index
		const at = Math.trunc(index)
		if (at < 1 || at > rows[0].length) return err('#VALUE!', `Function SORT parameter ${i + 1} value is ${at}. It should be between 1 and ${rows[0].length}.`)
		keys.push({ values: rows.map((row) => row[at - 1]), ascending })
	}
	const order = rows.map((_, i) => i)
	order.sort((x, y) => {
		for (const key of keys) {
			const difference = sortOrder(key.values[x], key.values[y], key.ascending)
			if (difference !== 0) return difference
		}
		return x - y
	})
	return simplify(order.map((i) => rows[i]))
}

/** FILTER: the rows (or columns) of a range where every condition is true; conditions are same-sized columns (or rows). */
function filter(args: Value[]): Value {
	const source = toMatrix(args[0])
	const conditions = args.slice(1).map(toMatrix)
	const byRows = conditions[0][0].length === 1 && conditions[0].length === source.length
	const byCols = conditions[0].length === 1 && conditions[0][0].length === source[0].length
	if (!byRows && !byCols) return mismatched(source, conditions[0])
	const length = byRows ? source.length : source[0].length
	const keep = new Array<boolean>(length).fill(true)
	for (const condition of conditions) {
		const list = byRows ? condition.map((row) => row[0]) : condition[0]
		if (list.length !== length || (byRows ? condition[0].length !== 1 : condition.length !== 1)) return mismatched(source, condition)
		for (let i = 0; i < length; i++) {
			const truth = toBoolean(list[i], 'FILTER', 2)
			if (isCellError(truth)) return truth
			if (!truth) keep[i] = false
		}
	}
	const kept: Matrix = byRows ? source.filter((_, i) => keep[i]) : source.map((row) => row.filter((_, i) => keep[i]))
	if (kept.length === 0 || kept[0].length === 0) return err('#N/A', 'No matches are found in FILTER evaluation.')
	return simplify(kept)
}

/** `#VALUE!` for a FILTER condition whose size doesn't fit the range. */
function mismatched(source: Matrix, condition: Matrix): Value {
	return err(
		'#VALUE!',
		`FILTER has mismatched range sizes. Expected row count: ${source.length}. column count: 1. Actual row count: ${condition.length}, column count: ${condition[0].length}.`
	)
}

/** SEQUENCE: rows × columns numbers from `start`, counting by `step`, filled row by row. */
function sequence(args: Value[]): Value {
	const rows = numberArg(args, 0, 1, 'SEQUENCE')
	const cols = numberArg(args, 1, 1, 'SEQUENCE')
	const start = numberArg(args, 2, 1, 'SEQUENCE')
	const step = numberArg(args, 3, 1, 'SEQUENCE')
	if (failed(rows)) return rows
	if (failed(cols)) return cols
	if (failed(start)) return start
	if (failed(step)) return step
	const height = Math.trunc(rows)
	const width = Math.trunc(cols)
	if (height < 1) return err('#VALUE!', `Function SEQUENCE parameter 1 value is ${height}. It should be greater than or equal to 1.`)
	if (width < 1) return err('#VALUE!', `Function SEQUENCE parameter 2 value is ${width}. It should be greater than or equal to 1.`)
	// Checked before building it: an array past the grid can't spill anyway, and would only use up memory.
	if (height > maxRows || width > maxCols || height * width > maxArrayCells) {
		return err('#NUM!', `SEQUENCE would return ${height} × ${width} cells, more than a sheet can hold.`)
	}
	const out: Matrix = []
	for (let r = 0; r < height; r++) {
		const line: Scalar[] = []
		for (let c = 0; c < width; c++) line.push(Number((start + (r * width + c) * step).toPrecision(15)))
		out.push(line)
	}
	return simplify(out)
}

/** FLATTEN: every value of every argument in one column, row by row, blanks included. */
function flattenAll(args: Value[]): Value {
	const out: Matrix = []
	for (const arg of args) for (const row of toMatrix(arg)) for (const value of row) out.push([value])
	return simplify(out)
}

/**
 * CHOOSECOLS / CHOOSEROWS: the columns (rows) at 1-based positions, negative ones counting from
 * the end, in the order given.
 */
function choose(name: 'CHOOSECOLS' | 'CHOOSEROWS') {
	return (args: Value[]): Value => {
		const source = name === 'CHOOSEROWS' ? toMatrix(args[0]) : transposeMatrix(toMatrix(args[0]))
		const picked: Matrix = []
		for (let i = 1; i < args.length; i++) {
			const position = numberArg(args, i, 0, name)
			if (failed(position)) return position
			const at = Math.trunc(position)
			if (at === 0 || Math.abs(at) > source.length) {
				return err('#VALUE!', `Function ${name} parameter ${i + 1} value is ${at}. It should be between 1 and ${source.length}, or between -${source.length} and -1.`)
			}
			picked.push(source[at > 0 ? at - 1 : source.length + at])
		}
		return simplify(name === 'CHOOSEROWS' ? picked : transposeMatrix(picked))
	}
}

/** HSTACK / VSTACK: arrays side by side (or one above another); shorter (narrower) ones are padded with `#N/A`. */
function stack(name: 'HSTACK' | 'VSTACK') {
	return (args: Value[]): Value => {
		// VSTACK works on the transposed arrays, so both stack side by side.
		const parts = args.map((arg) => (name === 'HSTACK' ? toMatrix(arg) : transposeMatrix(toMatrix(arg))))
		const height = Math.max(...parts.map((part) => part.length))
		const pad = err('#N/A', `${name} received arrays of different sizes; the missing cells are #N/A.`)
		const out: Matrix = []
		for (let r = 0; r < height; r++) out.push(parts.flatMap((part) => (r < part.length ? part[r] : new Array<Scalar>(part[0].length).fill(pad))))
		return simplify(name === 'HSTACK' ? out : transposeMatrix(out))
	}
}

/** The array functions. */
export const arrayFunctions: FunctionDefinition[] = [
	define('Array', 'UNIQUE(range, [by_column], [exactly_once])', 'Returns the distinct rows of a range, in the order they first appear.', unique),
	define('Array', 'SORT(range, [sort_column], [is_ascending], [sort_column2, is_ascending2, …])', 'Returns the rows of a range sorted by one or more columns.', sort),
	define('Array', 'FILTER(range, condition1, [condition2, …])', 'Returns the rows (or columns) of a range that meet every condition.', filter),
	define('Array', 'TRANSPOSE(array_or_range)', 'Returns an array with its rows and columns swapped.', (args) => simplify(transposeMatrix(toMatrix(args[0])))),
	define('Array', 'SEQUENCE(rows, [columns], [start], [step])', 'Returns an array of sequential numbers, filled row by row.', sequence),
	define('Array', 'ARRAYFORMULA(array_formula)', 'Returns its argument; formulas already work on arrays cell by cell here.', (args) => args[0]),
	define('Array', 'FLATTEN(range1, [range2, …])', 'Returns every value of one or more ranges in a single column, row by row.', flattenAll),
	define('Array', 'CHOOSECOLS(array, col_num1, [col_num2, …])', 'Returns the columns of an array at 1-based positions (negative ones count from the end).', choose('CHOOSECOLS')),
	define('Array', 'CHOOSEROWS(array, row_num1, [row_num2, …])', 'Returns the rows of an array at 1-based positions (negative ones count from the end).', choose('CHOOSEROWS')),
	define('Array', 'HSTACK(range1, [range2, …])', 'Returns arrays placed side by side; shorter ones are padded with #N/A.', stack('HSTACK')),
	define('Array', 'VSTACK(range1, [range2, …])', 'Returns arrays placed one above another; narrower ones are padded with #N/A.', stack('VSTACK'))
]
