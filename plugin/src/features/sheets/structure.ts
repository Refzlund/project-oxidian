/*
	──────────────────────────────
	  Inserting and deleting lines
	──────────────────────────────
	Rows and columns inserted or deleted on one sheet, with everything that points at cells following,
	as Sheets does: the cells themselves, formulas on every sheet (`adjustForStructure`), merges, the
	filter, named ranges, charts (where they sit and the data they draw), sizes, hidden lines and the
	frozen area.

	→ KEY: references are rewritten by the engine (`engine/refs.ts`); this module only says what
	  moved. Range text stored outside formulas goes through the same rewrite (`rewriteRangeText`).
	→ NOTE: `{{Budget:A1}}` in other notes isn't rewritten: like a link to a heading, it names a place.
*/

import { formatCell, maxCols, maxRows, parseCell, parseRange, type CellPosition, type CellRange } from './address'
import { adjustForStructure, type StructureChange } from './engine/refs'
import { sheetById } from './edit'
import { moveCells } from './move'
import type { CellData, SheetChartData, SheetData, Spreadsheet } from './model'
import { rewriteRangeText } from './relocate'

/** Inserts `count` empty rows or columns before index `at` (0-based). */
export function insertLines(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col', at: number, count: number): Spreadsheet {
	return count > 0 ? changeLines(spreadsheet, sheetId, axis, at, count) : spreadsheet
}

/** Deletes `count` rows or columns starting at index `at`, with their cells. */
export function deleteLines(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col', at: number, count: number): Spreadsheet {
	return count > 0 ? changeLines(spreadsheet, sheetId, axis, at, -count) : spreadsheet
}

/**
 * Moves `count` rows or columns starting at `at` so they start at `to` (counted in the order after the
 * move), as dragging a row header does in Sheets: references to the moved cells follow them. Built from
 * an insertion, a cut and paste (`moveCells`) and a deletion, so each part keeps its own rules.
 */
export function moveLines(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col', at: number, count: number, to: number): Spreadsheet {
	if (count <= 0 || to === at || to < 0) return spreadsheet
	const moved = linesMoved(spreadsheet, sheetId, axis, at, count, to)
	return carryLineLooks(moved, sheetId, axis, sheetById(spreadsheet, sheetId), at, count, to)
}

/** The cells part of `moveLines`: an insertion, a cut and paste, and a deletion. */
function linesMoved(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col', at: number, count: number, to: number): Spreadsheet {
	const lines = (start: number): CellRange =>
		axis === 'row'
			? { start: { row: start, col: 0 }, end: { row: start + count - 1, col: maxCols - 1 } }
			: { start: { row: 0, col: start }, end: { row: maxRows - 1, col: start + count - 1 } }
	const origin = (start: number): CellPosition => (axis === 'row' ? { row: start, col: 0 } : { row: 0, col: start })
	if (to > at) {
		const landing = to + count
		const opened = insertLines(spreadsheet, sheetId, axis, landing, count)
		const moved = moveCells(opened, sheetId, lines(at), sheetId, origin(landing))
		return deleteLines(moved, sheetId, axis, at, count)
	}
	const opened = insertLines(spreadsheet, sheetId, axis, to, count)
	const moved = moveCells(opened, sheetId, lines(at + count), sheetId, origin(to))
	return deleteLines(moved, sheetId, axis, at + count, count)
}

/** The moved lines' sizes and hidden flags, as they were before the move, put on the lines' new places. */
function carryLineLooks(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col', before: SheetData, at: number, count: number, to: number): Spreadsheet {
	const sizes = axis === 'row' ? 'rows' : 'cols'
	const hidden = axis === 'row' ? 'hiddenRows' : 'hiddenCols'
	const sheet = sheetById(spreadsheet, sheetId)
	const nextSizes: Record<string, number> = { ...(sheet[sizes] ?? {}) }
	const nextHidden = new Set(sheet[hidden] ?? [])
	for (let i = 0; i < count; i++) {
		const size = before[sizes]?.[String(at + i)]
		if (size === undefined) delete nextSizes[String(to + i)]
		else nextSizes[String(to + i)] = size
		if (before[hidden]?.includes(at + i)) nextHidden.add(to + i)
		else nextHidden.delete(to + i)
	}
	const next: SheetData = { ...sheet }
	if (Object.keys(nextSizes).length) next[sizes] = nextSizes
	else delete next[sizes]
	if (nextHidden.size) next[hidden] = [...nextHidden].sort((a, b) => a - b)
	else delete next[hidden]
	return { ...spreadsheet, sheets: spreadsheet.sheets.map((s) => (s.sheet === sheetId ? next : s)) }
}

/** Lines inserted (count > 0) or deleted (count < 0). */
function changeLines(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col', at: number, count: number): Spreadsheet {
	const sheet = sheetById(spreadsheet, sheetId)
	const change: StructureChange = { sheet: sheet.name, axis, at, count }
	const nameOf = new Map(spreadsheet.sheets.map((s) => [s.sheet, s.name]))
	const firstSheet = [...spreadsheet.sheets].sort((a, b) => a.order - b.order)[0]
	const moveIndex = (index: number): number | null => movedIndex(index, at, count)

	const cells: CellData[] = []
	for (const cell of spreadsheet.cells) {
		let next = cell
		if (cell.sheet === sheetId) {
			const position = parseCell(cell.cell)
			if (!position) continue
			const moved = moveIndex(position[axis])
			if (moved === null) continue
			next = { ...cell, cell: formatCell({ ...position, [axis]: moved }) }
		}
		// (Only formulas have references; every formula has an `=`.)
		if (next.input?.includes('=')) {
			const input = adjustForStructure(next.input, change, nameOf.get(cell.sheet) ?? sheet.name)
			if (input !== next.input) next = { ...next, input }
		}
		cells.push(next)
	}

	const sheets = spreadsheet.sheets.map((s) => (s.sheet === sheetId ? changeSheetLine(s, change, moveIndex) : s))
	const names = spreadsheet.names.map((named) => {
		const range = rewriteRangeText(named.range, (formula) => adjustForStructure(formula, change, firstSheet.name))
		// A name whose cells were all deleted points nowhere, as deleting its sheet leaves it (`tabs.ts`).
		return range === named.range ? named : { ...named, range: range ?? '#REF!' }
	})
	const charts = spreadsheet.charts.map((chart) => changeChart(chart, change, nameOf.get(chart.sheet) ?? sheet.name, chart.sheet === sheetId ? moveIndex : null, axis, at))
	return { ...spreadsheet, cells, sheets, names, charts }
}

/** Where index `index` goes when `count` lines are inserted (or deleted, negative) at `at`; null when it was deleted. */
function movedIndex(index: number, at: number, count: number): number | null {
	if (index < at) return index
	if (count > 0) return index + count
	if (index < at - count) return null
	return index + count
}

/** The changed sheet's own line: merges, filter, sizes, hidden lines and the frozen area. */
function changeSheetLine(sheet: SheetData, change: StructureChange, moveIndex: (index: number) => number | null): SheetData {
	const next: SheetData = { ...sheet }
	const adjust = (text: string) => rewriteRangeText(text, (formula) => adjustForStructure(formula, change, sheet.name))

	if (sheet.merges) {
		const merges = sheet.merges.map(adjust).filter((m): m is string => m !== null && isSeveralCells(m))
		if (merges.length) next.merges = merges
		else delete next.merges
	}
	if (sheet.filter) {
		const range = adjust(sheet.filter.range)
		if (range === null) delete next.filter
		else {
			const columns = change.axis === 'col' ? moveKeys(sheet.filter.columns, moveIndex) : sheet.filter.columns
			next.filter = { ...sheet.filter, range, columns }
		}
	}

	const sizes = change.axis === 'row' ? 'rows' : 'cols'
	if (sheet[sizes]) {
		const moved = moveKeys(sheet[sizes], moveIndex)
		if (Object.keys(moved).length) next[sizes] = moved
		else delete next[sizes]
	}
	const hidden = change.axis === 'row' ? 'hiddenRows' : 'hiddenCols'
	if (sheet[hidden]) {
		const moved = sheet[hidden].map(moveIndex).filter((i): i is number => i !== null)
		if (moved.length) next[hidden] = moved
		else delete next[hidden]
	}

	const frozen = change.axis === 'row' ? 'frozenRows' : 'frozenCols'
	const count = sheet[frozen] ?? 0
	if (count > 0) {
		const kept = change.count > 0 ? (change.at < count ? count + change.count : count) : count - overlap(change.at, -change.count, 0, count)
		if (kept > 0) next[frozen] = kept
		else delete next[frozen]
	}
	return next
}

/** A record keyed by line index with its keys moved (and deleted lines' keys dropped). */
function moveKeys<T>(record: Record<string, T>, moveIndex: (index: number) => number | null): Record<string, T> {
	const out: Record<string, T> = {}
	for (const [key, value] of Object.entries(record)) {
		const index = Number(key)
		if (!Number.isInteger(index)) {
			out[key] = value
			continue
		}
		const moved = moveIndex(index)
		if (moved !== null) out[String(moved)] = value
	}
	return out
}

/** Whether range text covers two or more cells (a merge shrunk to one cell is no merge). */
function isSeveralCells(text: string): boolean {
	const range = parseRange(text)
	return !!range && (range.start.row !== range.end.row || range.start.col !== range.end.col)
}

/** How many of the `length` lines from `at` fall within [from, to). */
function overlap(at: number, length: number, from: number, to: number): number {
	return Math.max(0, Math.min(at + length, to) - Math.max(at, from))
}

/**
 * A chart after the change: its data range follows (a data range left pointing nowhere is kept as it was,
 * so the chart shows the error rather than disappearing), and a chart on the changed sheet moves with
 * its anchor cell (to the first line after the deleted ones when that cell went).
 */
function changeChart(chart: SheetChartData, change: StructureChange, chartSheet: string, moveIndex: ((index: number) => number | null) | null, axis: 'row' | 'col', at: number): SheetChartData {
	let next = chart
	const data = chart.definition.data as { range?: unknown }
	if (typeof data?.range === 'string') {
		const range = rewriteRangeText(data.range, (formula) => adjustForStructure(formula, change, chartSheet))
		if (range !== null && range !== data.range) next = { ...next, definition: { ...next.definition, data: { ...data, range } as typeof chart.definition.data } }
	}
	const anchor = moveIndex ? parseRange(chart.anchor.cell)?.start : null
	if (anchor && moveIndex) {
		const moved = moveIndex(anchor[axis]) ?? at
		if (moved !== anchor[axis]) next = { ...next, anchor: { ...next.anchor, cell: formatCell({ ...anchor, [axis]: moved } as CellPosition) } }
	}
	return next
}
