/*
	──────────────────────────────
	   Lookup and reference functions
	──────────────────────────────
	Finding values in ranges. Exact matches ignore case and accept `*` / `?` wildcards for text;
	"sorted" matches find the last value not greater than the key, among values of the key's type.

	→ NOTE: given several keys at once (`VLOOKUP(A1:A5, …)`), the lookups run per key and spill,
	  as Sheets does inside ARRAYFORMULA.
*/

import { totalRank } from '../../../math/compare'
import { isCellError } from '../../model'
import { hasWildcards, wildcardRegex } from '../criteria'
import {
	compareValues,
	err,
	flatten,
	isMulti,
	isRange,
	mapScalars,
	simplify,
	toMatrix,
	toNumber,
	toScalar,
	toText,
	transposeMatrix,
	type Matrix,
	type Scalar,
	type Value
} from '../values'
import { booleanArg, failed, numberArg } from './arguments'
import { define, defineLazy, type FunctionDefinition, type Thunk } from './definition'

/**
 * Whether two values have the same type, so a lookup may compare them. Types are the total order's ranks
 * (`totalRank`), so an exact 1/2 and 0.5 are both numbers, as `=` says.
 */
const sameKind = (a: Scalar, b: Scalar) => (a === null ? b === null : b !== null && !isCellError(a) && !isCellError(b) && totalRank(a) === totalRank(b))

/** The key as text, for "Did not find value …" messages. */
const keyText = (key: Scalar) => {
	const text = toText(key)
	return isCellError(text) ? text.error : text
}

/** `#N/A` for a key that wasn't found. */
const notFound = (key: Scalar, name: string) => err('#N/A', `Did not find value '${keyText(key)}' in ${name} evaluation.`)

/** The index of the first (or, `reverse`, last) value equal to the key; wildcards for text keys when allowed. -1 when none. */
export function exactIndex(list: Scalar[], key: Scalar, wildcards: boolean, reverse = false): number {
	let test: (value: Scalar) => boolean
	if (typeof key === 'string' && wildcards && hasWildcards(key)) {
		const regex = wildcardRegex(key)
		test = (value) => typeof value === 'string' && regex.test(value)
	} else test = (value) => sameKind(value, key) && compareValues(value, key) === 0
	if (reverse) {
		for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return i
	} else {
		for (let i = 0; i < list.length; i++) if (test(list[i])) return i
	}
	return -1
}

/**
 * The index of the last value not greater than the key in ascending data (or, `descending`, not
 * smaller than it in descending data), among values of the key's type. -1 when none.
 */
export function sortedIndex(list: Scalar[], key: Scalar, descending = false): number {
	let best = -1
	for (let i = 0; i < list.length; i++) {
		if (!sameKind(list[i], key)) continue
		const order = compareValues(list[i], key)
		if (descending ? order >= 0 : order <= 0) best = i
		else break
	}
	return best
}

/**
 * XLOOKUP/XMATCH's search: exact (0), exact or next smaller (-1), exact or next larger (1) or
 * wildcard (2), searching first to last (1, 2) or last to first (-1, -2).
 */
function modalIndex(list: Scalar[], key: Scalar, matchMode: number, searchMode: number, name: string): number | Scalar {
	if (![1, -1, 2, -2].includes(searchMode)) return err('#VALUE!', `Function ${name} search mode ${searchMode} is not valid. It should be 1, -1, 2 or -2.`)
	if (![0, -1, 1, 2].includes(matchMode)) return err('#VALUE!', `Function ${name} match mode ${matchMode} is not valid. It should be 0, -1, 1 or 2.`)
	const reverse = searchMode < 0
	const exact = exactIndex(list, key, matchMode === 2, reverse)
	if (exact !== -1 || matchMode === 0 || matchMode === 2) return exact
	let best = -1
	for (let step = 0; step < list.length; step++) {
		const i = reverse ? list.length - 1 - step : step
		const value = list[i]
		if (!sameKind(value, key)) continue
		const order = compareValues(value, key)
		if (matchMode === -1 ? order >= 0 : order <= 0) continue
		if (best === -1) best = i
		else {
			const better = compareValues(value, list[best])
			if (matchMode === -1 ? better > 0 : better < 0) best = i
		}
	}
	return best
}

/** Runs a lookup for one key, or for every key of an array (each result's top-left value). */
function perKey(keys: Value, lookup: (key: Scalar) => Value): Value {
	if (!isMulti(keys)) return lookup(toScalar(keys))
	return mapScalars([keys], ([key]) => toScalar(lookup(key)))
}

/** A single row or column as a list; null for a 2D range. */
function asList(matrix: Matrix): Scalar[] | null {
	if (matrix.length === 1) return matrix[0]
	if (matrix[0].length === 1) return matrix.map((row) => row[0])
	return null
}

/** VLOOKUP over a table (HLOOKUP passes the table transposed). */
function tableLookup(name: 'VLOOKUP' | 'HLOOKUP') {
	return (args: Value[]): Value => {
		const table = name === 'VLOOKUP' ? toMatrix(args[1]) : transposeMatrix(toMatrix(args[1]))
		const indexNumber = numberArg(args, 2, 1, name)
		if (failed(indexNumber)) return indexNumber
		const sorted = booleanArg(args, 3, true, name)
		if (failed(sorted)) return sorted
		const index = Math.trunc(indexNumber)
		if (index < 1) return err('#VALUE!', `Function ${name} parameter 3 value is ${index}. It should be greater than or equal to 1.`)
		if (index > table[0].length) return err('#REF!', `${name} evaluates to an out of bounds range.`)
		const keys = table.map((row) => row[0])
		return perKey(args[0], (key) => {
			if (isCellError(key)) return key
			const row = sorted ? sortedIndex(keys, key) : exactIndex(keys, key, true)
			return row === -1 ? notFound(key, name) : table[row][index - 1]
		})
	}
}

/** XLOOKUP: the row (or column) of the result range where the lookup range matches the key. */
function xlookup(args: Value[]): Value {
	const lookup = toMatrix(args[1])
	const result = toMatrix(args[2])
	const list = asList(lookup)
	if (!list) return err('#VALUE!', 'XLOOKUP lookup range must be a single row or a single column.')
	// A one-cell lookup range pairs with a one-row result as a column, otherwise as a row.
	const vertical = lookup.length > 1 || (lookup[0].length === 1 && result.length === 1)
	const resultLength = vertical ? result.length : result[0].length
	if (resultLength !== list.length) return err('#VALUE!', 'Array arguments to XLOOKUP are of different size.')
	const matchMode = numberArg(args, 4, 0, 'XLOOKUP')
	const searchMode = numberArg(args, 5, 1, 'XLOOKUP')
	if (failed(matchMode)) return matchMode
	if (failed(searchMode)) return searchMode
	return perKey(args[0], (key) => {
		if (isCellError(key)) return key
		const index = modalIndex(list, key, Math.trunc(matchMode), Math.trunc(searchMode), 'XLOOKUP')
		if (typeof index !== 'number') return index
		// A skipped missing_value (`XLOOKUP(k, a, b, , 1)`) evaluates to null, which no reference does: it means "not given".
		if (index === -1) return args.length > 3 && args[3] !== null ? args[3] : notFound(key, 'XLOOKUP')
		return simplify(vertical ? [result[index]] : result.map((row) => [row[index]]))
	})
}

/** INDEX: the cell (or row, or column when one index is 0) at a position of a range; a reference when given one. */
function index(args: Value[]): Value {
	const source = args[0]
	const matrix = toMatrix(source)
	let row = numberArg(args, 1, 0, 'INDEX')
	let col = numberArg(args, 2, 0, 'INDEX')
	if (failed(row)) return row
	if (failed(col)) return col
	row = Math.trunc(row)
	col = Math.trunc(col)
	const height = isRange(source) ? source.range.end.row - source.range.start.row + 1 : matrix.length
	const width = isRange(source) ? source.range.end.col - source.range.start.col + 1 : matrix[0].length
	// One index into a single row picks a column, as in Sheets.
	if (args.length === 2 && height === 1 && width > 1) {
		col = row
		row = row === 0 ? 0 : 1
	}
	if (row < 0) return err('#VALUE!', `Function INDEX parameter 2 value is ${row}. It should be greater than or equal to 0.`)
	if (col < 0) return err('#VALUE!', `Function INDEX parameter 3 value is ${col}. It should be greater than or equal to 0.`)
	if (row > height) return err('#NUM!', `Function INDEX parameter 2 value is ${row}. Valid values are between 0 and ${height} inclusive.`)
	if (col > width) return err('#NUM!', `Function INDEX parameter 3 value is ${col}. Valid values are between 0 and ${width} inclusive.`)

	const rowFrom = row === 0 ? 0 : row - 1
	const rowTo = row === 0 ? Math.min(height, matrix.length) - 1 : row - 1
	const colFrom = col === 0 ? 0 : col - 1
	const colTo = col === 0 ? Math.min(width, matrix[0].length) - 1 : col - 1
	const values: Matrix = []
	for (let r = rowFrom; r <= rowTo; r++) {
		const line: Scalar[] = []
		for (let c = colFrom; c <= colTo; c++) line.push(matrix[r]?.[c] ?? null)
		values.push(line)
	}
	if (!isRange(source)) return simplify(values)
	const start = { row: source.range.start.row + rowFrom, col: source.range.start.col + colFrom }
	const end = { row: source.range.start.row + rowTo, col: source.range.start.col + colTo }
	return { kind: 'range', sheetId: source.sheetId, range: { start, end }, values }
}

/** MATCH: the 1-based position of the key in a row or column (1: sorted ascending, 0: exact, -1: sorted descending). */
function match(args: Value[]): Value {
	const list = asList(toMatrix(args[1]))
	if (!list) return err('#N/A', 'MATCH range must be a single row or a single column.')
	const type = numberArg(args, 2, 1, 'MATCH')
	if (failed(type)) return type
	return perKey(args[0], (key) => {
		if (isCellError(key)) return key
		const position = type === 0 ? exactIndex(list, key, true) : sortedIndex(list, key, type < 0)
		return position === -1 ? notFound(key, 'MATCH') : position + 1
	})
}

/** XMATCH: MATCH with XLOOKUP's match and search modes. */
function xmatch(args: Value[]): Value {
	const list = asList(toMatrix(args[1]))
	if (!list) return err('#N/A', 'XMATCH range must be a single row or a single column.')
	const matchMode = numberArg(args, 2, 0, 'XMATCH')
	const searchMode = numberArg(args, 3, 1, 'XMATCH')
	if (failed(matchMode)) return matchMode
	if (failed(searchMode)) return searchMode
	return perKey(args[0], (key) => {
		if (isCellError(key)) return key
		const position = modalIndex(list, key, Math.trunc(matchMode), Math.trunc(searchMode), 'XMATCH')
		if (typeof position !== 'number') return position
		return position === -1 ? notFound(key, 'XMATCH') : position + 1
	})
}

/** LOOKUP: a sorted lookup in one row or column, returning the matching value of the result range (or of the last row/column). */
function lookup(args: Value[]): Value {
	const search = toMatrix(args[1])
	let keys: Scalar[]
	let results: Scalar[]
	if (args.length > 2) {
		keys = asList(search) ?? search.map((row) => row[0])
		results = flatten(args[2])
	} else if (search[0].length > search.length) {
		keys = search[0]
		results = search[search.length - 1]
	} else {
		keys = search.map((row) => row[0])
		results = search.map((row) => row[row.length - 1])
	}
	return perKey(args[0], (key) => {
		if (isCellError(key)) return key
		const position = sortedIndex(keys, key)
		return position === -1 || position >= results.length ? notFound(key, 'LOOKUP') : results[position]
	})
}

/** ROW / COLUMN: the 1-based row or column of a reference (all of them, as an array, for a range); of the cell itself when left out. */
function position(name: 'ROW' | 'COLUMN') {
	return (args: Value[], ctx: { row: number; col: number }): Value => {
		if (args.length === 0) return (name === 'ROW' ? ctx.row : ctx.col) + 1
		const reference = args[0]
		if (!isRange(reference)) return err('#VALUE!', `Function ${name} parameter 1 expects a range reference.`)
		const first = name === 'ROW' ? reference.range.start.row : reference.range.start.col
		const count = name === 'ROW' ? reference.values.length : reference.values[0].length
		if (count === 1) return first + 1
		const numbers = Array.from({ length: count }, (_, i) => first + i + 1)
		return name === 'ROW' ? numbers.map((n) => [n]) : [numbers]
	}
}

/** ROWS / COLUMNS: how many rows or columns a range or array has. */
function size(name: 'ROWS' | 'COLUMNS') {
	return (args: Value[]): Value => {
		const value = args[0]
		if (isCellError(value)) return value
		if (isRange(value)) {
			const { start, end } = value.range
			return name === 'ROWS' ? end.row - start.row + 1 : end.col - start.col + 1
		}
		const matrix = toMatrix(value)
		return name === 'ROWS' ? matrix.length : matrix[0].length
	}
}

/** CHOOSE: the choice at a 1-based index; only that one is evaluated. */
function choose(args: Thunk[]): Value {
	const chosen = toNumber(toScalar(args[0]()), 'CHOOSE', 1)
	if (isCellError(chosen)) return chosen
	const at = Math.trunc(chosen)
	if (at < 1 || at >= args.length) return err('#NUM!', `Function CHOOSE parameter 1 value is ${at}. Valid values are between 1 and ${args.length - 1} inclusive.`)
	return args[at]()
}

/** The lookup and reference functions. */
export const lookupFunctions: FunctionDefinition[] = [
	define('Lookup', 'VLOOKUP(search_key, range, index, [is_sorted])', 'Searches the first column of a range for a key and returns the value of a cell in the found row.', tableLookup('VLOOKUP')),
	define('Lookup', 'HLOOKUP(search_key, range, index, [is_sorted])', 'Searches the first row of a range for a key and returns the value of a cell in the found column.', tableLookup('HLOOKUP')),
	define('Lookup', 'XLOOKUP(search_key, lookup_range, result_range, [missing_value], [match_mode], [search_mode])', 'Returns the values in the result range at the position where the lookup range matches the key.', xlookup),
	define('Lookup', 'INDEX(reference, [row], [column])', 'Returns the content of a cell at a row and column of a range (a whole row or column for 0).', index),
	define('Lookup', 'MATCH(search_key, range, [search_type])', 'Returns the position of a key in a row or column (1: sorted ascending, 0: exact, -1: sorted descending).', match),
	define('Lookup', 'XMATCH(search_key, lookup_range, [match_mode], [search_mode])', 'Returns the position of a key in a row or column, with exact, nearest or wildcard matching.', xmatch),
	define('Lookup', 'LOOKUP(search_key, search_range, [result_range])', 'Looks up a key in a sorted row or column and returns the matching value of a result range.', lookup),
	define('Lookup', 'ROW([cell_reference])', 'Returns the row number of a cell (this cell when left out).', position('ROW')),
	define('Lookup', 'COLUMN([cell_reference])', 'Returns the column number of a cell (this cell when left out), A being 1.', position('COLUMN')),
	define('Lookup', 'ROWS(range)', 'Returns the number of rows in a range or array.', size('ROWS')),
	define('Lookup', 'COLUMNS(range)', 'Returns the number of columns in a range or array.', size('COLUMNS')),
	defineLazy('Lookup', 'CHOOSE(index, choice1, [choice2, …])', 'Returns one of a list of choices by its 1-based index.', choose)
]
