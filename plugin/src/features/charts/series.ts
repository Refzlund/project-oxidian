/*
	──────────────────────────────
	       Reading the data
	──────────────────────────────
	Turns a chart definition and its resolved table into named, coloured series of numbers: the one
	shape every layout reads. Everything here is pure, so a sheet, a note and a drawing read data alike.

	→ KEY: a series' values are indexed by DATA row (the header excluded). `firstRow` maps an index back
	  to the table's own row, which is what a sheet needs to select the cell under a point.
	→ GOTCHA: anything that is not a finite number (text, `true`, an error arriving as `null`) is a GAP
	  (`null`), never a zero — a zero would draw a value nobody wrote.
*/

import { stack, stackOffsetDiverging, stackOrderNone } from 'd3-shape'
import { isColor } from '../../shared/colors'
import { formatNumber } from './scales'
import type { ChartCell, ChartDefinition, ChartTable, ChartType } from './definition'

// → NOTE: purple sits last: in the default theme it is nearly the accent colour, so series 1 and 5 would look alike.
/** The colours series take in turn when their definition names none: theme names, so they follow the theme. */
export const palette = ['accent', 'blue', 'orange', 'green', 'red', 'cyan', 'pink', 'yellow', 'purple'] as const

/** One series, read from its column. */
export interface ChartSeries {
	/** The data column its values come from, 0-based within the data (as in the definition). */
	column: number
	/** Shown in the legend, tooltips and announcements. */
	name: string
	/** A theme colour name (`accent`, `red`, …) or `#rrggbb`; turned into CSS by `strokeCss`. */
	color: string
	/** How it is drawn: bars or a line. Only `combo` charts mix the two. */
	as: 'column' | 'line'
	/** One value per data row; `null` is a gap. */
	values: (number | null)[]
}

/** A chart whose data could be read. */
export interface ResolvedChart {
	kind: 'chart'
	type: ChartType
	/** The definition's title, if any. */
	title: string | null
	/** The definition's description, if any. */
	description: string | null
	/** The label of each data row along the category axis (the slices of a pie). */
	categories: string[]
	/** The x column read as numbers, for scatter charts; `null` where a cell holds no number. */
	xValues: (number | null)[]
	/** The data column the labels come from. */
	xColumn: number
	/** The labels column's header (or a stand-in), used as the x axis' name in a scatter tooltip. */
	xName: string
	series: ChartSeries[]
	/** The table row holding data row 0: 1 when there is a header row, else 0. */
	firstRow: number
	stacked: boolean
	legend: 'top' | 'bottom' | 'right' | 'none'
	axes: { x: string | null; y: string | null }
	/** Whether each value is written beside its mark. */
	labels: boolean
	/** The sheet's own number formatting, when the data came from a sheet. */
	format: ((value: number, column: number) => string) | null
}

/** A chart whose data could not be read, with a sentence saying why (shown in the chart's box). */
export interface ChartError {
	kind: 'error'
	message: string
}

/** What `resolveChart` returns. */
export type ChartResult = ResolvedChart | ChartError

/**
 * A cell as a number, or `null` for a gap.
 * @param cell - a resolved cell; numeric text such as `' 12.5 '` counts (rows written into a chart are often text)
 * @returns the finite number it holds, or `null` for text, booleans, empty and error cells
 */
export function cellNumber(cell: ChartCell | undefined): number | null {
	if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null
	if (typeof cell !== 'string') return null
	const trimmed = cell.trim()
	if (trimmed === '') return null
	const value = Number(trimmed)
	return Number.isFinite(value) ? value : null
}

/**
 * A cell as label text.
 * @param cell - a resolved cell
 * @param format - the sheet's formatting for numbers in this column; plain `String` otherwise, so a year
 *   stays `2024` rather than gaining a thousands separator
 */
function cellText(cell: ChartCell | undefined, format: ((value: number) => string) | null): string {
	if (cell === null || cell === undefined) return ''
	if (typeof cell === 'number') return format ? format(cell) : String(cell)
	return String(cell)
}

/** The chart types whose series are drawn as bars. */
const barTypes: ReadonlySet<ChartType> = new Set(['column', 'bar'])

/**
 * Reads a chart's data into series. Pure: the same definition and table always give the same result.
 * @param definition - the chart as written down; `x`, `series`, `headers` and the rest have their documented defaults
 * @param table - the data already resolved from `definition.data`, header row first when `headers` is on
 * @returns the resolved chart, or a `ChartError` whose message says in plain words what is wrong
 * @example resolveChart({ type: 'column', data: { rows: [] } }, { rows: [['M', 'Sales'], ['Jan', 3]] })
 */
export function resolveChart(definition: ChartDefinition, table: ChartTable): ChartResult {
	// Trailing empty rows (a range drawn past the data) are dropped; empty rows inside stay, as gaps, so
	// every index still points at the table's own row.
	const isEmpty = (row: ChartCell[]) => row.every((cell) => cell === null || cell === '')
	let end = table.rows.length
	while (end > 0 && isEmpty(table.rows[end - 1])) end--
	const rows = table.rows.slice(0, end)
	const width = rows.reduce((most, row) => Math.max(most, row.length), 0)
	if (rows.length === 0 || width === 0) return { kind: 'error', message: "There's no data to chart." }

	const headers = definition.headers ?? true
	const firstRow = headers ? 1 : 0
	const header = headers ? rows[0] : []
	const dataRows = rows.slice(firstRow)
	if (dataRows.length === 0) return { kind: 'error', message: 'The data has a header row but no values under it.' }

	const x = definition.x ?? 0
	if (!Number.isInteger(x) || x < 0 || x >= width) {
		return { kind: 'error', message: `The labels column (column ${x + 1}) is outside the data, which has ${width} ${width === 1 ? 'column' : 'columns'}.` }
	}

	const columnName = (column: number, fallback: string) => {
		const text = headers ? cellText(header[column], null).trim() : ''
		return text || fallback
	}

	const written = definition.series
	let picked: { column: number; name?: string; color?: string; as?: 'column' | 'line' }[]
	if (written && written.length > 0) {
		for (const [i, s] of written.entries()) {
			if (!Number.isInteger(s.column) || s.column < 0 || s.column >= width) {
				return { kind: 'error', message: `Series ${i + 1} reads column ${s.column + 1}, but the data has ${width} ${width === 1 ? 'column' : 'columns'}.` }
			}
		}
		picked = written
	} else {
		// Like Sheets: by default only the columns that hold numbers become series.
		picked = []
		for (let column = 0; column < width; column++) {
			if (column !== x && dataRows.some((row) => cellNumber(row[column]) !== null)) picked.push({ column })
		}
	}
	if (picked.length === 0) return { kind: 'error', message: 'No column of the data holds numbers to chart.' }

	const format = table.format ?? null
	const xFormat = format ? (value: number) => format(value, x) : null
	let uncoloured = 0
	const series: ChartSeries[] = picked.map((s, i) => {
		const color = s.color && isColor(s.color) && s.color !== 'none' ? s.color : palette[uncoloured++ % palette.length]
		const as: 'column' | 'line' = definition.type === 'combo' ? (s.as ?? (i === 0 ? 'column' : 'line')) : barTypes.has(definition.type) ? 'column' : 'line'
		return {
			column: s.column,
			name: s.name?.trim() || columnName(s.column, `Series ${i + 1}`),
			color,
			as,
			values: dataRows.map((row) => cellNumber(row[s.column]))
		}
	})

	if (definition.type === 'pie' || definition.type === 'doughnut') {
		if (!series[0].values.some((v) => v !== null && v > 0)) return { kind: 'error', message: 'A pie needs at least one positive number.' }
	}
	if (definition.type === 'scatter' && !dataRows.some((row) => cellNumber(row[x]) !== null)) {
		return { kind: 'error', message: `A scatter chart needs numbers in its x column (column ${x + 1}).` }
	}

	return {
		kind: 'chart',
		type: definition.type,
		title: definition.title?.trim() || null,
		description: definition.description?.trim() || null,
		categories: dataRows.map((row) => cellText(row[x], xFormat)),
		xValues: dataRows.map((row) => cellNumber(row[x])),
		xColumn: x,
		xName: columnName(x, 'x'),
		series,
		firstRow,
		stacked: !!definition.stacked && (barTypes.has(definition.type) || definition.type === 'area' || definition.type === 'combo'),
		legend: definition.legend ?? 'bottom',
		axes: { x: definition.axes?.x?.trim() || null, y: definition.axes?.y?.trim() || null },
		labels: !!definition.labels,
		format
	}
}

/** The bottom and top of one stacked value. */
export type StackSpan = [number, number]

/**
 * Stacks series on top of each other: positive values grow up from zero, negative ones down, each on
 * their own pile (as Sheets does), so a negative never hides a positive.
 * @param values - per series, one value per data row; `null` counts as zero height
 * @returns per series and row, the `[bottom, top]` the value spans
 * @example stackValues([[1, 2], [3, -1]]) // [[[0,1],[0,2]], [[1,4],[-1,0]]]
 */
export function stackValues(values: (number | null)[][]): StackSpan[][] {
	if (values.length === 0) return []
	const length = Math.max(...values.map((v) => v.length))
	const keys = values.map((_, i) => i)
	const rows = Array.from({ length }, (_, row) => keys.map((key) => values[key][row] ?? 0))
	const stacked = stack<number[], number>()
		.keys(keys)
		.value((row, key) => row[key])
		.order(stackOrderNone)
		.offset(stackOffsetDiverging)(rows)
	return stacked.map((layer) => layer.map((span) => [span[0], span[1]] as StackSpan))
}

/** One slice of a pie. */
export interface PieSlice {
	/** The data row (category) it shows. */
	index: number
	label: string
	value: number
	/** Its share of the shown slices, 0–1. */
	share: number
	/** A theme colour name, by category, so a slice keeps its colour when others are hidden. */
	color: string
}

/**
 * The slices of a pie or doughnut, from the chart's first series. Gaps, zeros and negatives make no
 * slice (a pie can't show them); hidden slices leave the total, so the others' shares add up to 100%.
 * @param chart - a resolved pie or doughnut
 * @param hidden - the categories hidden from the legend
 */
export function pieSlices(chart: ResolvedChart, hidden: ReadonlySet<number> = new Set()): PieSlice[] {
	const values = chart.series[0]?.values ?? []
	const shown = values.flatMap((value, index) => (value !== null && value > 0 && !hidden.has(index) ? [{ index, value }] : []))
	const total = shown.reduce((sum, s) => sum + s.value, 0)
	return shown.map(({ index, value }) => ({
		index,
		label: chart.categories[index] ?? '',
		value,
		share: total > 0 ? value / total : 0,
		color: palette[index % palette.length]
	}))
}

/**
 * A value as text: in the sheet's format for its column when the data came from a sheet, else as a
 * plain grouped number.
 * @param column - the data column the value comes from (picks the sheet's format)
 * @param locale - a BCP 47 tag for plain numbers; absent: the system's
 * @param digits - the most decimals for a plain number
 */
export function formatValue(chart: ResolvedChart, value: number, column: number, locale?: string, digits = 2): string {
	return chart.format ? chart.format(value, column) : formatNumber(value, digits, locale)
}

/** What each chart type is called in words. */
const typeNames: Record<ChartType, string> = {
	column: 'Column chart',
	bar: 'Bar chart',
	line: 'Line chart',
	area: 'Area chart',
	pie: 'Pie chart',
	doughnut: 'Doughnut chart',
	scatter: 'Scatter chart',
	combo: 'Column and line chart'
}

/**
 * A chart's accessible name: its title, or what kind of chart it is.
 * @example chartName({ type: 'pie' }) // 'Pie chart'
 */
export function chartName(definition: Pick<ChartDefinition, 'type' | 'title'>): string {
	return definition.title?.trim() || typeNames[definition.type] || 'Chart'
}

/** Joins names as a sentence does: `A`, `A and B`, `A, B and C`. */
function listOf(names: string[]): string {
	return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * A sentence saying what a chart shows, for screen readers and search: the definition's own
 * description, or one made from the data.
 * @example describeChart(chart) // 'Column chart of Sales and Costs by Month, 3 rows.'
 */
export function describeChart(chart: ResolvedChart): string {
	if (chart.description) return chart.description
	const count = chart.categories.length
	const pie = chart.type === 'pie' || chart.type === 'doughnut'
	const names = pie ? [chart.series[0].name] : chart.series.map((s) => s.name)
	return `${typeNames[chart.type]} of ${listOf(names)} by ${chart.xName}, ${count} ${count === 1 ? 'row' : 'rows'}.`
}

/** The chart's data as text cells, for the hidden table screen readers read. */
export interface DataTable {
	/** The labels column's name, then each series' name. */
	headers: string[]
	/** Per data row: its label, then each series' value (`—` for a gap). */
	rows: string[][]
}

/**
 * The chart's data as a table of text, formatted as the chart shows it.
 * @param locale - for plain numbers; the sheet's own formats win when present
 */
export function dataTable(chart: ResolvedChart, locale?: string): DataTable {
	return {
		headers: [chart.xName, ...chart.series.map((s) => s.name)],
		rows: chart.categories.map((label, i) => [label || '—', ...chart.series.map((s) => (s.values[i] === null ? '—' : formatValue(chart, s.values[i]!, s.column, locale)))])
	}
}
