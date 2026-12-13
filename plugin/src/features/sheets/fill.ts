/*
	──────────────────────────────
	        The fill handle
	──────────────────────────────
	Dragging a selection's corner, or Ctrl/Cmd+D and Ctrl/Cmd+R, fills cells from the selection, one column
	(filling down or up) or row (filling across) at a time. What each line continues is decided in
	`fill-series.ts`: numbers and dates follow their trend, month and day names, quarters, ordinals and the
	user's own lists wrap round, text ending in a number counts on, and anything else (formulas included) is
	copied over and over, formulas shifting their references as they would when copied (`shiftFormula`).

	Styles and number formats come along with each cell. Dragging back into the selection clears the
	cells left out, as in Sheets. The Fill options modes (`FillMode`) pick a series or how much of the look
	comes along; the Series dialog (`seriesDialog`) fills a range by a step the user types.

	→ NOTE: a series keeps the emphasis of the cell it repeats (bold `1, 2` → bold `3, 4`), as its style does.
	→ KEY: comments are never filled, as in Google Sheets, and a filled-over cell keeps its own: every
	  path here that writes a whole new line carries the target's `comments` across.
*/

import { formatCell, maxCols, maxRows, type CellPosition, type CellRange } from './address'
import { cellMap, clearRanges, positionsIn, updateCells } from './edit'
import { withContent } from './emphasis'
import { readLiteral, splitInput, unwrapEmphasis } from './engine/input'
import { shiftFormula } from './engine/refs'
import { shiftDate, writeDate, type DateUnit } from './fill-dates'
import type { ListOptions } from './fill-lists'
import { clean, numberWriter, seriesOf, type FillMode } from './fill-series'
import type { CellData, Spreadsheet } from './model'

/** How a fill writes: its mode, and the lists and languages names are read in. */
export interface FillOptions extends ListOptions {
	/** `false` copies even numbers and dates (Ctrl/Cmd+D, Ctrl/Cmd+R); the same as `mode: 'copy'`. */
	series?: boolean
	/** The Fill options choice; the guess (`series`) when absent. Wins over `series`. */
	mode?: FillMode
}

/**
 * Fills from `source` out to `to`, a range that starts or ends with the source and grows it in one
 * direction (down, up, right or left). A `to` inside the source clears the rest of the source.
 */
export function fillRange(spreadsheet: Spreadsheet, sheetId: string, source: CellRange, to: CellRange, options: FillOptions = {}): Spreadsheet {
	const vertical = to.end.row !== source.end.row || to.start.row !== source.start.row
	const shrunk = to.end.row <= source.end.row && to.start.row >= source.start.row && to.end.col <= source.end.col && to.start.col >= source.start.col
	if (shrunk) return clearOutside(spreadsheet, sheetId, source, to)

	const mode: FillMode = options.mode ?? (options.series === false ? 'copy' : 'series')
	const cells = cellMap(spreadsheet, sheetId)
	const cellOf = (at: CellPosition) => cells.get(formatCell(at))
	const lineCount = vertical ? source.end.col - source.start.col + 1 : source.end.row - source.start.row + 1
	const length = vertical ? source.end.row - source.start.row + 1 : source.end.col - source.start.col + 1
	const startAlong = vertical ? source.start.row : source.start.col
	const position = (line: number, along: number): CellPosition =>
		vertical ? { row: along, col: source.start.col + line } : { row: source.start.row + line, col: along }

	const plans: ((along: number, existing: CellData | undefined) => CellData | undefined)[] = []
	for (let line = 0; line < lineCount; line++) {
		const sources = Array.from({ length }, (_, k) => cellOf(position(line, startAlong + k)))
		const series = mode === 'copy' || mode === 'formatsOnly' ? null : seriesOf(sources, mode, options)
		plans.push((along, existing) => {
			const k = along - startAlong
			const j = ((k % length) + length) % length
			const from = sources[j]
			const target = position(line, along)
			const origin = position(line, startAlong + j)
			const shifted = () => from?.input && shiftFormula(from.input, target.row - origin.row, target.col - origin.col)
			const next: CellData = { sheet: sheetId, cell: formatCell(target) }
			if (existing?.comments) next.comments = existing.comments

			if (mode === 'formatsOnly') return withLook(existing, next, from)
			if (mode === 'withoutFormats') return withPlainMark(withValue(existing, next, series ? series(k) : contentOf(shifted() || '')), from)

			if (from?.style) next.style = from.style
			if (from?.format) next.format = from.format
			const input = series ? withContent(from?.input ?? '', series(k)) : shifted()
			if (input) next.input = input
			return withPlainMark(next, from)
		})
	}

	const added: CellRange = vertical
		? to.end.row > source.end.row
			? { start: { row: source.end.row + 1, col: source.start.col }, end: { row: to.end.row, col: source.end.col } }
			: { start: { row: to.start.row, col: source.start.col }, end: { row: source.start.row - 1, col: source.end.col } }
		: to.end.col > source.end.col
			? { start: { row: source.start.row, col: source.end.col + 1 }, end: { row: source.end.row, col: to.end.col } }
			: { start: { row: source.start.row, col: to.start.col }, end: { row: source.end.row, col: source.start.col - 1 } }

	return updateCells(spreadsheet, sheetId, positionsIn([added]), (existing, at) => {
		const line = vertical ? at.col - source.start.col : at.row - source.start.row
		return plans[line](vertical ? at.row : at.col, existing)
	})
}

/**
 * Formatting only: the target keeps what it holds, in the source's look (style, number format, and the
 * source's emphasis round the target's own content).
 */
function withLook(existing: CellData | undefined, next: CellData, from: CellData | undefined): CellData {
	const cell: CellData = { ...existing, ...next, style: from?.style, format: from?.format }
	const content = contentOf(existing?.input ?? '')
	cell.input = content ? withContent(from?.input ?? '', content) : undefined
	return cell
}

/** Without formatting: the source's content (no emphasis) in the target's own look, its emphasis included. */
function withValue(existing: CellData | undefined, next: CellData, content: string): CellData {
	const cell: CellData = { ...existing, ...next }
	cell.input = content ? withContent(existing?.input ?? '', content) : undefined
	return cell
}

/**
 * A filled cell marked as a PDF's words (`CellData.plain`) when the cell it was filled from is, and it holds
 * words; unmarked otherwise (a target's own mark goes with its own words).
 */
function withPlainMark(cell: CellData, from: CellData | undefined): CellData {
	if (from?.plain && cell.input) return { ...cell, plain: true }
	if (!cell.plain) return cell
	const { plain: _, ...rest } = cell
	return rest
}

/** What an input holds inside its emphasis (`**Q1**` → `Q1`). */
function contentOf(input: string): string {
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end)
}

/** Dragging back into the selection: the cells of `source` outside `to` are cleared, all but their comments. */
function clearOutside(spreadsheet: Spreadsheet, sheetId: string, source: CellRange, to: CellRange): Spreadsheet {
	const outside: CellRange[] = []
	if (to.end.row < source.end.row) outside.push({ start: { row: to.end.row + 1, col: source.start.col }, end: source.end })
	if (to.end.col < source.end.col) outside.push({ start: { row: source.start.row, col: to.end.col + 1 }, end: { row: to.end.row, col: source.end.col } })
	return outside.length ? clearRanges(spreadsheet, sheetId, outside, 'all', { keepComments: true }) : spreadsheet
}

/*
	──────────────────────────────
	       The Series dialog
	──────────────────────────────
	Excel's Home › Fill › Series: each line of a range starts from its first cell and steps by a typed value,
	added (linear), multiplied (growth) or in date units, until the range ends or the next value would pass
	the stop value. A lone cell with a stop value grows the series until the stop.

	→ GOTCHA: a stop the series never reaches (a typo, a step going the wrong way) would fill to the edge of
	  the sheet; a growing fill stops at `seriesCellLimit` cells instead.
*/

/** The Series dialog's choices. */
export interface SeriesSettings {
	/** Added each cell (linear), multiplied by (growth), or the date units moved (date; whole units for weekday/month/year). */
	step: number
	/** The last value written: one past it (in the direction the series moves) isn't. For dates, a serial number. */
	stop?: number
	type: 'linear' | 'growth' | 'date'
	/** Date type only; days when absent. */
	unit?: DateUnit
	/** Series in columns (`down`) or rows (`right`); when absent, down unless the range is wider than tall. */
	along?: 'down' | 'right'
}

/** The most cells one line of a series grows by to reach its stop value. */
export const seriesCellLimit = 100_000

/**
 * Fills `range` line by line from each line's first cell, by `settings` (see the section header). A line
 * whose first cell isn't a number (or a date, for the date type) is left alone; so is a growth line
 * starting from a date. Cells past the stop value stay as they were.
 */
export function seriesDialog(spreadsheet: Spreadsheet, sheetId: string, range: CellRange, settings: SeriesSettings): Spreadsheet {
	const rows = range.end.row - range.start.row + 1
	const cols = range.end.col - range.start.col + 1
	const down = (settings.along ?? (cols > rows ? 'right' : 'down')) === 'down'
	const cells = cellMap(spreadsheet, sheetId)
	const lineCount = down ? cols : rows
	const span = down ? rows : cols
	// One cell along with a stop value: the series grows until it reaches the stop (or the limit, or the sheet's edge).
	const grows = span === 1 && settings.stop !== undefined
	const room = Math.min(down ? maxRows - range.start.row : maxCols - range.start.col, seriesCellLimit + 1)

	const writes = new Map<string, { at: CellPosition; cell: CellData }>()
	for (let line = 0; line < lineCount; line++) {
		const at = (k: number): CellPosition =>
			down ? { row: range.start.row + k, col: range.start.col + line } : { row: range.start.row + line, col: range.start.col + k }
		const seed = cells.get(formatCell(at(0)))
		const series = dialogSeries(seed, settings)
		if (!seed || !series) continue
		const length = grows && series.moves ? room : span
		for (let k = 1; k < length; k++) {
			const value = series.value(k)
			if (series.past(value)) break
			const address = formatCell(at(k))
			const cell: CellData = { sheet: sheetId, cell: address, input: withContent(seed.input ?? '', series.write(value)) }
			const own = cells.get(address)?.comments
			if (own) cell.comments = own
			if (seed.style) cell.style = seed.style
			if (seed.format) cell.format = seed.format
			writes.set(address, { at: at(k), cell })
		}
	}
	if (!writes.size) return spreadsheet
	return updateCells(
		spreadsheet,
		sheetId,
		[...writes.values()].map((write) => write.at),
		(_cell, at) => writes.get(formatCell(at))?.cell
	)
}

/** A dialog series from one seed cell. */
interface DialogSeries {
	/** The value k cells on from the seed. */
	value: (k: number) => number
	/** Whether a value is past the stop value, in the direction the series moves. */
	past: (value: number) => boolean
	/** Whether the series moves at all (a step of 0, or growth by 1, doesn't, so it never grows to a stop). */
	moves: boolean
	/** A value written as typed input, the way the seed was typed (a date, `12%`, `$5`). */
	write: (value: number) => string
}

/** The series the dialog runs from a seed cell, or null when the seed isn't something it can step. */
function dialogSeries(seed: CellData | undefined, settings: SeriesSettings): DialogSeries | null {
	if (!seed?.input || splitInput(seed.input).kind !== 'literal') return null
	const literal = readLiteral(seed.input)
	if (typeof literal.value !== 'number') return null
	const start = literal.value
	const kind = literal.format?.kind
	const isDate = kind === 'date' || kind === 'datetime'
	const { step, stop, type } = settings
	// Date units need a date to move; a date has no growth. Linear steps a date by days, as Excel's does.
	if (type === 'date' && !isDate) return null
	if (type === 'growth' && isDate) return null

	const unit = settings.unit ?? 'day'
	const units = unit === 'day' ? step : Math.trunc(step)
	const value =
		type === 'date' ? (k: number) => clean(shiftDate(start, unit, units * k)) : type === 'growth' ? (k: number) => clean(start * step ** k) : (k: number) => clean(start + step * k)
	const write = isDate ? (v: number) => writeDate(v, kind === 'datetime') : numberWriter(contentOf(seed.input), kind)

	// The direction the series moves, read from its first step; a stop behind it is passed at once.
	const direction = Math.sign(value(1) - start)
	const past = (v: number) => stop !== undefined && direction !== 0 && (v - stop) * direction > 1e-9 * Math.max(1, Math.abs(stop))
	return { value, past, moves: direction !== 0, write }
}
