/*
	──────────────────────────────
	      Charts on a sheet
	──────────────────────────────
	Charts float over a sheet (Sheets' "Insert chart"): each is a line of the block (`SheetChartData`)
	with a name, the cell it's anchored to and its size, and a definition whose `data` is a range of the
	spreadsheet. These are the changes to them and the reading of their data, as pure functions; the
	grid's chart layer (`floating-charts.svelte.ts`) draws them and calls these.

	→ KEY: a chart's data range without a sheet name is on the chart's own sheet, as `structure.ts`
	  and `tabs.ts` already rewrite it (so inserting rows moves it, and renaming a sheet follows).
	→ KEY: the table handed to the chart component is the range's VALUES, errors as gaps, with each
	  column's number format, so a currency column reads as currency in tooltips.
*/

import { formatCell, parseSheetRangeReference, type CellPosition, type CellRange } from './address'
import { withContent } from './emphasis'
import { unwrapEmphasis } from './engine/input'
import type { ChartCell, ChartTable } from '../charts/definition'
import { chartNumber } from '../math/coerce'
import { isRich } from '../math/value'
import { chartDefinitionOf, isCellError, type CellValue, type NumberFormat, type SheetChartData, type Spreadsheet } from './model'
import { formatCellValue } from './number-format'
import { sortedSheets } from './tabs'

/** Characters a chart's name can't have: links couldn't hold them (`![[Budget#Spending]]`). */
const unsafeName = /[|#^[\]\\]/

/** The default size of a new chart, in px. */
export const newChartSize = { width: 480, height: 300 }

/** Why a name can't be used for a chart (null when it can): empty, too long, unsafe in a link, or taken. */
export function chartNameProblem(spreadsheet: Spreadsheet, chartId: string | null, name: string): string | null {
	const trimmed = name.trim()
	if (!trimmed) return 'A chart needs a name.'
	if (trimmed.length > 100) return 'Chart names can be at most 100 characters long.'
	if (unsafeName.test(trimmed)) return 'Chart names can’t contain | # ^ [ ] or \\.'
	const taken = spreadsheet.charts.some((c) => c.chart !== chartId && c.name?.trim().toLowerCase() === trimmed.toLowerCase())
	return taken ? `There’s already a chart called “${trimmed}”.` : null
}

/**
 * A name no chart has yet: `base` when it is free and usable (its unsafe characters dropped), else `base 2`,
 * `base 3`…; without a base, `Chart 1`, `Chart 2`…
 */
export function freeChartName(spreadsheet: Spreadsheet, base?: string): string {
	const clean = base?.replace(/[|#^[\]\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80)
	if (clean && !chartNameProblem(spreadsheet, null, clean)) return clean
	const stem = clean || 'Chart'
	for (let n = clean ? 2 : 1; ; n++) {
		const name = `${stem} ${n}`
		if (!chartNameProblem(spreadsheet, null, name)) return name
	}
}

/** A chart id no chart has, random so two devices adding charts don't pick the same one. */
export function newChartId(spreadsheet: Spreadsheet, random: () => number = Math.random): string {
	const taken = new Set(spreadsheet.charts.map((c) => c.chart))
	for (;;) {
		const id = `c${Math.floor(random() * 36 ** 6).toString(36).padStart(6, '0')}`
		if (!taken.has(id)) return id
	}
}

/** Adds a chart line. */
export function addChart(spreadsheet: Spreadsheet, chart: SheetChartData): Spreadsheet {
	return { ...spreadsheet, charts: [...spreadsheet.charts, chart] }
}

/** Changes one chart (by id); the spreadsheet is returned as it was when nothing changed. */
export function updateChart(spreadsheet: Spreadsheet, chartId: string, change: (chart: SheetChartData) => SheetChartData): Spreadsheet {
	let changed = false
	const charts = spreadsheet.charts.map((chart) => {
		if (chart.chart !== chartId) return chart
		const next = change(chart)
		changed ||= next !== chart
		return next
	})
	return changed ? { ...spreadsheet, charts } : spreadsheet
}

/** Removes a chart. */
export function removeChart(spreadsheet: Spreadsheet, chartId: string): Spreadsheet {
	const charts = spreadsheet.charts.filter((c) => c.chart !== chartId)
	return charts.length === spreadsheet.charts.length ? spreadsheet : { ...spreadsheet, charts }
}

/** Where a chart's data is: a sheet and a range of it. */
export interface ChartArea {
	sheetId: string
	range: CellRange
}

/**
 * The cells a chart draws, from its definition's `data.range`: on the chart's own sheet unless the range
 * names another (`'Sheet 2'!A1:C9`).
 * @returns the area, or a sentence saying why there is none (no range, a range that can't be read, a sheet that doesn't exist)
 */
export function chartArea(spreadsheet: Spreadsheet, chart: SheetChartData): ChartArea | { error: string } {
	const definition = chartDefinitionOf(chart)
	if (!definition) return { error: 'A function plot reads no range.' }
	const data = definition.data as { range?: unknown }
	if (typeof data?.range !== 'string' || !data.range.trim()) return { error: 'Type the range to chart, such as A1:C12.' }
	const text = data.range.trim().replace(/^\{\{\s*|\s*\}\}$/g, '')
	const reference = parseSheetRangeReference(text)
	if (!reference) return { error: `“${data.range}” isn’t a range of this spreadsheet. Write it like A1:C12.` }
	if (reference.sheet === undefined) return { sheetId: chart.sheet, range: reference.range }
	const sheet = sortedSheets(spreadsheet).find((s) => s.name.toLowerCase() === reference.sheet!.toLowerCase())
	return sheet ? { sheetId: sheet.sheet, range: reference.range } : { error: `There’s no sheet called “${reference.sheet}”.` }
}

/**
 * The table a chart component draws, from a range's values: errors become gaps, a rich value its number (or a
 * gap; `math/coerce.ts`), and numbers are formatted as the first number of their column is (`formatOf`).
 * @param values - the range's values, row by row
 * @param formatOf - a cell's number format, by row and column within the range
 */
export function chartTable(values: readonly (readonly CellValue[])[], formatOf: (row: number, column: number) => NumberFormat | undefined = () => undefined, locale?: string): ChartTable {
	const rows: ChartCell[][] = values.map((row) => row.map((value) => (isCellError(value) ? null : isRich(value) ? chartNumber(value) : value)))
	const formats = new Map<number, NumberFormat | undefined>()
	const columnFormat = (column: number) => {
		if (formats.has(column)) return formats.get(column)
		const row = values.findIndex((r) => typeof r[column] === 'number')
		const format = row === -1 ? undefined : formatOf(row, column)
		formats.set(column, format)
		return format
	}
	return { rows, format: (value, column) => formatCellValue(value, columnFormat(column), locale) }
}

/** The sheet cell behind a cell of a chart's table (row and column within the data range). */
export function tableCell(area: ChartArea, row: number, column: number): CellPosition {
	return { row: area.range.start.row + row, col: area.range.start.col + column }
}

/**
 * The cells of a chart's table that a selection covers (on the same sheet), as rows and columns within the
 * data range, for the chart to emphasise their points. At most `limit` of them, so selecting a whole
 * column of a huge sheet stays quick.
 */
export function selectedTableCells(area: ChartArea, sheetId: string, ranges: readonly CellRange[], limit = 2000): { row: number; column: number }[] {
	if (sheetId !== area.sheetId) return []
	const out: { row: number; column: number }[] = []
	const data = area.range
	for (const range of ranges) {
		const top = Math.max(range.start.row, data.start.row)
		const bottom = Math.min(range.end.row, data.end.row)
		const left = Math.max(range.start.col, data.start.col)
		const right = Math.min(range.end.col, data.end.col)
		for (let row = top; row <= bottom; row++) {
			for (let col = left; col <= right; col++) {
				out.push({ row: row - data.start.row, column: col - data.start.col })
				if (out.length >= limit) return out
			}
		}
	}
	return out
}

/** What is inside a cell input's emphasis (`**12**` → `12`). */
function contentOf(input: string): string {
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end)
}

/**
 * Whether a cell holds a plain number that dragging a point may change: a typed number (inside any
 * emphasis, `**12**`), not a formula, not a spilled value. Percentages typed with their sign count, and keep it.
 * @param input - what was typed in the cell
 */
export function isPlainNumber(input: string | undefined, value: CellValue): boolean {
	if (typeof value !== 'number' || input === undefined) return false
	const text = contentOf(input).trim()
	if (!text || text.startsWith('=') || text.startsWith('$') || text.startsWith("'")) return false
	return /^[+-]?(\d[\d,]*)?(\.\d+)?(e[+-]?\d+)?%?$/i.test(text) && /\d/.test(text)
}

/** The input for a dragged value: as a percentage when the cell was typed as one, else a plain number; in the cell's emphasis (`**12**` → `**13.5**`). */
export function draggedInput(input: string, value: number): string {
	const typed = contentOf(input).trim().endsWith('%') ? `${Number((value * 100).toPrecision(12))}%` : String(Number(value.toPrecision(12)))
	return withContent(input, typed)
}

/** The cell a chart is anchored to, as a position (A1 when the anchor can't be read). */
export function anchorCell(chart: SheetChartData): CellPosition {
	const at = parseSheetRangeReference(chart.anchor.cell)?.range.start
	return at ?? { row: 0, col: 0 }
}

/**
 * A chart's anchor for a box whose top-left corner is at a point of the sheet (in its own pixels from A1),
 * given where the rows and columns start: the cell under the corner and the offset inside it.
 */
export function anchorAt(x: number, y: number, size: { width: number; height: number }, lines: { colAt(x: number): number; colStart(col: number): number; rowAt(y: number): number; rowStart(row: number): number }): SheetChartData['anchor'] {
	const col = lines.colAt(Math.max(0, x))
	const row = lines.rowAt(Math.max(0, y))
	return {
		cell: formatCell({ row, col }),
		dx: Math.round(Math.max(0, x) - lines.colStart(col)),
		dy: Math.round(Math.max(0, y) - lines.rowStart(row)),
		width: Math.round(size.width),
		height: Math.round(size.height)
	}
}
