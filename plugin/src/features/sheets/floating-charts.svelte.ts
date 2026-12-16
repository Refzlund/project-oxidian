/*
	──────────────────────────────
	   Charts floating over a sheet
	──────────────────────────────
	The state and actions behind a sheet's charts (`ChartLayer.svelte` draws them): which chart is picked,
	the one being set up in the editor panel (its draft shows at once, and is kept on Done), a chart being
	moved or resized, and a value being dragged on one. Every change to the spreadsheet goes through
	`session.apply`, so it is one undo step and saved like any edit.

	→ KEY: a chart's data is read from the live workbook (`chartData`): the range's values with each
	  column's number format, rows the filter hides left out (as Sheets' charts leave hidden rows out),
	  and a value being dragged shown in place of its cell's.
	→ KEY: a function plot is one of these charts (`isSheetPlot`): it is placed, moved, edited and deleted
	  the same way; only what it draws (`plot`, `sheet-plots.ts`) and its editor differ. Its sliders' values
	  (`plotOverrides`) belong to the grid shown and are never saved.
	→ KEY: a chart sits at its anchor cell plus an offset, so it moves with inserted rows and columns
	  (`structure.ts` moves the anchor) and scrolls with the cells; frozen panes stay over it.
*/

import { formatCell, quoteSheetName, type CellPosition, type CellRange } from './address'
import type { ChartDefinition, ChartTable } from '../charts/definition'
import type { PointInfo } from '../charts/interaction'
import { chooseChart } from './chart-choice'
import { recommendCharts } from './chart-guess'
import { effectiveFormat } from './display'
import { setInput } from './edit'
import { dataRegion } from './filter'
import { headerHeight, rowHeaderWidth } from './layout'
import { isSheetPlot, plotDefinition, type SheetChartData, type SheetPlotDefinition } from './model'
import { insertedPlot, needsOwnWorkbook, sheetPlotParts, standInCopy, type StandInCopy } from './sheet-plots'
import type { PlotParts } from '../plots/plot-model'
import { showsDateOrTime } from './number-format'
import type { SheetSession } from './session.svelte'
import {
	addChart,
	anchorAt,
	anchorCell,
	chartArea,
	chartNameProblem,
	chartTable,
	draggedInput,
	freeChartName,
	isPlainNumber,
	newChartId,
	newChartSize,
	removeChart,
	selectedTableCells,
	tableCell,
	updateChart,
	type ChartArea
} from './sheet-charts'
import { sortedSheets } from './tabs'
import type { GridView, Rect } from './grid-view.svelte'

/** A sheet chart's data, ready to draw: the table, the cells it reads, and which range row each table row is. */
export interface ChartDataReady {
	table: ChartTable
	area: ChartArea
	/** For each row of the table, its row within the area (rows the filter hides are left out). */
	rows: number[]
}

/** What a chart shows: its data, or why there's none. */
export type ChartDataResult = ChartDataReady | { error: string }

/** A value being dragged on a chart, shown in place of its cell's until it's let go. */
export interface ValuePreview {
	chart: string
	/** The table row and column (as the chart component counts them). */
	row: number
	column: number
	value: number
}

/**
 * A sheet chart's data from the live workbook (see the section note).
 * @param preview - a value being dragged on this chart, shown in place of its cell's
 */
export function chartData(session: SheetSession, chart: SheetChartData, preview: ValuePreview | null = null): ChartDataResult {
	void session.version
	const area = chartArea(session.spreadsheet, chart)
	if ('error' in area) return area
	const values = session.workbook.range(area.sheetId, area.range)
	const hidden = session.filterHidden(area.sheetId)
	const rows: number[] = []
	values.forEach((_, i) => {
		if (!hidden.has(area.range.start.row + i)) rows.push(i)
	})
	const kept = rows.length === values.length ? values : rows.map((i) => values[i])
	const table = chartTable(kept, (row, column) => {
		const at = tableCell(area, rows[row], column)
		return effectiveFormat(session.cellAt(at.row, at.col, area.sheetId), (r, c) => session.cellAt(r, c, area.sheetId))
	})
	if (preview?.chart === chart.chart && table.rows[preview.row]) {
		table.rows = table.rows.map((row, r) => (r === preview.row ? row.map((cell, c) => (c === preview.column ? preview.value : cell)) : row))
	}
	return { table, area, rows }
}

/** A drag of a chart's frame (move) or of one of its corners (resize). */
type Placing = { chart: string; mode: 'move' | 'nw' | 'ne' | 'sw' | 'se'; startX: number; startY: number; box: Rect; anchor: SheetChartData['anchor'] }

/** The smallest a chart can be made, in px. */
const minSize = { width: 160, height: 100 }

/** A grid's charts: what is picked, edited, moved or dragged, and the actions on them. */
export class FloatingCharts {
	/** The chart picked by a click: its frame shows handles, and Delete removes it. */
	selected: string | null = $state(null)
	/** The chart being set up in the editor panel: its definition and name as changed so far. */
	editing: { chart: string; draft: SheetChartData['definition']; name: string } | null = $state.raw(null)
	/** Sliders moved on plots, by plot id, then by variable name. */
	plotOverrides: Record<string, Record<string, number>> = $state.raw({})
	/**
	 * Each plot's own stand-in copy (for `$x in A2`), made again when the spreadsheet or the plot's lines
	 * change. (A copy undoes every stand-in a call doesn't name, so one kept across figures stays clean.)
	 */
	#copies = new Map<string, { version: number; plot: string; copy: StandInCopy }>()
	/** A chart being moved or resized. */
	placing: Placing | null = $state.raw(null)
	/** A value being dragged on a chart. */
	preview: ValuePreview | null = $state.raw(null)

	constructor(readonly view: GridView) {}

	get session(): SheetSession {
		return this.view.session
	}

	/** The charts on the tab shown, as drawn now: one being edited with its draft, one being moved where it would land. */
	shown(): SheetChartData[] {
		const { sheetId } = this.view.layout
		const editing = this.editing
		const placing = this.placing
		return this.session.spreadsheet.charts
			.filter((chart) => chart.sheet === sheetId)
			.map((chart) => {
				let shown = chart
				if (editing?.chart === chart.chart) shown = { ...shown, definition: editing.draft }
				if (placing?.chart === chart.chart) shown = { ...shown, anchor: placing.anchor }
				return shown
			})
	}

	/** Where a chart is drawn, in the panes' coordinates: its anchor cell's corner plus its offset. */
	box(chart: SheetChartData): Rect {
		const { rows, cols } = this.view.layout
		const at = anchorCell(chart)
		return {
			x: rowHeaderWidth + cols.start(at.col) + chart.anchor.dx,
			y: headerHeight + rows.start(at.row) + chart.anchor.dy,
			width: Math.max(minSize.width, chart.anchor.width),
			height: Math.max(minSize.height, chart.anchor.height)
		}
	}

	/** A chart's data, with any value being dragged on it. */
	data(chart: SheetChartData): ChartDataResult {
		return chartData(this.session, chart, this.preview)
	}

	/** A plot, worked out with the spreadsheet's cells and its sliders (see `sheet-plots.ts`). */
	plot(chart: SheetChartData & { definition: SheetPlotDefinition }): PlotParts {
		const session = this.session
		const version = session.version
		const plot = chart.definition.plot
		const copy = () => {
			let held = this.#copies.get(chart.chart)
			if (!held || held.version !== version || held.plot !== plot) {
				held = { version, plot, copy: standInCopy(session, chart) }
				this.#copies.set(chart.chart, held)
			}
			return held.copy
		}
		if (!needsOwnWorkbook(chart.definition.plot)) this.#copies.delete(chart.chart)
		return sheetPlotParts(session, chart, this.plotOverrides[chart.chart], copy)
	}

	/** A plot's slider moved (or, with null, went back to where it started). */
	slide(chartId: string, name: string, value: number | null) {
		const { [name]: _, ...rest } = this.plotOverrides[chartId] ?? {}
		this.plotOverrides = { ...this.plotOverrides, [chartId]: value === null ? rest : { ...rest, [name]: value } }
	}

	/*
		──────────────────────────────
		      Making and changing
		──────────────────────────────
	*/

	/**
	 * "Insert plot": a function plot next to the selection, opened in the editor. On a formula cell it plots
	 * that formula over the first cell it reads ("Plot this formula", `insertedPlot`), or says why it can't;
	 * anywhere else, a sine.
	 */
	insertPlot() {
		const session = this.session
		const { sheetId } = session
		session.commitEdit(null)
		const at = session.targetRanges().at(-1)!.start
		const plot = insertedPlot(formatCell(at), session.cellAt(at.row, at.col)?.input)
		if ('problem' in plot) session.host.notify(plot.problem)
		else this.#place({ start: at, end: at }, sheetId, plotDefinition(plot.lines), 'Plot')
	}

	/**
	 * "Insert chart": a chart of the selection (with one cell selected, of the block of data around it),
	 * guessed as Sheets guesses it, placed right of the data and opened in the editor. When several chart
	 * types suit the data, a short list asks which first (Excel's "Recommended charts").
	 */
	insert() {
		const session = this.session
		const { sheetId } = session
		session.commitEdit(null)
		const info = session.gridInfo()
		const picked = session.targetRanges().at(-1)!
		const single = picked.start.row === picked.end.row && picked.start.col === picked.end.col
		const range: CellRange = single ? dataRegion(picked.start, info.isEmpty, info) : picked
		const values = session.workbook.range(sheetId, range)
		const isDate = (column: number) => {
			const row = values.findIndex((r) => typeof r[column] === 'number')
			if (row === -1) return false
			return showsDateOrTime(effectiveFormat(session.cellAt(range.start.row + row, range.start.col + column), (r, c) => session.cellAt(r, c)))
		}
		// Several types that suit the data: the person picks one (`chart-choice.ts`); one: as it was guessed.
		void chooseChart(session, range, values, recommendCharts(values, range, isDate)).then(
			(guess) => guess && this.#place(range, sheetId, guess.definition),
			(error: unknown) => {
				console.error('[Oxidian] Spreadsheet: inserting a chart failed', error)
				session.host.notify('The chart couldn’t be inserted.')
			}
		)
	}

	/** A new chart of `range` placed right of it, opened in the editor (the end of "Insert chart"). */
	#place(range: CellRange, sheetId: string, definition: SheetChartData['definition'], name = definition.title) {
		const session = this.session
		const id = newChartId(session.spreadsheet)
		const chart: SheetChartData = {
			chart: id,
			name: freeChartName(session.spreadsheet, name),
			sheet: sheetId,
			anchor: { cell: formatCell({ row: range.start.row, col: range.end.col + 2 }), dx: 0, dy: 0, ...newChartSize },
			definition
		}
		session.apply((s) => addChart(s, chart))
		this.selected = id
		this.edit(id)
		this.view.reveal({ row: range.start.row, col: range.end.col + 2 })
	}

	/** Opens a chart in the editor panel; never while the note is read only (Done couldn't keep the changes). */
	edit(chartId: string) {
		if (this.session.readOnly) return
		const chart = this.session.spreadsheet.charts.find((c) => c.chart === chartId)
		if (!chart) return
		this.selected = chartId
		this.editing = { chart: chartId, draft: chart.definition, name: chart.name ?? chart.definition.title ?? '' }
	}

	/** The editor changed the chart (or a plot's lines): shown at once, kept on Done. */
	change(draft: SheetChartData['definition']) {
		if (this.editing) this.editing = { ...this.editing, draft }
	}

	/** The editor's name field changed. */
	rename(name: string) {
		if (this.editing) this.editing = { ...this.editing, name }
	}

	/** Why the name being typed can't be used (null when it can). */
	nameProblem(): string | null {
		const editing = this.editing
		return editing ? chartNameProblem(this.session.spreadsheet, editing.chart, editing.name) : null
	}

	/**
	 * Closes the editor panel: `keep` saves the draft and the name (one undo step); a name that can't be used
	 * is refused with a message and the panel stays open.
	 * @returns whether the panel closed
	 */
	finish(keep: boolean): boolean {
		const editing = this.editing
		if (!editing) return true
		if (keep) {
			const problem = this.nameProblem()
			if (problem) {
				this.session.host.notify(problem)
				return false
			}
			const name = editing.name.trim()
			this.session.apply((s) => updateChart(s, editing.chart, (c) => (c.definition === editing.draft && c.name === name ? c : { ...c, name, definition: editing.draft })))
		}
		this.editing = null
		return true
	}

	/** Deletes a chart. */
	remove(chartId: string) {
		this.#copies.delete(chartId)
		if (this.editing?.chart === chartId) this.editing = null
		if (this.selected === chartId) this.selected = null
		this.session.apply((s) => removeChart(s, chartId))
	}

	/** `![[Budget#Spending]]` for a chart, or null where there's no note to link to (a block in a note). */
	embedLink(chartId: string): string | null {
		const chart = this.session.spreadsheet.charts.find((c) => c.chart === chartId)
		const name = chart?.name?.trim() || chart?.definition.title?.trim()
		if (!chart || !name || !this.session.host.embedLink) return null
		return this.session.host.embedLink(name) || null
	}

	/*
		──────────────────────────────
		      Moving and resizing
		──────────────────────────────
	*/

	/** A press on a chart's frame (`move`) or corner: the drag starts. */
	beginPlacing(chart: SheetChartData, mode: Placing['mode'], clientX: number, clientY: number) {
		this.placing = { chart: chart.chart, mode, startX: clientX, startY: clientY, box: this.box(chart), anchor: chart.anchor }
	}

	/** The pointer moved while placing: the chart follows (a corner resizes, keeping the opposite corner). */
	place(clientX: number, clientY: number) {
		const placing = this.placing
		if (!placing) return
		const dx = clientX - placing.startX
		const dy = clientY - placing.startY
		const { box, mode } = placing
		let { x, y, width, height } = box
		if (mode === 'move') {
			x += dx
			y += dy
		} else {
			if (mode.includes('e')) width = Math.max(minSize.width, box.width + dx)
			if (mode.includes('s')) height = Math.max(minSize.height, box.height + dy)
			if (mode.includes('w')) {
				width = Math.max(minSize.width, box.width - dx)
				x = box.x + box.width - width
			}
			if (mode.includes('n')) {
				height = Math.max(minSize.height, box.height - dy)
				y = box.y + box.height - height
			}
		}
		const { rows, cols } = this.view.layout
		const anchor = anchorAt(x - rowHeaderWidth, y - headerHeight, { width, height }, {
			colAt: (px) => cols.indexAt(px),
			colStart: (col) => cols.start(col),
			rowAt: (px) => rows.indexAt(px),
			rowStart: (row) => rows.start(row)
		})
		this.placing = { ...placing, anchor }
	}

	/** The drag ended: the chart keeps its new place and size (one undo step), unless `cancel`. */
	endPlacing(cancel = false) {
		const placing = this.placing
		this.placing = null
		if (!placing || cancel) return
		const { anchor } = placing
		this.session.apply((s) =>
			updateChart(s, placing.chart, (c) => (sameAnchor(c.anchor, anchor) ? c : { ...c, anchor }))
		)
	}

	/*
		──────────────────────────────
		       To the cells and back
		──────────────────────────────
	*/

	/** A point was clicked: the cell behind it is selected (on its own tab), as Sheets' "to the data" does. */
	pointClicked(chart: SheetChartData, info: PointInfo) {
		const at = this.#cellOf(chart, info)
		if (!at) return
		const session = this.session
		session.commitEdit(null)
		session.showSheet(at.sheetId)
		session.select(at)
		this.selected = null
		this.view.reveal(at)
		// Typing now goes into the cell, as after a click on it.
		;(this.view.scroller?.closest('.oxidian-sheet-grid') as HTMLElement | null)?.focus({ preventScroll: true })
	}

	/** The table cells of a chart the selection covers, for the chart to emphasise. */
	highlight(chart: SheetChartData, data: ChartDataResult): { row: number; column: number }[] {
		if ('error' in data) return []
		const session = this.session
		const cells = selectedTableCells(data.area, session.sheetId, session.selection.ranges)
		// The whole data selected (as when the chart was just made from it) picks out nothing.
		const size = (data.area.range.end.row - data.area.range.start.row + 1) * (data.area.range.end.col - data.area.range.start.col + 1)
		if (!cells.length || cells.length >= size) return []
		const tableRow = new Map(data.rows.map((rangeRow, tableIndex) => [rangeRow, tableIndex]))
		return cells.flatMap((cell) => {
			const row = tableRow.get(cell.row)
			return row === undefined ? [] : [{ row, column: cell.column }]
		})
	}

	/** Whether the value behind a point may be dragged: its cell holds a plain number, not a formula. */
	canDrag(chart: SheetChartData, info: PointInfo): boolean {
		if (this.view.readonly) return false
		const at = this.#cellOf(chart, info)
		if (!at) return false
		const session = this.session
		return isPlainNumber(session.cellAt(at.row, at.col, at.sheetId)?.input, session.value(at.row, at.col, at.sheetId))
	}

	/** A value being dragged on a chart: shown while it moves, written into its cell when let go (one undo step). */
	dragValue(chart: SheetChartData, info: PointInfo, value: number, done: boolean) {
		if (!done) {
			this.preview = { chart: chart.chart, row: info.row, column: info.column, value }
			return
		}
		this.preview = null
		if (!Number.isFinite(value)) return
		const at = this.#cellOf(chart, info)
		if (!at) return
		const session = this.session
		const input = session.cellAt(at.row, at.col, at.sheetId)?.input
		if (!input || !isPlainNumber(input, session.value(at.row, at.col, at.sheetId))) return
		const next = draggedInput(input, value)
		if (next === input) return
		session.apply((s) => setInput(s, at.sheetId, at, next))
	}

	/** The sheet cell behind a point of a chart (its tab too), or null when its data can't be read. */
	#cellOf(chart: SheetChartData, info: PointInfo): (CellPosition & { sheetId: string }) | null {
		const data = chartData(this.session, chart)
		if ('error' in data) return null
		const rangeRow = data.rows[info.row]
		if (rangeRow === undefined) return null
		return { ...tableCell(data.area, rangeRow, info.column), sheetId: data.area.sheetId }
	}
}

/** Whether two anchors put a chart in the same place at the same size. */
function sameAnchor(a: SheetChartData['anchor'], b: SheetChartData['anchor']): boolean {
	return a.cell === b.cell && a.dx === b.dx && a.dy === b.dy && a.width === b.width && a.height === b.height
}

/** `'Sheet 2'!B3` for a cell on a sheet that isn't the first, `B3` on the first: as embeds and links name it. */
export function cellLinkTarget(session: SheetSession, sheetId: string, at: CellPosition): string {
	const first = sortedSheets(session.spreadsheet)[0]
	const sheet = session.spreadsheet.sheets.find((s) => s.sheet === sheetId)
	return !sheet || sheet.sheet === first.sheet ? formatCell(at) : `${quoteSheetName(sheet.name)}!${formatCell(at)}`
}
