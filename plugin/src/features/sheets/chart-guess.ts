/*
	──────────────────────────────
	   A chart from the selection
	──────────────────────────────
	"Insert chart" guesses what to draw from the selected cells, the way Sheets does, so the first
	chart is usually the right one and the editor is for adjusting:

	- a first row with no numbers over columns that hold numbers is the header row
	- the first column gives the labels; every other column holding numbers is a series
	- text labels make a column chart (a line chart past 30 rows), dates a line chart, all numbers a
	  scatter chart (two columns) or a line chart (more); one column on its own, a column chart
	- the title is the series' names (`Spending`, `Rent and Food`), and the legend goes when there's
	  one series

	Excel's "Recommended charts" goes a step further: a short list of the types that suit the data, the
	guess first (`recommendCharts`). "Insert chart" offers that list when it holds more than one.

	→ NOTE: pure; `sheet-charts.svelte.ts` reads the values and places the result.
*/

import { formatRange, type CellRange } from './address'
import type { ChartDefinition, ChartType } from '../charts/definition'
import { chartNumber } from '../math/coerce'
import type { CellValue } from './model'

/** What `guessChart` makes of a selection. */
export interface GuessedChart {
	definition: ChartDefinition
	/** The selection's first row names the columns. */
	headers: boolean
}

/** Whether a value counts as a number for charting: a finite number, or a rich value a chart plots (`chartNumber`). */
const isNumber = (value: CellValue): boolean => chartNumber(value) !== null
/** Whether a value is blank. */
const isBlank = (value: CellValue) => value === null || value === ''
/** Whether a value is text (not blank). */
const isText = (value: CellValue) => typeof value === 'string' && value.trim() !== ''

/** What a selection holds, as far as choosing a chart goes. */
interface DataShape {
	headers: boolean
	/** How many columns the selection has. */
	width: number
	/** Rows below the header. */
	bodyRows: number
	/** What the first column holds: the labels. */
	labels: 'text' | 'date' | 'number'
	/** The columns (within the selection) drawn as series. */
	series: number[]
	/** Every series value is zero or more, and some are more: a pie can show it. */
	parts: boolean
}

/** Reads what a selection holds (see the section note). */
function dataShape(values: readonly (readonly CellValue[])[], isDate: (column: number) => boolean): DataShape {
	const width = values.reduce((most, row) => Math.max(most, row.length), 0)
	const headers = values.length >= 2 && values[0].every((v) => !isNumber(v)) && values[0].some(isText) && values.slice(1).some((row) => row.some(isNumber))
	const body = values.slice(headers ? 1 : 0)
	const column = (col: number) => body.map((row) => row[col] ?? null)
	const numericFirst = (() => {
		const cells = column(0).filter((v) => !isBlank(v))
		return cells.length > 0 && cells.every(isNumber)
	})()
	const labels = numericFirst ? (isDate(0) ? 'date' : 'number') : 'text'
	const series = Array.from({ length: width }, (_, col) => col).filter((col) => col > 0 && column(col).some(isNumber))
	const numbers = series.flatMap((col) => column(col).map(chartNumber).filter((n): n is number => n !== null))
	return { headers, width, bodyRows: body.length, labels, series, parts: numbers.length > 0 && numbers.every((n) => n >= 0) && numbers.some((n) => n > 0) }
}

/**
 * Guesses a chart from the values of a range (see the section note).
 * @param values - the range's values, row by row, already cut down to the cells in use
 * @param range - where those values are, for the chart's data range (written without a sheet: the chart's own)
 * @param isDate - whether a column (0-based within the range) is formatted as dates or times
 */
export function guessChart(values: readonly (readonly CellValue[])[], range: CellRange, isDate: (column: number) => boolean = () => false): GuessedChart {
	const shape = dataShape(values, isDate)
	const { headers, width } = shape
	const headerText = (col: number) => (headers ? String(values[0]?.[col] ?? '').trim() : '')

	let type: ChartType = 'column'
	let picked = shape.series
	if (width <= 1) picked = [0]
	else if (shape.labels === 'date') type = 'line'
	else if (shape.labels === 'number') type = width === 2 ? 'scatter' : 'line'
	else if (shape.bodyRows > 30) type = 'line'
	if (!picked.length) picked = [0]

	const names = picked.map(headerText).filter(Boolean)
	const title = names.length === 0 ? 'Chart' : names.length === 1 ? names[0] : names.length <= 3 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`

	const definition: ChartDefinition = { title, type, data: { range: formatRange(range) } }
	if (!headers) definition.headers = false
	// A column on its own is both the labels and the only series.
	if (width <= 1) definition.series = [{ column: 0 }]
	if (picked.length === 1 && width > 1) definition.legend = 'none'
	return { definition, headers }
}

/** The most charts `recommendCharts` offers. */
export const maxRecommendations = 4

/** The most slices a pie is offered for: past that, the slices are too thin to tell apart. */
const maxPieSlices = 12

/**
 * The chart types that suit what a selection holds, best first:
 *
 * - text labels: column, bar, a pie (one series of parts, 2 to 12 rows), then line and area (3 rows or more)
 * - dates: line, column, area
 * - numbers for labels: scatter and line
 * - one column on its own: only the guess
 */
function fittingTypes(shape: DataShape): ChartType[] {
	if (shape.width <= 1 || !shape.series.length) return []
	if (shape.labels === 'date') return ['line', 'column', 'area']
	if (shape.labels === 'number') return ['scatter', 'line']
	const types: ChartType[] = ['column', 'bar']
	if (shape.series.length === 1 && shape.parts && shape.bodyRows >= 2 && shape.bodyRows <= maxPieSlices) types.push('pie')
	if (shape.bodyRows >= 3) types.push('line', 'area')
	return types
}

/**
 * Excel's "Recommended charts": up to `maxRecommendations` charts that suit a range, the one
 * `guessChart` makes first and the others the same chart drawn as another type. One chart (a column on
 * its own) means there is nothing to choose between.
 *
 * @param values - the range's values, row by row (as `guessChart`)
 * @param range - where those values are
 * @param isDate - whether a column is formatted as dates or times
 */
export function recommendCharts(values: readonly (readonly CellValue[])[], range: CellRange, isDate: (column: number) => boolean = () => false): GuessedChart[] {
	const guess = guessChart(values, range, isDate)
	const others = fittingTypes(dataShape(values, isDate)).filter((type) => type !== guess.definition.type)
	return [guess, ...others.slice(0, maxRecommendations - 1).map((type) => ({ headers: guess.headers, definition: asType(guess.definition, type) }))]
}

/** A definition drawn as another type; a pie shows its legend, since the slices are only named there. */
function asType(definition: ChartDefinition, type: ChartType): ChartDefinition {
	const next: ChartDefinition = { ...definition, type }
	if (type === 'pie' || type === 'doughnut') delete next.legend
	return next
}
