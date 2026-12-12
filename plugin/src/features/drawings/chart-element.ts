import { chartNamed } from '../sheets/embed-target'
/*
	──────────────────────────────
	      Charts on the canvas
	──────────────────────────────
	The pure parts of a `chart` element: a new one's size, the size its chart is laid out at, its data
	(resolved like a chart block's in a note), what the shared chart editor needs to offer, and placing
	a spreadsheet's chart pasted as `![[Budget#Spending]]`. `DrawingChart.svelte` draws it.

	→ KEY: on the canvas a chart answers hover (tooltips) but its presses are the canvas's (a click
	  selects it, a drag moves it) until it is double-clicked, which also opens its editor; only then do
	  its legend and zoom answer, until the pointer goes down outside it, the selection changes or Escape
	  is pressed.
	→ NOTE: the data is read at the drawing's place in its note — values as at the end of the drawing
	  block (as shapes' bound settings see them), tables of the same note, sheets through
	  `VariablesService.cellReader` — and read again whenever the drawing's values are.
*/

import { isChartDefinition, type ChartDefinition, type ChartTable } from '../charts/definition'
import { columnNames, numericColumns } from '../charts/editor-model'
import { findTables, tableIds } from '../charts/markdown-table'
import { resolveData, type DataResult } from '../charts/resolve-data'
import type { NoteDataContext } from '../charts/note-data'
import { withVolatile } from '../variables/volatile'
import { parseSheetRangeReference } from '../sheets/address'
import type { Spreadsheet } from '../sheets/model'
import { newId, type ChartElement } from './model'
import type { Rect } from './geometry'

/** A chart placed with a click (no drag), in drawing units. */
export const defaultChartSize = { w: 360, h: 240 } as const

/**
 * The smallest box a chart is laid out in. A smaller element draws the chart laid out at this size and
 * scaled down, so its title, axes and legend shrink together instead of crowding each other out.
 */
export const chartLayoutMinimum = { w: 160, h: 110 } as const

/** How a chart fills its element's box. */
export interface ChartFit {
	/** The size the chart is laid out at, in its own pixels. */
	width: number
	height: number
	/** What those pixels are scaled by to fill the element (1 at or above `chartLayoutMinimum`). */
	scale: number
}

/**
 * How a chart fills a box of `w` × `h` drawing units, at any size: laid out at the box's size, or (for a
 * box smaller than `chartLayoutMinimum` either way) laid out larger and scaled down uniformly, so the
 * scaled layout still fills the box exactly. Never zero or negative, so the chart always draws.
 * @param w - the element's width; values under 1 (a box still being dragged out) count as 1
 * @param h - its height, likewise
 */
export function chartFit(w: number, h: number): ChartFit {
	const width = Number.isFinite(w) ? Math.max(1, w) : 1
	const height = Number.isFinite(h) ? Math.max(1, h) : 1
	const scale = Math.min(1, width / chartLayoutMinimum.w, height / chartLayoutMinimum.h)
	return { width: width / scale, height: height / scale, scale }
}

/**
 * A new chart element over `box` (the default size when it's smaller than a click's worth).
 * @param chart - its definition (`defaultChart()` for the Chart tool)
 * @param random - for tests: the id's randomness
 */
export function newChartElement(box: Rect, chart: ChartDefinition, random?: () => number): ChartElement {
	const clicked = box.w < 4 && box.h < 4
	return {
		id: newId(random),
		type: 'chart',
		x: box.x,
		y: box.y,
		w: clicked ? defaultChartSize.w : box.w,
		h: clicked ? defaultChartSize.h : box.h,
		chart
	}
}

/**
 * A chart element's data, resolved from its definition's `data` as a chart block in a note would be.
 * Takes the definition rather than the element, so a caller can work it out again only when the
 * definition changes (moving the element replaces the element, never its `chart`).
 * @param chart - the element's `chart` as saved (not yet known to be a definition this version reads)
 * @param context - the drawing's place in its note (`DrawingSession.chartContext`); null where there is
 *   none (typed rows still resolve, without values; tables and ranges explain why they can't be read)
 * @returns the table, or why there is none (also for a definition this version can't read)
 */
export function chartData(chart: unknown, context: NoteDataContext | null): DataResult {
	if (!isChartDefinition(chart)) return { error: "This chart can't be read: it may come from a newer version of Oxidian." }
	// (RAND and NOW as the note's own, so each answer's redraw asks for the same jobs: `volatile.ts`.)
	return withVolatile(context?.volatileAt?.(`chart ${JSON.stringify(chart.data)}`), () => resolveData(chart.data, context ?? { position: 0 }))
}

/** What the shared chart editor offers for one chart on a drawing. */
export interface ChartEditorChoices {
	/** A name per column of the resolved data, for the label and series pickers. */
	columns: string[]
	/** The columns holding numbers. */
	numeric: number[]
	/** The block ids of the note's tables, for the table picker. */
	tables: string[]
}

/**
 * The editor's pickers for a chart, from its resolved data and the note it is in.
 * @param data - `chartData(...)` for the chart
 * @param noteText - the note holding the drawing (its tables can be charted); absent: none offered
 */
export function chartEditorChoices(definition: ChartDefinition, data: DataResult, noteText: string | undefined): ChartEditorChoices {
	const table: ChartTable | null = 'table' in data ? data.table : null
	const headers = definition.headers ?? true
	return {
		columns: columnNames(table, headers),
		numeric: numericColumns(table, headers),
		tables: noteText === undefined ? [] : tableIds(findTables(noteText))
	}
}

/** A spreadsheet's chart named in an embed: `![[Budget#Spending]]`. */
export interface ChartEmbed {
	/** The note as linked (`Budget`, `Folder/Budget`), resolved like a link from the drawing's note. */
	note: string
	/** The chart's id or title. */
	name: string
}

/**
 * Reads pasted text that is just one embed of a note's part (`![[Budget#Spending]]`, an alias after `|`
 * allowed): what might be a spreadsheet's chart. Null for anything else, which pastes as text.
 */
export function parseChartEmbed(text: string): ChartEmbed | null {
	const m = /^!\[\[([^\]|#^]+)#([^\]|#^]+)(?:\|[^\]]*)?\]\]$/.exec(text.trim())
	if (!m) return null
	const note = m[1].trim()
	const name = m[2].trim()
	return note && name ? { note, name } : null
}

/** A sheet's name as a range reference writes it: plain when it can be, else in quotes (`'Sheet 2'`). */
function sheetPrefix(name: string): string {
	return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) ? name : `'${name.replace(/'/g, "''")}'`
}

/** A spreadsheet's chart, made ready for a drawing: its definition and the size it had on its sheet. */
export interface PlacedSheetChart {
	definition: ChartDefinition
	w: number
	h: number
}

/**
 * The spreadsheet chart `name` (its name as embeds read it, else its id) as a drawing's
 * chart: the same definition, with its data turned into a range of that note (`A1:C12` on its sheet →
 * `{{Budget:'Sheet 2'!A1:C12}}`), so it follows the sheet from the drawing. Null when there's no such chart.
 * @param note - the note as the embed linked it, written into the range unchanged
 */
export function sheetChartDefinition(spreadsheet: Spreadsheet, name: string, note: string): PlacedSheetChart | null {
	// By name as embeds find it (`chartNamed`), so `![[Budget#Spending]]` means the same chart pasted here as
	// embedded in a note; then by id, for links copied before charts had names.
	const wanted = name.trim().toLowerCase()
	const found = chartNamed(spreadsheet, name) ?? spreadsheet.charts.find((c) => c.chart.trim().toLowerCase() === wanted)
	if (!found || !isChartDefinition(found.definition)) return null

	const definition: ChartDefinition = { ...found.definition }
	const data = found.definition.data as Record<string, unknown>
	if (typeof data.range === 'string') {
		const range = data.range.trim().replace(/^\{\{\s*/, '').replace(/\s*\}\}$/, '')
		const parsed = parseSheetRangeReference(range)
		const sheetName = spreadsheet.sheets.find((s) => s.sheet === found.sheet)?.name
		// (A range without a sheet means the chart's own sheet; another note reading it would take the first.)
		const qualified = parsed && parsed.sheet === undefined && sheetName ? `${sheetPrefix(sheetName)}!${range}` : range
		definition.data = { range: `{{${note}:${qualified}}}` }
	}
	const w = Number(found.anchor?.width)
	const h = Number(found.anchor?.height)
	return { definition, w: w > 0 ? w : defaultChartSize.w, h: h > 0 ? h : defaultChartSize.h }
}
