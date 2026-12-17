/*
	──────────────────────────────
	        Spreadsheet model
	──────────────────────────────
	The plain data of a spreadsheet, as stored in an `oxidian-sheet` block (one JSON object per
	line). Every type here is serialisable as-is; unknown fields are kept so newer versions of the
	plugin don't lose data written by older ones, and the other way round.

	→ KEY: cells are keyed by sheet id + A1 address. Inserting a row rewrites the lines below it;
	  that is the accepted cost of a readable format (see "Engine and file format for spreadsheets").
	→ NOTE: a cell's `input` is exactly what the user typed: `12`, `hello`, `=SUM(A1:A3)`, or a
	  named cell `$total =SUM(A1:A3)`. Values are never stored here; they're calculated.
*/

import type { ChartDefinition } from '../charts/definition'
import type { JobRef } from '../math/jobs'
import { isRich, type Rich } from '../math/value'

/** The first line of a block. */
export interface SheetHeader {
	type: 'oxidian-sheet'
	/** The format version. 1 is the first. */
	version: number
	[key: string]: unknown
}

/** A colour: a theme colour name (`accent`, `red`, `muted`, … as in drawings' `colors.ts`) or a `#rrggbb` value. */
export type ColorName = string

/** One side of a cell's border. */
export interface BorderSide {
	/** Line style. */
	style: 'thin' | 'medium' | 'thick' | 'dashed' | 'dotted' | 'double'
	color?: ColorName
}

/** How a cell's text looks. Every field is optional; absent means the default. */
export interface CellStyle {
	bold?: boolean
	italic?: boolean
	underline?: boolean
	strike?: boolean
	/** Text colour. */
	color?: ColorName
	/** Background, drawn as a tint of the colour like drawings' named fills. */
	fill?: ColorName
	/** Horizontal alignment. Absent: numbers right, text left (as in Sheets). */
	align?: 'left' | 'center' | 'right'
	/** Vertical alignment. Absent: bottom (as in Sheets). */
	valign?: 'top' | 'middle' | 'bottom'
	/** Wrap long text onto several lines instead of overflowing into the next empty cell. */
	wrap?: boolean
	border?: { top?: BorderSide; right?: BorderSide; bottom?: BorderSide; left?: BorderSide }
	[key: string]: unknown
}

/**
 * How a cell's number is shown. Absent: automatic (as typed, up to 10 significant digits). `custom`
 * shows the value with an Excel format code (`format-code.ts`): `{"kind":"custom","code":"#,##0.00;[Red]-#,##0.00"}`.
 */
export interface NumberFormat {
	kind: 'automatic' | 'number' | 'percent' | 'currency' | 'date' | 'time' | 'datetime' | 'duration' | 'text' | 'scientific' | 'custom'
	/** The Excel format code of a `custom` format, kept exactly as typed or read from a file. */
	code?: string
	/** Digits after the decimal mark. */
	decimals?: number
	/** ISO 4217 code for `currency`, such as `DKK` or `EUR`. */
	currency?: string
	/** Group thousands (`1,234`). Default true for number and currency. */
	grouping?: boolean
	[key: string]: unknown
}

/** One cell line: `{"sheet":"s1","cell":"B3","input":"=SUM(B1:B2)"}`. */
export interface CellData {
	/** Id of the sheet (tab) the cell is on. */
	sheet: string
	/** The cell's A1 address, without `$`. */
	cell: string
	/** What was typed. Absent or empty for a cell that only has a style. */
	input?: string
	style?: CellStyle
	format?: NumberFormat
	/**
	 * The comment threads placed on the cell; each thread's conversation lives in the note's comments
	 * section. An empty list says nothing and is never written (`withoutEmptyComments`).
	 */
	comments?: CellComment[]
	[key: string]: unknown
}

/**
 * One comment thread placed on a cell. Without `x` and `y` it is on the whole cell (a corner
 * triangle); with them it is a pin at a point, each axis naming the cell edge it was nearest when
 * placed and the distance from it in pixels, so it hugs that edge as the cell is resized.
 *
 * → NOTE: unknown keys are kept, so a newer version's fields survive an older one's edits.
 */
export interface CellComment {
	/** The thread's id in the comments section. */
	thread: string
	x?: ['left' | 'right', number]
	y?: ['top' | 'bottom', number]
	[key: string]: unknown
}

/** A cell line without an empty `comments` list, which says nothing (the same line when there is none to drop). */
export function withoutEmptyComments(cell: CellData): CellData {
	if (!Array.isArray(cell.comments) || cell.comments.length) return cell
	const { comments: _empty, ...rest } = cell
	return rest as CellData
}

/**
 * Two cells' comments as one list: all of `own`, then those of `added` on a thread `own` doesn't
 * already place. Undefined when both are empty, so the field can be left out.
 */
export function unionComments(own: readonly CellComment[] | undefined, added: readonly CellComment[] | undefined): CellComment[] | undefined {
	const threads = new Set((own ?? []).map((comment) => comment.thread))
	const union = [...(own ?? []), ...(added ?? []).filter((comment) => !threads.has(comment.thread))]
	return union.length ? union : undefined
}

/** A filter on one column, part of a sheet's filter. */
export interface ColumnFilter {
	/** Values (as shown) that are hidden. */
	hidden?: string[]
	/** A condition rows must meet to stay visible. */
	condition?: { op: 'contains' | 'not-contains' | 'equals' | 'not-equals' | 'gt' | 'gte' | 'lt' | 'lte' | 'empty' | 'not-empty'; value?: string }
}

/** One sheet (tab) line: `{"sheet":"s1","name":"Sheet 1","order":0,…}`. */
export interface SheetData {
	/** Stable id, never shown and never reused within a spreadsheet, so renames don't touch cell lines. */
	sheet: string
	/** The name shown on the tab and used in formulas (`'Sheet 1'!A1`). Unique within the spreadsheet, case-insensitively. */
	name: string
	/** Position among the tabs, ascending. */
	order: number
	/** Tab colour. */
	color?: ColorName
	/** Column widths in pixels, by column index; absent columns use the default width. */
	cols?: Record<string, number>
	/** Row heights in pixels, by row index; absent rows fit their content. */
	rows?: Record<string, number>
	/** How many top rows stay in view while scrolling. */
	frozenRows?: number
	/** How many left columns stay in view while scrolling. */
	frozenCols?: number
	/** Hidden row indexes. */
	hiddenRows?: number[]
	/** Hidden column indexes. */
	hiddenCols?: number[]
	/** Merged ranges, as A1 ranges (`A1:B2`). The top-left cell holds the content. */
	merges?: string[]
	/** The sheet's filter: the range it covers (header row first) and the filter of each column, by column index. */
	filter?: { range: string; columns: Record<string, ColumnFilter> }
	/**
	 * `false`: the cell grid's lines are hidden, as Excel's `showGridLines="0"` (borders drawn on cells still
	 * show). Absent: shown. Only `false` is ever written, so a sheet that never hid them reads as before.
	 */
	gridlines?: false
	/** `false`: the row numbers and column letters are hidden, as Excel's `showRowColHeaders="0"`. Absent: shown. */
	headings?: false
	[key: string]: unknown
}

/** What of a sheet's frame can be hidden, each kept on its sheet line (`SheetData.gridlines`, `SheetData.headings`). */
export type SheetFramePart = 'gridlines' | 'headings'

/**
 * Whether a sheet shows a part of its frame. Anything but `false` shows it: a line from a newer version holding
 * some other value still draws a grid.
 */
export const showsFramePart = (sheet: SheetData, part: SheetFramePart): boolean => sheet[part] !== false

/** A named range line: `{"name":"Summary","range":"'Sheet 1'!A1:C4"}`. */
export interface NamedRangeData {
	/** The name, used in formulas and as `![[Note#Summary]]`. Letters, digits and `_`, not shaped like a cell. */
	name: string
	/** Where it points, with the sheet name (`'Sheet 1'!A1:C4`). */
	range: string
	[key: string]: unknown
}

/** A chart line: a chart definition plus where it floats on a sheet. */
export interface SheetChartData {
	/** Stable id within the spreadsheet. */
	chart: string
	/**
	 * Its name, unique within the spreadsheet whatever the capitals, used by `![[Budget#Spending]]` and shown in
	 * the values section. Absent (older lines): the chart is found by its title.
	 */
	name?: string
	/** The sheet it floats over. */
	sheet: string
	/** Where it sits: the top-left cell it's anchored to, an offset inside that cell, and its size, all in pixels. */
	anchor: { cell: string; dx: number; dy: number; width: number; height: number }
	/**
	 * What to draw: a chart, whose `data` is a range of this spreadsheet (`A1:C12` or `'Sheet 2'!A1:C12`),
	 * or a function plot (`isSheetPlot`).
	 */
	definition: ChartDefinition | SheetPlotDefinition | SheetPdfDefinition
	[key: string]: unknown
}

/**
 * A region or page of a PDF floating on a sheet (`pdf-parts.ts`): held as one of `Spreadsheet.charts`, so it
 * moves, sizes and merges as a chart does, and written as its own kind of line,
 * `{"pdfPart": id, "on": sheet, "anchor", "link"}` (`format.ts`).
 */
export interface SheetPdfDefinition {
	type: 'pdf'
	/** The embed's link, `[[Paper.pdf#page=3&rect=…]]`. */
	link: string
	/** Never set: a PDF part has no title. (Here so code reading a chart's title reads all three.) */
	title?: undefined
}

/** A PDF part's definition with this link. */
export const pdfPartDefinition = (link: string): SheetPdfDefinition => ({ type: 'pdf', link })

/** Whether a sheet chart is a floating PDF part. */
export const isSheetPdfPart = (chart: Pick<SheetChartData, 'definition'>): chart is SheetChartData & { definition: SheetPdfDefinition } =>
	(chart.definition as { type?: unknown }).type === 'pdf'

/**
 * A function plot floating on a sheet: the text of an `oxidian-plot` block, whose `{{B2}}` read this
 * spreadsheet's cells. It moves, sizes and merges as a chart does (it is one of `Spreadsheet.charts`), but
 * is written as its own kind of line, `{"plot": id, …, "source": …}` (`format.ts`).
 */
export interface SheetPlotDefinition {
	type: 'plot'
	/** The plot's lines. */
	plot: string
	/** Never set: a plot's title is its `title:` line. (Here so code reading a chart's title reads both.) */
	title?: undefined
}

/** A plot's definition with these lines. */
export const plotDefinition = (plot: string): SheetPlotDefinition => ({ type: 'plot', plot })

/** A sheet chart's chart definition, or null when it is a function plot or a PDF part. */
export const chartDefinitionOf = (chart: Pick<SheetChartData, 'definition'>): ChartDefinition | null =>
	chart.definition.type === 'plot' || chart.definition.type === 'pdf' ? null : chart.definition

/** Whether a sheet chart is a function plot. */
export const isSheetPlot = (chart: Pick<SheetChartData, 'definition'>): chart is SheetChartData & { definition: SheetPlotDefinition } =>
	(chart.definition as { type?: unknown }).type === 'plot'

/** A whole spreadsheet, as read from a block. */
export interface Spreadsheet {
	header: SheetHeader
	/** Tabs, sorted by `order`. Always at least one. */
	sheets: SheetData[]
	/** Cells that have an input or a style. */
	cells: CellData[]
	names: NamedRangeData[]
	charts: SheetChartData[]
	/** Lines that didn't parse or aren't known, kept and written back unchanged. */
	broken: string[]
}

/**
 * A calculated value, as the engine returns it and as charts and other notes read it: Sheets' own kinds,
 * or a rich value (an exact fraction, a complex number, a quantity…; see `math/value.ts`). Notes hold the
 * same union, so a value means the same in both.
 */
export type CellValue = number | string | boolean | null | CellError | Rich

/**
 * Every error code a cell can hold. `#BUSY!` is an answer still being worked out by a maths job
 * (`math/jobs.ts`): it carries the job, and is replaced by the answer when the job settles.
 */
export const cellErrorCodes = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#ERROR!', '#CYCLE!', '#SPILL!', '#BUSY!'] as const

/** An error value (`#DIV/0!` and friends), with the reason shown on hover. */
export interface CellError {
	error: (typeof cellErrorCodes)[number]
	/** Why, in words. */
	message?: string
	/** A `#BUSY!` value's job, whose answer replaces it. */
	job?: JobRef
}

/** A `#BUSY!` value: an answer that arrives later. */
export type BusyError = CellError & { error: '#BUSY!' }

/** A pending job's value, for a cell or a formula: `#BUSY!` with the job, and `message` on hover. */
export const busyError = (job: JobRef, message: string): BusyError => ({ error: '#BUSY!', message, job })

/** Whether a value is an answer still being worked out (`#BUSY!`). */
export const isBusy = (value: unknown): value is BusyError => isCellError(value) && value.error === '#BUSY!'

/**
 * @description The first answer still being worked out anywhere in a value: the value itself, an element of
 * a matrix or list, an item of a list of solutions, or an end of an interval. A note's value must never
 * hold one (saving would write `#BUSY!` as text): a value holding one is pending as a whole.
 * @returns the `#BUSY!` value found, or null when there is none
 */
export function busyIn(value: unknown): BusyError | null {
	if (isBusy(value)) return value
	const parts = Array.isArray(value)
		? value
		: isRich(value) && value.kind === 'solutions'
			? value.items
			: isRich(value) && value.kind === 'interval'
				? [value.lo, value.hi]
				: []
	for (const part of parts) {
		const found = busyIn(part)
		if (found) return found
	}
	return null
}

/**
 * The error value an error cell's text stands for: a cell error read through Variables travels as text
 * (`#N/A No match`, see `cells-service.ts` `toResult`), and its code is read back here so `IFNA` and
 * `ERROR.TYPE` see what it was. Null for any other error text.
 */
export function cellErrorFromText(text: string): CellError | null {
	const code = cellErrorCodes.find((c) => text === c || text.startsWith(`${c} `))
	if (!code) return null
	const message = text.slice(code.length).trim()
	return message ? { error: code, message } : { error: code }
}

/** Whether a value is an error. */
export const isCellError = (value: unknown): value is CellError =>
	typeof value === 'object' && value !== null && typeof (value as CellError).error === 'string'

/** A new spreadsheet with one empty sheet. */
export function emptySpreadsheet(): Spreadsheet {
	return {
		header: { type: 'oxidian-sheet', version: 1 },
		sheets: [{ sheet: 's1', name: 'Sheet 1', order: 0 }],
		cells: [],
		names: [],
		charts: [],
		broken: []
	}
}
