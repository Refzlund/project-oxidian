/*
	──────────────────────────────
	        Sorting a range
	──────────────────────────────
	Sorts the rows of a range by one or more of its columns, as Sheets' "Sort range" does: blanks go
	last whichever way, then numbers, text (without regard to case), TRUE/FALSE and errors. Cells move
	with their styles, and a formula moves with its row, its relative references shifting as when
	copied (so `=A2*B2` sorted to row 5 reads `=A5*B5`). Cells outside the range stay put.

	→ NOTE: rich values sort among the numbers when they stand for one (an exact fraction, a date, a
	  quantity by its amount) and among the text by their exact text otherwise (a complex number, an
	  expression…), as `math/coerce.ts` says. Converting mixed units first waits for unit conversion.
*/

import type { CellRange } from './address'
import { plainNumber } from '../math/coerce'
import { isRich } from '../math/value'
import { exactText } from '../math/value-text'
import { compareText } from './engine/values'
import { isCellError, type CellValue, type Spreadsheet } from './model'
import { reorderRows } from './structure'

/** One column to sort by. */
export interface SortKey {
	/** The column's index in the sheet. */
	col: number
	descending?: boolean
}

/**
 * Sorts the rows of `range` by `keys` (the first key first; equal rows keep their order).
 * @param header - The range's first row is a header and stays on top.
 * @param valueAt - The value a cell shows (sorting is by values, not by what was typed).
 */
export function sortRange(spreadsheet: Spreadsheet, sheetId: string, range: CellRange, keys: readonly SortKey[], header: boolean, valueAt: (row: number, col: number) => CellValue): Spreadsheet {
	const first = range.start.row + (header ? 1 : 0)
	const rows: number[] = []
	for (let row = first; row <= range.end.row; row++) rows.push(row)
	if (rows.length < 2 || !keys.length) return spreadsheet

	const sorted = rows
		.map((row) => ({ row, values: keys.map((key) => sortable(valueAt(row, key.col))) }))
		.sort((a, b) => {
			for (let i = 0; i < keys.length; i++) {
				const order = compareForSort(a.values[i], b.values[i], keys[i].descending ?? false)
				if (order) return order
			}
			return a.row - b.row
		})
	if (sorted.every((entry, i) => entry.row === first + i)) return spreadsheet
	// Each row's place after the sort, by its place before.
	const order: number[] = []
	sorted.forEach((entry, i) => (order[entry.row - first] = first + i))
	return reorderRows(spreadsheet, sheetId, first, [range.start.col, range.end.col], order)
}

/** A value as sort reads it: a rich value as the number it stands for, else as its exact text; others as they are. */
function sortable(value: CellValue): CellValue {
	if (!isRich(value)) return value
	return plainNumber(value) ?? exactText(value)
}

/** The rank of a value's kind: numbers, text, booleans, errors; blanks are handled apart. */
function kindRank(value: CellValue): number {
	if (typeof value === 'number') return 0
	if (typeof value === 'string') return 1
	if (typeof value === 'boolean') return 2
	return isCellError(value) ? 3 : 4
}

/** Two values in sort order; blanks (and empty text) last either way. */
function compareForSort(a: CellValue, b: CellValue, descending: boolean): number {
	const blankA = a === null || a === ''
	const blankB = b === null || b === ''
	if (blankA || blankB) return blankA === blankB ? 0 : blankA ? 1 : -1
	const rank = kindRank(a) - kindRank(b)
	let order = rank
	if (!rank) {
		if (typeof a === 'number' && typeof b === 'number') order = a - b
		else if (typeof a === 'string' && typeof b === 'string') order = compareText(a, b)
		else if (typeof a === 'boolean' && typeof b === 'boolean') order = Number(a) - Number(b)
	}
	return descending ? -order : order
}
