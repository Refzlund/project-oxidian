/*
	──────────────────────────────
	          Filters
	──────────────────────────────
	Sheets' "Create a filter": a range whose first row is a header gets a filter button in each header
	cell; each column can hide values (ticked off in a list) and set a condition (contains, greater
	than, empty, …). Rows of the range that any column rejects are hidden, never deleted. The filter is
	saved on the sheet's line (`SheetData.filter`), so everyone sees the same filtered sheet.

	→ KEY: columns are keyed by their index in the SHEET (not in the range), so `structure.ts` moves
	  them with inserted and deleted columns, as it moves everything else.
	→ KEY: values are matched as SHOWN (`1,234.50`, `12/10/2026`), as Sheets' value list shows them;
	  conditions on numbers compare the numbers underneath.
	→ NOTE: copying, filling and the status bar's sum skip filtered rows (`skipHiddenRows`,
	  `keepRows`), as in Sheets; rows hidden by hand are copied and filled as before.
*/

import { plainNumber } from '../math/coerce'
import { isRich } from '../math/value'
import { exactText } from '../math/value-text'
import { formatRange, parseCell, parseRange, type CellPosition, type CellRange } from './address'
import { cellMap, updateSheet } from './edit'
import { parseTypedInput } from './engine/typed-maths'
import { compareText } from './engine/values'
import type { CopiedCells } from './copy'
import { isCellError, type CellData, type CellValue, type ColumnFilter, type SheetData, type Spreadsheet } from './model'

/** A column filter's condition. */
export type FilterCondition = NonNullable<ColumnFilter['condition']>

/** The conditions, as the filter panel offers them; `needsValue` when the condition compares against a typed value. */
export const filterConditions: readonly { op: FilterCondition['op']; label: string; needsValue: boolean }[] = [
	{ op: 'contains', label: 'Text contains', needsValue: true },
	{ op: 'not-contains', label: 'Text does not contain', needsValue: true },
	{ op: 'equals', label: 'Is equal to', needsValue: true },
	{ op: 'not-equals', label: 'Is not equal to', needsValue: true },
	{ op: 'gt', label: 'Greater than', needsValue: true },
	{ op: 'gte', label: 'Greater than or equal to', needsValue: true },
	{ op: 'lt', label: 'Less than', needsValue: true },
	{ op: 'lte', label: 'Less than or equal to', needsValue: true },
	{ op: 'empty', label: 'Is empty', needsValue: false },
	{ op: 'not-empty', label: 'Is not empty', needsValue: false }
]

/** How the filter reads a cell: its value and the text it shows. */
export interface FilterReader {
	value(row: number, col: number): CellValue
	shown(row: number, col: number): string
}

/** The range a sheet's filter covers (header row first), or null when it has none or it can't be read. */
export function filterRange(sheet: SheetData): CellRange | null {
	return sheet.filter ? parseRange(sheet.filter.range) : null
}

/**
 * Whether a value passes a condition. Text conditions compare without regard to case; number conditions
 * compare numbers (the condition's value is read like typing, so `10%` and `2026-12-10` work), and text
 * with text.
 */
export function conditionMatches(condition: FilterCondition, value: CellValue, shown: string): boolean {
	const blank = value === null || value === '' || shown === ''
	const wanted = condition.value ?? ''
	const text = shown.toLowerCase()
	const needle = wanted.toLowerCase()
	switch (condition.op) {
		case 'empty':
			return blank
		case 'not-empty':
			return !blank
		case 'contains':
			return text.includes(needle)
		case 'not-contains':
			return !text.includes(needle)
	}
	const target = parseTypedInput(wanted.trim()).value
	// A rich value compares as the number it stands for (an exact fraction, a date…), else as its exact text.
	const number = typeof value === 'number' ? value : isRich(value) ? plainNumber(value) : null
	const asText = typeof value === 'string' ? value : isRich(value) && number === null ? exactText(value) : null
	const numeric = number !== null && typeof target === 'number'
	if (condition.op === 'equals' || condition.op === 'not-equals') {
		const equal = numeric ? number === target : text === needle.trim() || (asText !== null && asText.toLowerCase() === needle.trim())
		return condition.op === 'equals' ? equal : !equal
	}
	if (blank || isCellError(value)) return false
	let order: number
	if (numeric) order = (number as number) - (target as number)
	else if (asText !== null && typeof target !== 'number') order = compareText(asText, wanted.trim())
	else return false
	if (condition.op === 'gt') return order > 0
	if (condition.op === 'gte') return order >= 0
	if (condition.op === 'lt') return order < 0
	return order <= 0
}

/** Whether a column's filter keeps a cell: its shown text isn't among the hidden values, and it meets the condition. */
export function columnKeeps(filter: ColumnFilter, value: CellValue, shown: string): boolean {
	if (filter.hidden?.includes(shown)) return false
	return !filter.condition || conditionMatches(filter.condition, value, shown)
}

/**
 * The rows a sheet's filter hides: rows of its range below the header that some column rejects.
 * @param except - a column whose own filter is left out (the filter panel lists that column's values as the
 *   other columns leave them)
 */
export function filterHiddenRows(sheet: SheetData, read: FilterReader, except?: number): Set<number> {
	const hidden = new Set<number>()
	const range = filterRange(sheet)
	if (!range || !sheet.filter) return hidden
	const columns = Object.entries(sheet.filter.columns ?? {})
		.map(([key, filter]) => ({ col: Number(key), filter }))
		.filter(({ col, filter }) => Number.isInteger(col) && col !== except && filter && (filter.hidden?.length || filter.condition))
	if (!columns.length) return hidden
	for (let row = range.start.row + 1; row <= range.end.row; row++) {
		if (columns.some(({ col, filter }) => !columnKeeps(filter, read.value(row, col), read.shown(row, col)))) hidden.add(row)
	}
	return hidden
}

/** One value of a column, as the filter panel lists it. */
export interface ColumnValue {
	/** The text shown (empty for blanks). */
	text: string
	/** How many rows show it. */
	count: number
}

/**
 * The values a filter column shows below its header, once each, in sort order (numbers by value, then
 * text without regard to case, blanks last), among the rows the other columns' filters keep.
 */
export function columnValues(sheet: SheetData, col: number, read: FilterReader): ColumnValue[] {
	const range = filterRange(sheet)
	if (!range) return []
	const hiddenByOthers = filterHiddenRows(sheet, read, col)
	const seen = new Map<string, { value: CellValue; count: number }>()
	for (let row = range.start.row + 1; row <= range.end.row; row++) {
		if (hiddenByOthers.has(row)) continue
		const text = read.shown(row, col)
		const entry = seen.get(text)
		if (entry) entry.count++
		else seen.set(text, { value: read.value(row, col), count: 1 })
	}
	return [...seen.entries()]
		.sort(([a, x], [b, y]) => {
			if (a === '' || b === '') return a === b ? 0 : a === '' ? 1 : -1
			const xn = typeof x.value === 'number' ? x.value : isRich(x.value) ? plainNumber(x.value) : null
			const yn = typeof y.value === 'number' ? y.value : isRich(y.value) ? plainNumber(y.value) : null
			if (xn !== null && yn !== null) return xn - yn
			if ((xn === null) !== (yn === null)) return xn !== null ? -1 : 1
			return compareText(a, b)
		})
		.map(([text, { count }]) => ({ text, count }))
}

/** Puts a filter on a range of a sheet (replacing any it had), with no column filtered yet. */
export function createFilter(spreadsheet: Spreadsheet, sheetId: string, range: CellRange): Spreadsheet {
	return updateSheet(spreadsheet, sheetId, (sheet) => ({ ...sheet, filter: { range: formatRange(range), columns: {} } }))
}

/** Removes a sheet's filter (its rows show again). */
export function removeFilter(spreadsheet: Spreadsheet, sheetId: string): Spreadsheet {
	const sheet = spreadsheet.sheets.find((s) => s.sheet === sheetId)
	if (!sheet?.filter) return spreadsheet
	return updateSheet(spreadsheet, sheetId, (s) => {
		const next = { ...s }
		delete next.filter
		return next
	})
}

/** Sets (or, with nothing to filter, clears) one column's filter. */
export function setColumnFilter(spreadsheet: Spreadsheet, sheetId: string, col: number, filter: ColumnFilter | undefined): Spreadsheet {
	const sheet = spreadsheet.sheets.find((s) => s.sheet === sheetId)
	if (!sheet?.filter) return spreadsheet
	const columns = { ...(sheet.filter.columns ?? {}) }
	const empty = !filter || (!filter.hidden?.length && !filter.condition)
	if (empty) delete columns[String(col)]
	else {
		const next: ColumnFilter = {}
		if (filter.hidden?.length) next.hidden = [...filter.hidden]
		if (filter.condition) next.condition = filter.condition
		columns[String(col)] = next
	}
	return updateSheet(spreadsheet, sheetId, (s) => ({ ...s, filter: { ...s.filter!, columns } }))
}

/**
 * The block of data around a cell, as Sheets picks it for a filter or chart when only one cell is
 * selected: grown in every direction while the row or column next to it holds something.
 * @param isEmpty - whether a cell shows nothing
 */
export function dataRegion(at: CellPosition, isEmpty: (row: number, col: number) => boolean, limit: { rows: number; cols: number }): CellRange {
	let top = at.row
	let bottom = at.row
	let left = at.col
	let right = at.col
	const rowHas = (row: number) => {
		for (let col = Math.max(0, left - 1); col <= Math.min(limit.cols - 1, right + 1); col++) if (!isEmpty(row, col)) return true
		return false
	}
	const colHas = (col: number) => {
		for (let row = Math.max(0, top - 1); row <= Math.min(limit.rows - 1, bottom + 1); row++) if (!isEmpty(row, col)) return true
		return false
	}
	for (let grew = true, guard = 0; grew && guard < 10_000; guard++) {
		grew = false
		if (top > 0 && rowHas(top - 1)) (top--, (grew = true))
		if (bottom < limit.rows - 1 && rowHas(bottom + 1)) (bottom++, (grew = true))
		if (left > 0 && colHas(left - 1)) (left--, (grew = true))
		if (right < limit.cols - 1 && colHas(right + 1)) (right++, (grew = true))
	}
	return { start: { row: top, col: left }, end: { row: bottom, col: right } }
}

/*
	──────────────────────────────
	     Skipping filtered rows
	──────────────────────────────
*/

/**
 * Copied cells without some rows (filtered ones): the rows below move up, merges crossing a dropped row
 * are left out. Each kept row remembers where it was (`sourceRows`), so pasting shifts its formulas by
 * how far that row really moves.
 */
export function skipHiddenRows(copied: CopiedCells, hidden: ReadonlySet<number>): CopiedCells {
	const first = copied.range.start.row
	const kept: number[] = []
	for (let row = first; row <= copied.range.end.row; row++) if (!hidden.has(row)) kept.push(row - first)
	if (kept.length === copied.rows.length || !kept.length) return copied
	const newIndex = new Map(kept.map((old, i) => [old, i]))
	const merges = copied.merges.flatMap((m) => {
		for (let r = m.start.row; r <= m.end.row; r++) if (!newIndex.has(r)) return []
		return [{ start: { row: newIndex.get(m.start.row)!, col: m.start.col }, end: { row: newIndex.get(m.end.row)!, col: m.end.col } }]
	})
	return {
		...copied,
		range: { start: copied.range.start, end: { row: first + kept.length - 1, col: copied.range.end.col } },
		rows: kept.map((i) => copied.rows[i]),
		values: kept.map((i) => copied.values[i]),
		...(copied.plainValues && { plainValues: kept.map((i) => copied.plainValues![i]) }),
		merges,
		sourceRows: kept.map((i) => copied.sourceRows?.[i] ?? i)
	}
}

/**
 * A change kept out of some rows: cells of `after` in those rows (within `cols`) are put back as they
 * were in `before`, so filling or clearing a filtered range leaves its hidden rows alone, as in Sheets.
 */
export function keepRows(before: Spreadsheet, after: Spreadsheet, sheetId: string, rows: ReadonlySet<number>, cols: { start: number; end: number }): Spreadsheet {
	if (!rows.size || before === after) return after
	const inKept = (cell: CellData) => {
		if (cell.sheet !== sheetId) return false
		const at = parseCell(cell.cell)
		return !!at && rows.has(at.row) && at.col >= cols.start && at.col <= cols.end
	}
	const old = cellMap(before, sheetId)
	const cells = after.cells.filter((cell) => !inKept(cell))
	for (const cell of old.values()) if (inKept(cell)) cells.push(cell)
	return { ...after, cells }
}
