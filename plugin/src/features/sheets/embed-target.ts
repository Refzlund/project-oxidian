/*
	──────────────────────────────
	    What `#…` in an embed shows
	──────────────────────────────
	`![[Budget#…]]` of a spreadsheet note shows part of it. The text after `#` is looked up, in this
	order, and the first match wins:

	1. a sheet's name (`#Sheet 2`): that sheet's used area
	2. a named range (`#Summary`): its cells
	3. a chart's name (`#Spending`): the chart
	4. a range (`#A1:C8`, `#'Sheet 2'!A1:C8`): those cells, on the first sheet unless it names one
	5. anything else is a heading or block of the note's own text, as in any note

	→ KEY: names come before ranges, so a sheet called `Q1` (which reads as a cell) is the sheet; and a
	  sheet before a named range before a chart, as "Engine and file format for spreadsheets" decided for
	  sheets and names, with charts added after both. The values section's sheet names are bold lines,
	  not headings, so step 5 never finds them.
	→ NOTE: pure; `inline-sheet.ts` shows what this finds.
*/

import { parseSheetRangeReference, type CellRange } from './address'
import type { SheetChartData, Spreadsheet } from './model'
import { sortedSheets } from './tabs'

/** What an embed's subpath points at. */
export type EmbedTarget =
	/** A sheet's used area (`range` null) or some of its cells. */
	| { kind: 'cells'; sheetId: string; range: CellRange | null }
	/** A chart floating on a sheet. */
	| { kind: 'chart'; chart: SheetChartData }
	/** Something the spreadsheet doesn't have: a heading or block of the note's text. */
	| { kind: 'text'; subpath: string }
	/** A name or range that points nowhere any more (a named range whose cells were deleted, an unknown sheet). */
	| { kind: 'missing'; message: string }

/**
 * What `![[Note#subpath]]` shows of a spreadsheet; see the section note for the order.
 * @param subpath - as Obsidian passes it: `#A1:C8`, `#Sheet 2`, or empty for the whole first sheet
 */
export function resolveEmbedTarget(spreadsheet: Spreadsheet, subpath: string): EmbedTarget {
	const text = subpath.replace(/^#/, '').trim()
	const sheets = sortedSheets(spreadsheet)
	const first = sheets[0]
	if (!text) return { kind: 'cells', sheetId: first.sheet, range: null }
	const lower = text.toLowerCase()

	const sheet = sheets.find((s) => s.name.toLowerCase() === lower)
	if (sheet) return { kind: 'cells', sheetId: sheet.sheet, range: null }

	const named = spreadsheet.names.find((n) => n.name.toLowerCase() === lower)
	if (named) {
		const cells = rangeOnSheet(spreadsheet, named.range)
		return cells ?? { kind: 'missing', message: `The named range “${named.name}” points nowhere any more (${named.range}).` }
	}

	const chart = chartNamed(spreadsheet, text)
	if (chart) return { kind: 'chart', chart }

	const range = parseSheetRangeReference(text)
	if (range) return rangeOnSheet(spreadsheet, text) ?? { kind: 'missing', message: `There’s no sheet called “${range.sheet}”.` }

	return { kind: 'text', subpath: `#${text}` }
}

/**
 * The chart a name means: by its name, whatever the capitals; a chart without a name answers to its title.
 * @returns null when no chart has that name
 */
export function chartNamed(spreadsheet: Spreadsheet, name: string): SheetChartData | null {
	const lower = name.trim().toLowerCase()
	if (!lower) return null
	const byName = spreadsheet.charts.find((c) => c.name?.trim().toLowerCase() === lower)
	if (byName) return byName
	return spreadsheet.charts.find((c) => !c.name?.trim() && c.definition.title?.trim().toLowerCase() === lower) ?? null
}

/** Range text (`A1:C4`, `'Sheet 2'!A1`) as cells of a sheet, the first sheet when it names none; null when it can't be read or its sheet doesn't exist. */
function rangeOnSheet(spreadsheet: Spreadsheet, text: string): EmbedTarget | null {
	const reference = parseSheetRangeReference(text)
	if (!reference) return null
	const sheets = sortedSheets(spreadsheet)
	const sheet = reference.sheet === undefined ? sheets[0] : sheets.find((s) => s.name.toLowerCase() === reference.sheet!.toLowerCase())
	return sheet ? { kind: 'cells', sheetId: sheet.sheet, range: reference.range } : null
}

/**
 * The cells an embed shows: the range cut down to the sheet's used area (a whole column `A:A` stops at the
 * last row with data), or the used area itself; at least one cell.
 * @param used - the used area's size, as rows and columns from A1
 */
export function shownArea(range: CellRange | null, used: { rows: number; cols: number }): CellRange {
	const rows = Math.max(1, used.rows)
	const cols = Math.max(1, used.cols)
	if (!range) return { start: { row: 0, col: 0 }, end: { row: rows - 1, col: cols - 1 } }
	const whole = (end: number, start: number, limit: number) => (end - start > 5000 ? Math.max(start, limit - 1) : end)
	return {
		start: range.start,
		end: { row: whole(range.end.row, range.start.row, rows), col: whole(range.end.col, range.start.col, cols) }
	}
}
