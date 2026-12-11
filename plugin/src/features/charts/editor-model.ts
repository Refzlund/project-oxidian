/*
	──────────────────────────────
	     The chart editor's rules
	──────────────────────────────
	Every change the chart editor makes, as a pure function from one definition to the next, so the
	panel (`ChartEditor.svelte`) only draws and the rules are tested on their own.

	→ KEY: nothing here mutates: each change returns a new definition, which the place holding the chart
	  shows at once (a live preview) and saves when it's done.
	→ KEY: a setting put back to its default is REMOVED from the definition rather than written out, so a
	  block's JSON holds only what someone chose.
	→ GOTCHA: removing a column of typed rows renumbers what points at later columns (`x`, each series'
	  `column`), or the chart would silently read the column next to the one it read before.
*/

import { alphaOf, parseColor, withAlpha } from '../../shared/colors'
import { columnName } from '../sheets/address'
import type { ChartDataSource, ChartDefinition, ChartTable, ChartType, SeriesDefinition } from './definition'
import { cellNumber } from './series'

/** The three kinds of data a chart can read. */
export type DataKind = 'range' | 'table' | 'rows'

/** Which kind of data a source is. */
export function dataKind(data: ChartDataSource): DataKind {
	if ('rows' in data && Array.isArray(data.rows)) return 'rows'
	if ('table' in data && typeof data.table === 'string') return 'table'
	return 'range'
}

/** The chart types, as the editor offers them. */
export const typeChoices: readonly { value: ChartType; label: string }[] = [
	{ value: 'column', label: 'Column' },
	{ value: 'bar', label: 'Bar' },
	{ value: 'line', label: 'Line' },
	{ value: 'area', label: 'Area' },
	{ value: 'pie', label: 'Pie' },
	{ value: 'doughnut', label: 'Doughnut' },
	{ value: 'scatter', label: 'Scatter' },
	{ value: 'combo', label: 'Columns and line' }
]

/** The colours a series can take, in the order a chart hands them out (`series.ts`' palette). */
export const seriesColors = ['accent', 'blue', 'orange', 'green', 'red', 'cyan', 'pink', 'yellow', 'purple'] as const

/** Whether a type can stack its series. */
export const canStack = (type: ChartType) => type === 'column' || type === 'bar' || type === 'area' || type === 'combo'
/** Whether a type has axes (pies have none). */
export const hasAxes = (type: ChartType) => type !== 'pie' && type !== 'doughnut'

/**
 * Sets one field, removing it when the value is `undefined`, empty text or its default.
 * @param fallback - the field's default; a value equal to it is removed too
 */
export function withField<K extends keyof ChartDefinition>(definition: ChartDefinition, key: K, value: ChartDefinition[K] | undefined, fallback?: ChartDefinition[K]): ChartDefinition {
	const next: ChartDefinition = { ...definition }
	const empty = value === undefined || value === '' || (fallback !== undefined && value === fallback)
	if (empty) delete next[key]
	else next[key] = value as ChartDefinition[K]
	return next
}

/**
 * Sets an axis title, dropping `axes` when both are empty.
 * @param axis - `x` (along the bottom) or `y` (up the side)
 */
export function withAxisTitle(definition: ChartDefinition, axis: 'x' | 'y', title: string): ChartDefinition {
	const axes = { ...(definition.axes ?? {}) }
	if (title === '') delete axes[axis]
	else axes[axis] = title
	return withField(definition, 'axes', Object.keys(axes).length ? axes : undefined)
}

/**
 * Switches where the data comes from. Typed rows are remembered while another kind is tried, in
 * `previousRows`, so switching back doesn't lose them (and the block never saves them twice).
 * @param tables - the note's table ids; a switch to `table` picks the first
 */
export function switchDataKind(definition: ChartDefinition, kind: DataKind, tables: readonly string[] = [], previousRows?: ChartDataSource): ChartDefinition {
	if (dataKind(definition.data) === kind) return definition
	let data: ChartDataSource
	if (kind === 'rows') data = previousRows && dataKind(previousRows) === 'rows' ? previousRows : { rows: [['Label', 'Value'], ['A', 1]] }
	else if (kind === 'table') data = { table: tables[0] ?? '' }
	else data = { range: '' }
	return { ...definition, data }
}

/**
 * Names for the column pickers: `A: Month`, or `Column A` without a header.
 * @param table - the resolved data, or `null` before it could be read
 * @param headers - whether its first row names the columns
 */
export function columnNames(table: ChartTable | null, headers: boolean): string[] {
	const rows = table?.rows ?? []
	const width = rows.reduce((most, row) => Math.max(most, row.length), 0)
	return Array.from({ length: width }, (_, column) => {
		const header = headers ? String(rows[0]?.[column] ?? '').trim() : ''
		return header ? `${columnName(column)}: ${header}` : `Column ${columnName(column)}`
	})
}

/** The columns holding at least one number below the header row: the ones a chart draws by default. */
export function numericColumns(table: ChartTable | null, headers: boolean): number[] {
	const body = (table?.rows ?? []).slice(headers ? 1 : 0)
	const width = body.reduce((most, row) => Math.max(most, row.length), 0)
	const columns: number[] = []
	for (let column = 0; column < width; column++) if (body.some((row) => cellNumber(row[column]) !== null)) columns.push(column)
	return columns
}

/**
 * The series a chart with no written list draws: every number column but the labels (as `series.ts`
 * reads it), written out so the editor can change them one by one.
 * @param numeric - the columns holding numbers; absent: every column but the labels
 * @param width - how many columns the data has
 */
export function automaticSeries(definition: ChartDefinition, width: number, numeric?: readonly number[]): SeriesDefinition[] {
	const x = definition.x ?? 0
	const columns = numeric ?? Array.from({ length: width }, (_, i) => i)
	return columns.filter((c) => c !== x).map((column) => ({ column }))
}

/** Writes out the automatic series (see `automaticSeries`), so they can be changed. */
export function chooseSeries(definition: ChartDefinition, width: number, numeric?: readonly number[]): ChartDefinition {
	if (definition.series?.length) return definition
	return withField(definition, 'series', automaticSeries(definition, width, numeric))
}

/** Adds a series reading the first column not yet drawn (nor the labels), or the last column when all are. */
export function addSeries(definition: ChartDefinition, width: number, numeric?: readonly number[]): ChartDefinition {
	const series = definition.series?.length ? definition.series : automaticSeries(definition, width, numeric)
	const used = new Set([definition.x ?? 0, ...series.map((s) => s.column)])
	let column = 0
	while (used.has(column) && column < width - 1) column++
	return { ...definition, series: [...series, { column }] }
}

/**
 * Changes one series; a field set to `undefined` or empty text is removed.
 * @param index - its place in `definition.series`
 */
export function updateSeries(definition: ChartDefinition, index: number, patch: Partial<SeriesDefinition>): ChartDefinition {
	const series = [...(definition.series ?? [])]
	if (!series[index]) return definition
	const next: SeriesDefinition = { ...series[index] }
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined || value === '') delete next[key]
		else next[key] = value
	}
	series[index] = next
	return { ...definition, series }
}

/**
 * Picks a series' colour from the swatches, keeping the opacity it had (`red/40` then blue → `blue/40`);
 * undefined goes back to automatic (and its opacity with it).
 */
export function withSeriesColor(definition: ChartDefinition, index: number, color: string | undefined): ChartDefinition {
	const now = definition.series?.[index]?.color
	return updateSeries(definition, index, { color: color === undefined ? undefined : withAlpha(color, now ? alphaOf(now) : 100) })
}

/** A series' colour at another opacity in percent (100: the bare colour). Nothing changes for an automatic colour. */
export function withSeriesOpacity(definition: ChartDefinition, index: number, alpha: number): ChartDefinition {
	const now = definition.series?.[index]?.color
	return now ? updateSeries(definition, index, { color: withAlpha(parseColor(now).base, alpha) }) : definition
}

/** Removes one series; the last one gone, the chart goes back to drawing every number column. */
export function removeSeries(definition: ChartDefinition, index: number): ChartDefinition {
	const series = (definition.series ?? []).filter((_, i) => i !== index)
	return withField(definition, 'series', series.length ? series : undefined)
}

/** The typed rows of a definition, or `null` when its data is read from elsewhere. */
export const typedRows = (definition: ChartDefinition): (string | number | null)[][] | null =>
	'rows' in definition.data && Array.isArray(definition.data.rows) ? definition.data.rows : null

/** Puts new typed rows in place. */
const withRows = (definition: ChartDefinition, rows: (string | number | null)[][]): ChartDefinition => ({ ...definition, data: { rows } })

/**
 * What a typed cell holds: a number when the text is exactly one as JavaScript writes it (so `1.` and
 * `01` stay text while they're typed, and the field never jumps), empty as `null`, else the text.
 */
export function typedCell(text: string): string | number | null {
	if (text === '') return null
	const number = Number(text)
	return Number.isFinite(number) && String(number) === text ? number : text
}

/** A typed cell as its field shows it. */
export const typedCellText = (cell: string | number | null | undefined) => (cell === null || cell === undefined ? '' : String(cell))

/** Sets one typed cell, growing the rows to reach it. */
export function setTypedCell(definition: ChartDefinition, row: number, column: number, text: string): ChartDefinition {
	const rows = (typedRows(definition) ?? []).map((r) => [...r])
	while (rows.length <= row) rows.push([])
	while (rows[row].length <= column) rows[row].push(null)
	rows[row][column] = typedCell(text)
	return withRows(definition, rows)
}

/** Adds an empty row at the end, as wide as the widest. */
export function addTypedRow(definition: ChartDefinition): ChartDefinition {
	const rows = typedRows(definition) ?? []
	const width = Math.max(1, ...rows.map((r) => r.length))
	return withRows(definition, [...rows.map((r) => [...r]), Array.from({ length: width }, () => null)])
}

/** Adds an empty column at the right (named `Series N` in a header row). */
export function addTypedColumn(definition: ChartDefinition): ChartDefinition {
	const rows = typedRows(definition) ?? []
	const width = Math.max(0, ...rows.map((r) => r.length))
	const headers = definition.headers ?? true
	return withRows(
		definition,
		rows.map((r, i) => {
			const padded = [...r, ...Array.from({ length: width - r.length }, () => null)]
			return [...padded, headers && i === 0 ? `Series ${width}` : null]
		})
	)
}

/** Removes one typed row. */
export function removeTypedRow(definition: ChartDefinition, row: number): ChartDefinition {
	return withRows(definition, (typedRows(definition) ?? []).filter((_, i) => i !== row))
}

/** Removes one typed column, and renumbers the labels column and the series after it (see the section note). */
export function removeTypedColumn(definition: ChartDefinition, column: number): ChartDefinition {
	const rows = (typedRows(definition) ?? []).map((r) => r.filter((_, i) => i !== column))
	let next = withRows(definition, rows)
	const x = definition.x ?? 0
	if (x > column) next = withField(next, 'x', x - 1, 0)
	else if (x === column) next = withField(next, 'x', undefined)
	if (definition.series) {
		const series = definition.series.filter((s) => s.column !== column).map((s) => (s.column > column ? { ...s, column: s.column - 1 } : s))
		next = withField(next, 'series', series.length ? series : undefined)
	}
	return next
}
