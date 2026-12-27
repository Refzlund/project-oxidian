/*
	──────────────────────────────
	        The grid's picture
	──────────────────────────────
	What the grid component draws, worked out here so the Svelte files only draw: where rows and
	columns are, which of them are in view, each visible cell's text and look, the selection and the
	other outlines, and the headers.

	The grid is four panes over one scroll area, as Sheets' frozen rows and columns need:
	- main: the cells that scroll both ways
	- top: the column letters and the frozen rows (they stay at the top, scrolling sideways)
	- left: the row numbers and the frozen columns (they stay at the left, scrolling up and down)
	- corner: where the two meet (the select-all corner and the cells frozen both ways)
	All four use the same coordinates (the scroll area's), so a cell is at the same x and y in any of
	them; each pane clips what falls outside it.

	→ KEY: only cells in view are drawn, and an empty cell is not drawn at all (the gridlines are
	  drawn per row and per column), so a sheet of 10,000 cells draws a few hundred elements.
	→ KEY: views of cells are kept between scroll frames and made again only when values, the
	  spreadsheet, the tab or the sizes change.
	→ GOTCHA: a merged cell whose top-left cell is out of view, and text overflowing in from a cell
	  left of the view, are still drawn: their row is added to the rows in view.
	→ NOTE: read-only (an embed in a note) draws the same cells with no selection or handles, and can be
	  limited to an AREA: lines before it have size 0 (as hidden lines do) and the grid ends after it, so
	  the row numbers and column letters stay the sheet's own.
	→ NOTE: a sheet can hide its gridlines and its headings (`SheetData.gridlines`, `headings`), read or embedded
	  alike. Hidden headings take no room (`Layout.headerHeight` and `headerWidth` are 0, so the cells start at the
	  edge); hidden gridlines are not drawn, while cell borders, the selection and the frozen panes' dividers are.
*/

import { quoteSourceOf, type QuoteSource } from './pdf-parts'
import { columnName, formatCell, inRange, maxCols, maxRows, type CellPosition, type CellRange } from './address'
import { mergesOf } from './edit'
import { typesetCell } from './cell-typeset'
import { cellCss, cellDrawnAsMarkdown, cellInk, effectiveFormat, errorReason, fillHandleRect, horizontalAlign, indexBorders, insetRect, outlineInsets, shownJob, shownText, type BorderIndex, type Rect } from './display'
import type { JobRef } from '../math/jobs'
import { coloredRanges } from './formula-editing'
import { Axis, defaultColumnWidth, defaultRowHeight, gridExtent, headerHeight, rowHeaderWidth } from './layout'
import type { MarkdownCells } from './markdown-cells.svelte'
import { emphasisOf, shownStyle, type Emphasis } from './emphasis'
import { isCellError, showsFramePart, type CellData, type CellValue } from './model'
import { cellSteps } from '../math/steps/cell-steps'
import type { SheetSession } from './session.svelte'
import { filterRange } from './filter'
import { FloatingCharts } from './floating-charts.svelte'
import { formulaInconsistency } from './formula-consistency'
import type { TextMeasure } from './text-measure'
import { oneCell, plainText } from './one-cell'
import { peerMarks, type PeerMark } from './presence'
import type { TypingPreview } from './typing-previews'
import type { Peer } from '../../shared/live-view'

/** One cell as drawn. */
export interface CellView {
	/** Unique among the cells drawn: `row:col`. */
	key: string
	row: number
	col: number
	/** Left edge in the pane, past any text overflowing to the left; and the box's size. */
	left: number
	width: number
	height: number
	/** How far the box reaches left of the cell itself for overflowing text (0 for none). */
	overflowLeft: number
	/** Pixels the text runs over empty cells to the right (0 for none). */
	overflowRight: number
	/** What it shows: its value formatted, or a named cell's input as written (`shownText`). */
	text: string
	/** A value that reads better typeset: the `$…$` drawn instead of `text`, which shows until it is drawn (`typesetCell`); null otherwise. */
	typeset: string | null
	/** A named cell ending in ` =`: the answer shown after `text`, in a note's answer colour. */
	answer: string | null
	/** The text has Markdown to render (links, tags, emphasis). */
	markdown: boolean
	align: 'left' | 'center' | 'right'
	valign: 'top' | 'middle' | 'bottom'
	wrap: boolean
	/** A number: tabular figures. */
	numeric: boolean
	/** Why its formula breaks its neighbours' pattern, for the corner mark's hover (`formula-consistency.ts`); null when it doesn't. */
	inconsistent: string | null
	/** A quote cell's source, drawn small in its corner (`pdf-parts.ts`); null for other cells. */
	source: QuoteSource | null
	/** An error's code and reason, for hovering. */
	error: string | null
	/** Its formula's step-by-step working as hover text (`math/steps`), null when it has none. */
	steps: string | null
	/** An answer still being worked out, shown muted (`text` is "working…" or "gave up", see `busyText`); null otherwise. */
	pending: JobRef | null
	/** Inline CSS for its look (`display.ts`), Markdown emphasis round its input included. */
	css: string
	/**
	 * The Markdown emphasis round its input (`**…**`, `*…*`, `~~…~~`, `==…==`). Drawn as the elements a
	 * note uses (`<strong>`, `<em>`, `<del>`, `<mark>`), so a theme that colours them colours cells too.
	 */
	emphasis: Emphasis
	/** It has a text colour of its own (its style or a format's `[Red]`), which its emphasis keeps over a theme's colour for bold or italic text. */
	colored: boolean
	/** Covers the gridlines under it (merged cells). */
	opaque: boolean
	/** The DOM id, for `aria-activedescendant`. */
	id: string
	active: boolean
	selected: boolean
}

/** One row as drawn: where it is and its drawn cells. */
export interface RowView {
	row: number
	top: number
	height: number
	cells: CellView[]
}

/** A rectangle in the panes' coordinates. */
export type { Rect } from './display'

/** An outline drawn over the cells. */
export interface Outline {
	key: string
	rect: Rect
	/** What it shows: a selected range, the active cell, the copied range, where a fill goes, or a reference being typed. */
	kind: 'selection' | 'active' | 'copied' | 'fill' | 'reference' | 'filter'
	/** A theme colour name for references. */
	color?: string
}

/** A column letter or row number as drawn. */
export interface HeaderView {
	index: number
	label: string
	start: number
	size: number
	/** Part of the selection. */
	selected: boolean
	/** The whole line is selected (from its header). */
	whole: boolean
}

/** A header cell's filter button, placed in the panes' coordinates. */
export interface FilterButton {
	col: number
	x: number
	y: number
	/** The column is filtered (values ticked off or a condition). */
	active: boolean
}

/** How a grid is shown: editable (the sheet view, an editor in place) or read-only (an embed in a note). */
export interface GridOptions {
	/** Nothing can be selected, typed or dragged; links in cells still open. */
	readonly?: boolean
	/** Only these cells are shown (read as it changes); absent, the whole sheet. */
	area?: () => CellRange | null
	/** Everyone else in the live note (read as it changes, `peers.svelte.ts`): their places are drawn; absent, none. */
	peers?: () => readonly Peer[]
	/** What they are typing, each over its cell (read as it changes, `peers.svelte.ts`): drawn there; absent, nothing. */
	typing?: () => readonly TypingPreview[]
}

/** A text someone else is typing, placed on the tab shown: over its cell, in the panes' coordinates. */
export interface TypingMark {
	key: string
	color: string
	rect: Rect
	text: string
	/** Too long to be sent: "typing…" shows in its place. */
	long: boolean
}

/** Rows and columns to draw in a pane, as first and last index (last < first: none). */
export interface PaneWindow {
	rows: [number, number]
	cols: [number, number]
}

/** The panes, by name. */
export type PaneName = 'main' | 'top' | 'left' | 'corner'

/** Where things are on the tab shown. */
export interface Layout {
	sheetId: string
	rows: Axis
	cols: Axis
	frozenRows: number
	frozenCols: number
	/** Pixels the frozen rows (columns) take. */
	frozenHeight: number
	frozenWidth: number
	merges: CellRange[]
	/** The merge covering each position, by `row,col`. */
	mergeAt: Map<string, CellRange>
	/** The row numbers and column letters show (`SheetData.headings`). */
	headings: boolean
	/** The cell grid's lines show (`SheetData.gridlines`); borders drawn on cells show either way. */
	gridlines: boolean
	/**
	 * Pixels the column letters take at the top and the row numbers at the left: 0 while the headings are hidden.
	 * → KEY: every position in the panes starts after these; read them here, never the `layout.ts` constants.
	 */
	headerHeight: number
	headerWidth: number
	/** The whole scroll area's size. */
	width: number
	height: number
}

/** A cell's id in the DOM, unique per grid. */
const cellId = (grid: string, row: number, col: number) => `${grid}-${row}-${col}`

let grids = 0

/** What the grid draws, kept up to date with the session and the scroll position. */
export class GridView {
	readonly session: SheetSession
	readonly markdown: MarkdownCells
	/** Unique per grid, for DOM ids. */
	readonly uid = `oxidian-sheet-${++grids}`
	/** The scroll area's visible size. */
	viewport = $state({ width: 0, height: 0 })
	scroll = $state({ top: 0, left: 0 })
	/** Measures text in the cells' font; set once the grid is in the page. */
	metrics: TextMeasure | null = $state.raw(null)
	/** Where the fill handle's drag would fill to. */
	fillTarget: CellRange | null = $state.raw(null)
	/** A row or column being resized: its index and new size. */
	resizing: { axis: 'row' | 'col'; index: number; size: number } | null = $state.raw(null)
	/** The last pointer was a finger: the selection gets handles to drag. */
	touch = $state(false)
	/** The scroll area, once mounted. */
	scroller: HTMLElement | null = null
	/** Read-only (an embed in a note): see `GridOptions`. */
	readonly readonly: boolean
	readonly #area: (() => CellRange | null) | null
	readonly #peers: (() => readonly Peer[]) | null
	readonly #typing: (() => readonly TypingPreview[]) | null
	/** The filter panel open for a column, below its button (in the window's coordinates). */
	filterPanel: { col: number; x: number; y: number } | null = $state.raw(null)
	/** The charts floating over the cells. */
	readonly charts: FloatingCharts

	constructor(session: SheetSession, options: GridOptions = {}) {
		this.session = session
		this.markdown = session.markdown
		this.readonly = !!options.readonly
		this.#area = options.area ?? null
		this.#peers = options.peers ?? null
		this.#typing = options.typing ?? null
		this.charts = new FloatingCharts(this)
	}

	/** The cells shown, when the grid is limited to some (`GridOptions.area`). */
	get area(): CellRange | null {
		return this.#area?.() ?? null
	}

	/*
		──────────────────────────────
		            Layout
		──────────────────────────────
	*/

	readonly layout: Layout = $derived.by(() => {
		const session = this.session
		void session.version
		const sheet = session.sheet
		const area = this.area
		const extent = area ? { rows: area.end.row + 1, cols: area.end.col + 1 } : gridExtent(session.usedSize(sheet.sheet))
		const hiddenRows = new Set([...(sheet.hiddenRows ?? []), ...session.filterHidden(sheet.sheet)])
		const hiddenCols = new Set(sheet.hiddenCols ?? [])
		if (area) {
			for (let r = 0; r < area.start.row; r++) hiddenRows.add(r)
			for (let c = 0; c < area.start.col; c++) hiddenCols.add(c)
		}
		const resizing = this.resizing
		const colWidth = (c: number) => (hiddenCols.has(c) ? 0 : resizing?.axis === 'col' && resizing.index === c ? resizing.size : (sheet.cols?.[String(c)] ?? defaultColumnWidth))
		const cols = new Axis(extent.cols, colWidth)

		const merges = mergesOf(sheet)
		const mergeAt = new Map<string, CellRange>()
		for (const merge of merges) {
			for (let row = merge.start.row; row <= Math.min(merge.end.row, merge.start.row + 500); row++) {
				for (let col = merge.start.col; col <= Math.min(merge.end.col, merge.start.col + 100); col++) mergeAt.set(`${row},${col}`, merge)
			}
		}

		const fitted = this.#fittedHeights(sheet.sheet, cols, mergeAt)
		const rowHeight = (r: number) => {
			if (hiddenRows.has(r)) return 0
			if (resizing?.axis === 'row' && resizing.index === r) return resizing.size
			return sheet.rows?.[String(r)] ?? fitted.get(r) ?? defaultRowHeight
		}
		const rows = new Axis(extent.rows, rowHeight)
		const frozenRows = Math.min(sheet.frozenRows ?? 0, rows.count)
		const frozenCols = Math.min(sheet.frozenCols ?? 0, cols.count)
		// Hidden headings take no room: the cells start at the scroll area's edge.
		const headings = showsFramePart(sheet, 'headings')
		const top = headings ? headerHeight : 0
		const left = headings ? rowHeaderWidth : 0
		return {
			sheetId: sheet.sheet,
			rows,
			cols,
			frozenRows,
			frozenCols,
			frozenHeight: rows.start(frozenRows),
			frozenWidth: cols.start(frozenCols),
			merges,
			mergeAt,
			headings,
			gridlines: showsFramePart(sheet, 'gridlines'),
			headerHeight: top,
			headerWidth: left,
			width: left + cols.total,
			height: top + rows.total
		}
	})

	/** Heights of rows whose cells wrap or hold line breaks (rows without a height of their own grow to fit). */
	#fittedHeights(sheetId: string, cols: Axis, mergeAt: Map<string, CellRange>): Map<number, number> {
		const heights = new Map<number, number>()
		const metrics = this.metrics
		if (!metrics) return heights
		const session = this.session
		for (const cell of session.spreadsheet.cells) {
			if (cell.sheet !== sheetId || (!cell.style?.wrap && !cell.input?.includes('\n'))) continue
			const at = /^([A-Z]+)(\d+)$/.exec(cell.cell)
			if (!at) continue
			const row = Number(at[2]) - 1
			const col = columnIndexOf(at[1])
			if (mergeAt.has(`${row},${col}`)) continue
			const text = session.drawn(row, col, sheetId)
			if (!text) continue
			const look = shownStyle(cell)
			const lines = metrics.lines(text, cols.size(col) - 8, !!cell.style?.wrap, !!look?.bold, !!look?.italic)
			const height = Math.ceil(lines * metrics.lineHeight + 7)
			if (height > (heights.get(row) ?? defaultRowHeight)) heights.set(row, height)
		}
		return heights
	}

	/** The rows and columns in view in each pane (with a few more around, so fast scrolling shows no gaps). */
	readonly panes: Record<PaneName, PaneWindow> = $derived.by(() => {
		const { rows, cols, frozenRows, frozenCols, frozenHeight, frozenWidth, headerHeight, headerWidth } = this.layout
		const { top, left } = this.scroll
		const { width, height } = this.viewport
		const r = rows.linesIn(top + frozenHeight, top + Math.max(height, 400) - headerHeight)
		const c = cols.linesIn(left + frozenWidth, left + Math.max(width, 600) - headerWidth)
		const mainRows: [number, number] = [Math.max(frozenRows, r.first - 4), Math.min(rows.count - 1, r.last + 4)]
		const mainCols: [number, number] = [Math.max(frozenCols, c.first - 1), Math.min(cols.count - 1, c.last + 1)]
		const frozenR: [number, number] = [0, frozenRows - 1]
		const frozenC: [number, number] = [0, frozenCols - 1]
		return {
			main: { rows: mainRows, cols: mainCols },
			top: { rows: frozenR, cols: mainCols },
			left: { rows: mainRows, cols: frozenC },
			corner: { rows: frozenR, cols: frozenC }
		}
	})

	/*
		──────────────────────────────
		            Cells
		──────────────────────────────
	*/

	/** Cell views kept between frames, until anything they show from may have changed. */
	#views = new Map<string, CellView | null>()
	#viewsFor: unknown[] = []

	/** The rows and cells to draw in a pane. */
	rowsIn(pane: PaneName): RowView[] {
		const window = this.panes[pane]
		const layout = this.layout
		const session = this.session
		// (Not the Markdown cache's version: a cell redraws its own text when a rendering finishes, `cellText`. The
		// options: the "Typeset answers" setting decides what a cell draws.)
		const stamp = [layout, session.version, session.spreadsheet, session.sheetId, session.selection, this.metrics, session.options]
		if (stamp.some((part, i) => part !== this.#viewsFor[i])) {
			this.#views.clear()
			this.#viewsFor = stamp
		}
		const [rowFirst, rowLast] = window.rows
		const [colFirst, colLast] = window.cols
		if (rowLast < rowFirst || colLast < colFirst) return this.#activeOnly(pane)
		const out = new Map<number, RowView>()
		const rowView = (row: number) => {
			let view = out.get(row)
			if (!view) out.set(row, (view = { row, top: layout.headerHeight + layout.rows.start(row), height: layout.rows.size(row), cells: [] }))
			return view
		}

		for (let row = rowFirst; row <= rowLast; row++) {
			if (layout.rows.size(row) === 0) continue
			const view = rowView(row)
			for (let col = colFirst; col <= colLast; col++) {
				if (layout.cols.size(col) === 0) continue
				const merge = layout.mergeAt.get(`${row},${col}`)
				if (merge && (merge.start.row !== row || merge.start.col !== col)) continue
				const cell = this.#cellView(row, col)
				if (cell) view.cells.push(cell)
			}
			// Text overflowing in from a cell left of the view.
			if (colFirst > 0 && pane !== 'left' && pane !== 'corner') {
				const from = this.#overflowingFromLeft(row, colFirst, pane === 'top' ? layout.frozenCols : 0)
				if (from) view.cells.push(from)
			}
		}

		// Merges reaching into view from a top-left cell out of it.
		for (const merge of layout.merges) {
			const inView = merge.end.row >= rowFirst && merge.start.row <= rowLast && merge.end.col >= colFirst && merge.start.col <= colLast
			const anchorIn = merge.start.row >= rowFirst && merge.start.row <= rowLast && merge.start.col >= colFirst && merge.start.col <= colLast
			if (!inView || anchorIn || merge.start.row < window.rows[0] - 1000) continue
			if ((pane === 'main' || pane === 'top') && merge.start.col < layout.frozenCols) continue
			if ((pane === 'main' || pane === 'left') && merge.start.row < layout.frozenRows) continue
			const cell = this.#cellView(merge.start.row, merge.start.col)
			if (cell) rowView(merge.start.row).cells.push(cell)
		}

		// The active cell is always there, so screen readers can be pointed at it.
		const active = session.selection.active
		if (this.#paneOf(active) === pane && !out.get(active.row)?.cells.some((c) => c.row === active.row && c.col === active.col)) {
			const cell = this.#cellView(active.row, active.col, true)
			if (cell) rowView(active.row).cells.push(cell)
		}
		return [...out.values()].sort((a, b) => a.row - b.row)
	}

	/** A pane with nothing in view still holds the active cell when it is there. */
	#activeOnly(pane: PaneName): RowView[] {
		const active = this.session.selection.active
		if (this.#paneOf(active) !== pane) return []
		const cell = this.#cellView(active.row, active.col, true)
		const { rows, headerHeight } = this.layout
		return cell ? [{ row: active.row, top: headerHeight + rows.start(active.row), height: rows.size(active.row), cells: [cell] }] : []
	}

	/** The pane a cell is drawn in. */
	#paneOf(at: CellPosition): PaneName {
		const { frozenRows, frozenCols } = this.layout
		const top = at.row < frozenRows
		const left = at.col < frozenCols
		return top && left ? 'corner' : top ? 'top' : left ? 'left' : 'main'
	}

	/** Whether nothing shows in a cell (and no merge covers it): overflowing text may run over it. */
	#isEmpty(row: number, col: number): boolean {
		return !this.layout.mergeAt.has(`${row},${col}`) && oneCell('a cell beside one drawn', () => this.session.value(row, col) === null, () => false)
	}

	/** The nearest filled cell left of the view in a row, when its text runs into view. */
	#overflowingFromLeft(row: number, colFirst: number, minCol: number): CellView | null {
		for (let col = colFirst - 1; col >= Math.max(minCol, colFirst - 30); col--) {
			if (this.#isEmpty(row, col)) continue
			const view = this.#cellView(row, col)
			if (!view || view.overflowRight === 0) return null
			return this.layout.cols.end(col) + view.overflowRight > this.layout.cols.start(colFirst) ? view : null
		}
		return null
	}

	/**
	 * One cell as drawn, or null for an empty cell with no look of its own (unless `always`). One that can't be worked
	 * out is drawn as its plain value, without a look, and the rest of the sheet as ever (`one-cell.ts`).
	 */
	#cellView(row: number, col: number, always = false): CellView | null {
		const key = `${row}:${col}`
		if (!always && this.#views.has(key)) return this.#views.get(key)!
		const cell = this.session.cellAt(row, col)
		let value: CellValue | undefined
		const draw = () => {
			value = this.session.value(row, col)
			return this.#drawn(row, col, always, cell, value)
		}
		return oneCell('a cell as drawn', draw, () => this.#drawn(row, col, always, undefined, plainText(value, cell?.input)))
	}

	/** `#cellView`, for a cell and its value. */
	#drawn(row: number, col: number, always: boolean, cell: CellData | undefined, value: CellValue): CellView | null {
		const key = `${row}:${col}`
		const session = this.session
		const layout = this.layout
		const merge = layout.mergeAt.get(`${row},${col}`)
		const active = session.selection.active.row === row && session.selection.active.col === col
		// (A cell with input can show text with a blank value: a named cell shows what is written.)
		if (value === null && !cell?.input && !cell?.style && !merge && !always && !active) {
			this.#views.set(key, null)
			return null
		}

		// (Its look counts Markdown emphasis round the input: `**5**` draws bold.)
		const style = shownStyle(cell)
		const format = effectiveFormat(cell, (r, c) => session.cellAt(r, c))
		// (A custom format's `[Red]` colours the text over the cell's own text colour, as in Excel.)
		const shown = shownText(cell?.input, value, format)
		const { text, color } = shown
		const answer = shown.answer ?? null
		// A value that reads better as maths is drawn typeset, by the path that draws typed maths (`cell-typeset.ts`).
		const typeset = this.markdown.enabled ? typesetCell(value, shown, format, session.options.typesetAnswers) : null
		// A named cell's written input reads as text: it lines up and overflows as text does.
		const align = horizontalAlign(style, shown.written ? text : value)
		const isText = typeof value === 'string' || shown.written
		const width = merge ? layout.cols.end(merge.end.col) - layout.cols.start(col) : layout.cols.size(col)
		const height = merge ? layout.rows.end(merge.end.row) - layout.rows.start(row) : layout.rows.size(row)
		const wrap = !!style?.wrap

		let overflowLeft = 0
		let overflowRight = 0
		if (isText && text && !wrap && !merge && this.metrics) {
			const line = answer === null ? text.split('\n')[0] : `${text} ${answer}`
			const need = this.metrics.width(line, !!style?.bold, !!style?.italic) + 8
			if (need > width) {
				const spare = need - width
				const reach = (dir: 1 | -1, wanted: number) => {
					let got = 0
					for (let c = col + dir; c >= 0 && c < layout.cols.count && got < wanted && Math.abs(c - col) <= 50; c += dir) {
						if (!this.#isEmpty(row, c)) break
						got += layout.cols.size(c)
					}
					return Math.min(got, Math.ceil(wanted))
				}
				if (align === 'left') overflowRight = reach(1, spare)
				else if (align === 'right') overflowLeft = reach(-1, spare)
				else {
					overflowRight = reach(1, spare / 2)
					overflowLeft = reach(-1, spare / 2)
				}
			}
		}

		const view: CellView = {
			key,
			row,
			col,
			left: layout.headerWidth + layout.cols.start(col) - overflowLeft,
			width: width + overflowLeft + overflowRight,
			height,
			overflowLeft,
			overflowRight,
			text,
			typeset,
			answer,
			markdown: typeset !== null || (this.markdown.enabled && cellDrawnAsMarkdown(session.workbook, session.sheetId, row, col, cell, value, shown)),
			align,
			valign: style?.valign ?? 'bottom',
			wrap,
			numeric: typeof value === 'number' && !shown.written,
			error: errorReason(value),
			steps: cellSteps(session.workbook.jobs(session.sheetId, row, col), value),
			pending: shownJob(value),
			// (Worked out here, once per drawn cell, and cached by its inputs: see `formula-consistency.ts`.)
			inconsistent: cell?.input && !this.readonly ? (formulaInconsistency((r, c) => session.cellAt(r, c)?.input, row, col)?.reason ?? null) : null,
			source: quoteSourceOf(cell),
			css: cellCss(color ? { ...style, color } : style),
			emphasis: emphasisOf(cell?.input),
			// (Black or white on a solid fill counts: emphasis in the cell takes it too, `.has-color`.)
			colored: !!(color ?? cellInk(style)),
			opaque: !!merge || overflowLeft > 0 || overflowRight > 0,
			id: cellId(this.uid, row, col),
			active: active && !this.readonly,
			selected: !this.readonly && session.selection.ranges.some((r) => inRange(r, { row, col }))
		}
		this.#views.set(key, view)
		return view
	}

	/** The DOM id of the active cell (for `aria-activedescendant`). */
	get activeId(): string {
		const { row, col } = this.session.selection.active
		return cellId(this.uid, row, col)
	}

	/*
		──────────────────────────────
		      Headers and outlines
		──────────────────────────────
	*/

	/** Column letters for a pane's columns (none while the sheet hides its headings). */
	columnHeaders(pane: PaneName): HeaderView[] {
		const [first, last] = this.panes[pane].cols
		const { cols, rows, headings, headerWidth } = this.layout
		if (!headings) return []
		const ranges = this.readonly ? [] : this.session.selection.ranges
		const out: HeaderView[] = []
		for (let col = first; col <= last; col++) {
			if (cols.size(col) === 0) continue
			out.push({
				index: col,
				label: columnName(col),
				start: headerWidth + cols.start(col),
				size: cols.size(col),
				selected: ranges.some((r) => col >= r.start.col && col <= r.end.col),
				whole: ranges.some((r) => col >= r.start.col && col <= r.end.col && r.start.row === 0 && r.end.row >= rows.count - 1)
			})
		}
		return out
	}

	/** Row numbers for a pane's rows (none while the sheet hides its headings). */
	rowHeaders(pane: PaneName): HeaderView[] {
		const [first, last] = this.panes[pane].rows
		const { cols, rows, headings, headerHeight } = this.layout
		if (!headings) return []
		const ranges = this.readonly ? [] : this.session.selection.ranges
		const out: HeaderView[] = []
		for (let row = first; row <= last; row++) {
			if (rows.size(row) === 0) continue
			out.push({
				index: row,
				label: String(row + 1),
				start: headerHeight + rows.start(row),
				size: rows.size(row),
				selected: ranges.some((r) => row >= r.start.row && row <= r.end.row),
				whole: ranges.some((r) => row >= r.start.row && row <= r.end.row && r.start.col === 0 && r.end.col >= cols.count - 1)
			})
		}
		return out
	}

	/**
	 * Vertical gridlines of a pane: the right edge of each column in it; none while the sheet hides its gridlines
	 * (the rows' own lines go with them: `Layout.gridlines`, `Pane.svelte`).
	 */
	gridlines(pane: PaneName): number[] {
		const [first, last] = this.panes[pane].cols
		const { cols, gridlines, headerWidth } = this.layout
		const out: number[] = []
		if (!gridlines) return out
		for (let col = first; col <= last; col++) if (cols.size(col) > 0) out.push(headerWidth + cols.end(col) - 1)
		return out
	}

	/** The span of rows a pane draws, for its gridlines' length. */
	rowSpan(pane: PaneName): { top: number; height: number } {
		const [first, last] = this.panes[pane].rows
		if (last < first) return { top: 0, height: 0 }
		const { rows, headerHeight } = this.layout
		return { top: headerHeight + rows.start(first), height: rows.end(last) - rows.start(first) }
	}

	/** Where a range is drawn (whole rows and columns cut to the grid). */
	rectOf(range: CellRange): Rect {
		const { rows, cols, headerHeight, headerWidth } = this.layout
		const endRow = Math.min(range.end.row, rows.count - 1)
		const endCol = Math.min(range.end.col, cols.count - 1)
		return {
			x: headerWidth + cols.start(range.start.col),
			y: headerHeight + rows.start(range.start.row),
			width: cols.end(endCol) - cols.start(range.start.col),
			height: rows.end(endRow) - rows.start(range.start.row)
		}
	}

	/** The shown tab's cells that have borders (the only ones that move an outline in), read once per spreadsheet. */
	readonly #bordered: BorderIndex = $derived.by(() => {
		const sheetId = this.session.sheetId
		return indexBorders(this.session.spreadsheet.cells.filter((cell) => cell.sheet === sheetId))
	})

	/** The range a cell covers: its merge, or the cell alone. */
	#extentOf(at: CellPosition): CellRange {
		return this.layout.mergeAt.get(`${at.row},${at.col}`) ?? { start: at, end: at }
	}

	/**
	 * Where a range's selection frame is drawn: its rectangle moved in past the borders on its edges, so a
	 * border just placed shows in its own colour rather than under the frame (see `outlineInsets`).
	 */
	#framed(range: CellRange): Rect {
		return insetRect(this.rectOf(range), outlineInsets(range, this.#bordered, (at) => this.#extentOf(at)))
	}

	/** Every outline over the cells: the selection, the active cell, the copied range, a fill in progress, references being typed. */
	readonly outlines: Outline[] = $derived.by(() => {
		const session = this.session
		void this.layout
		const out: Outline[] = []
		if (this.readonly) return out
		const filter = filterRange(session.sheet)
		if (filter) out.push({ key: 'filter', rect: this.rectOf(filter), kind: 'filter' })
		const editing = session.editing
		session.selection.ranges.forEach((range, i) => out.push({ key: `sel${i}`, rect: this.#framed(range), kind: 'selection' }))
		out.push({ key: 'active', rect: this.#framed(this.#extentOf(session.selection.active)), kind: 'active' })
		if (session.copied && session.copied.cells.sheet === session.sheetId) out.push({ key: 'copied', rect: this.rectOf(session.copied.cells.range), kind: 'copied' })
		if (this.fillTarget) out.push({ key: 'fill', rect: this.rectOf(this.fillTarget), kind: 'fill' })
		if (editing) {
			const shownName = session.sheet.name.toLowerCase()
			const ownSheet = editing.sheetId === session.sheetId
			coloredRanges(editing.text).forEach((ref, i) => {
				const onShown = ref.sheet === undefined ? ownSheet : ref.sheet.toLowerCase() === shownName
				if (!onShown || ref.range.start.row >= maxRows || ref.range.start.col >= maxCols) return
				out.push({ key: `ref${i}`, rect: this.rectOf(ref.range), kind: 'reference', color: ref.color })
			})
		}
		return out
	})

	/**
	 * Other people on the tab shown (`presence.ts`): their frames and name tags, drawn in every pane as the
	 * outlines are, so a place in the frozen rows or columns shows there.
	 * → NOTE: reads the scroll position (a tag at the top of the view moves inside its cell), so with peers
	 *   it is worked out again as the grid scrolls; without any it reads nothing.
	 */
	readonly peerMarks: PeerMark[] = $derived.by(() => {
		const peers = this.#peers?.() ?? []
		if (this.readonly || !peers.length) return []
		const layout = this.layout
		const scrollTop = this.scroll.top
		return peerMarks(peers, layout.sheetId, {
			rectOf: (range) => this.rectOf(range),
			extentOf: (at) => this.#extentOf(at),
			visibleTop: (row) => layout.headerHeight + (row < layout.frozenRows ? 0 : layout.frozenHeight + scrollTop)
		})
	})

	/** What others are typing on the tab shown; not in the cell this person is typing in: their own editor is there. */
	readonly #typingShown: readonly TypingPreview[] = $derived.by(() => {
		const texts = this.#typing?.() ?? []
		if (this.readonly || !texts.length) return []
		const { sheetId, editing } = this.session
		const own = editing?.sheetId === sheetId ? editing : null
		return texts.filter((text) => text.sheet === sheetId && !(own && own.row === text.row && own.col === text.col))
	})

	/** Those texts over their cells (or merges), drawn in every pane as the frames are; none in a hidden row or column. */
	readonly typingMarks: TypingMark[] = $derived.by(() =>
		this.#typingShown
			.map(({ key, color, row, col, text, long }) => ({ key, color, text, long, rect: this.rectOf(this.#extentOf({ row, col })) }))
			.filter(({ rect }) => rect.width > 0 && rect.height > 0)
	)

	/**
	 * What someone else is typing in the active cell, for the formula bar to show over its own text; null while this
	 * person types anywhere (the bar is then theirs) or nobody does.
	 */
	readonly barTyping: TypingPreview | null = $derived.by(() => {
		if (this.session.editing) return null
		const { row, col } = this.session.selection.active
		return this.#typingShown.find((text) => text.row === row && text.col === col) ?? null
	})

	/** The fill handle's place: the bottom-right corner of the current range's frame (inside its borders, as the frame is). */
	readonly fillHandle: Rect | null = $derived.by(() => {
		const session = this.session
		if (this.readonly || session.editing || session.selection.ranges.length !== 1) return null
		return fillHandleRect(this.#framed(session.range))
	})

	/** The filter buttons on the header row of the tab's filter, in a pane's columns. */
	filterButtons(pane: PaneName): FilterButton[] {
		if (this.readonly) return []
		const sheet = this.session.sheet
		const range = filterRange(sheet)
		if (!range) return []
		const layout = this.layout
		const row = range.start.row
		if (layout.rows.size(row) === 0) return []
		const [first, last] = this.panes[pane].cols
		const out: FilterButton[] = []
		for (let col = Math.max(first, range.start.col); col <= Math.min(last, range.end.col); col++) {
			if (layout.cols.size(col) < 20 || this.#paneOf({ row, col }) !== pane) continue
			const filter = sheet.filter?.columns?.[String(col)]
			out.push({
				col,
				x: layout.headerWidth + layout.cols.end(col) - 20,
				y: layout.headerHeight + layout.rows.start(row) + Math.max(0, (layout.rows.size(row) - 18) / 2),
				active: !!(filter?.hidden?.length || filter?.condition)
			})
		}
		return out
	}

	/*
		──────────────────────────────
		   Screen positions and scrolling
		──────────────────────────────
	*/

	/** Where a cell (or its merge) is on screen, relative to the scroll area's top-left corner. */
	screenRect(row: number, col: number): Rect {
		const layout = this.layout
		const merge = layout.mergeAt.get(`${row},${col}`)
		const rect = this.rectOf(merge ?? { start: { row, col }, end: { row, col } })
		return {
			x: rect.x - (col < layout.frozenCols ? 0 : this.scroll.left),
			y: rect.y - (row < layout.frozenRows ? 0 : this.scroll.top),
			width: rect.width,
			height: rect.height
		}
	}

	/** What is under a point of the scroll area (relative to its top-left corner). */
	hit(x: number, y: number): { region: 'corner' | 'col' | 'row' | 'cell'; row: number; col: number } {
		const layout = this.layout
		const { headerHeight, headerWidth } = layout
		const inCols = x - headerWidth
		const inRows = y - headerHeight
		const col = layout.cols.indexAt(inCols < layout.frozenWidth ? inCols : inCols + this.scroll.left)
		const row = layout.rows.indexAt(inRows < layout.frozenHeight ? inRows : inRows + this.scroll.top)
		if (x < headerWidth && y < headerHeight) return { region: 'corner', row, col }
		if (y < headerHeight) return { region: 'col', row, col }
		if (x < headerWidth) return { region: 'row', row, col }
		return { region: 'cell', row, col }
	}

	/** A column's (row's) edge near a point in its header, for resizing: the line ending there. */
	edgeAt(axis: 'row' | 'col', x: number, y: number): number | null {
		const layout = this.layout
		const along = axis === 'col' ? x - layout.headerWidth : y - layout.headerHeight
		const frozen = axis === 'col' ? layout.frozenWidth : layout.frozenHeight
		const scroll = axis === 'col' ? this.scroll.left : this.scroll.top
		const position = along < frozen ? along : along + scroll
		const lines = axis === 'col' ? layout.cols : layout.rows
		const index = lines.indexAt(position)
		if (Math.abs(lines.end(index) - position) <= 4) return index
		if (index > 0 && Math.abs(lines.start(index) - position) <= 4) {
			// The edge belongs to the previous visible line.
			for (let i = index - 1; i >= 0; i--) if (lines.size(i) > 0) return i
		}
		return null
	}

	/** Scrolls so a cell is fully in view (frozen cells are always in view). */
	reveal(at: CellPosition) {
		const scroller = this.scroller
		if (!scroller) return
		const layout = this.layout
		const rect = this.rectOf(layout.mergeAt.get(`${at.row},${at.col}`) ?? { start: at, end: at })
		const viewTop = this.scroll.top + layout.headerHeight + layout.frozenHeight
		const viewBottom = this.scroll.top + scroller.clientHeight
		const viewLeft = this.scroll.left + layout.headerWidth + layout.frozenWidth
		const viewRight = this.scroll.left + scroller.clientWidth
		let top = this.scroll.top
		let left = this.scroll.left
		if (at.row >= layout.frozenRows) {
			if (rect.y < viewTop) top -= viewTop - rect.y
			else if (rect.y + rect.height > viewBottom) top += Math.min(rect.y + rect.height - viewBottom, rect.y - viewTop)
		}
		if (at.col >= layout.frozenCols) {
			if (rect.x < viewLeft) left -= viewLeft - rect.x
			else if (rect.x + rect.width > viewRight) left += Math.min(rect.x + rect.width - viewRight, rect.x - viewLeft)
		}
		if (top !== this.scroll.top || left !== this.scroll.left) scroller.scrollTo({ top: Math.max(0, top), left: Math.max(0, left) })
	}

	/** Rows in one screen (Page Up and Page Down). */
	pageRows(): number {
		const { rows, frozenHeight, headerHeight } = this.layout
		const room = Math.max(1, this.viewport.height - headerHeight - frozenHeight)
		return Math.max(1, Math.floor(room / Math.max(1, rows.size(this.session.selection.active.row) || defaultRowHeight)))
	}

	/** The address shown for a cell (`B3`), for labels. */
	addressOf(row: number, col: number): string {
		return formatCell({ row, col })
	}

	/** Whether a value-holding cell shows an error (for styling). */
	isError(row: number, col: number): boolean {
		return isCellError(this.session.value(row, col))
	}
}

/** Column letters → index, for addresses already known to be valid. */
function columnIndexOf(letters: string): number {
	let n = 0
	for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
	return n - 1
}
