/*
	──────────────────────────────
	        Fill options
	──────────────────────────────
	After a drag of the fill handle, a small button at the bottom-right of the filled range offers other
	ways the same drag could have filled (Excel's Auto Fill Options): Copy cells, Fill series, Formatting
	only, Without formatting, Days / Weekdays / Months / Years for dates, Linear / Growth for numbers, and
	Flash Fill. Choosing one fills again from the spreadsheet as it was before the drag, as one undo step.

	→ KEY: an option only changes the fill while nothing else has changed since (the spreadsheet is still the
	  one the fill made); the button goes away otherwise. The new fill takes the old one's place in the
	  history: undo goes back to before the drag, never to the first guess.
*/

import { formatCell, type CellRange } from './address'
import { fillFromHandle } from './commands'
import { cellMap } from './edit'
import { readLiteral, splitInput } from './engine/input'
import { fillRange } from './fill'
import type { FillMode } from './fill-series'
import { flashFillColumn } from './flash-fill-command'
import type { Spreadsheet } from './model'
import type { SheetSession } from './session.svelte'

/** A drag of the fill handle, while its options can still change it. */
export interface DragFill {
	sheetId: string
	/** The range dragged from, and the range it was filled out to. */
	source: CellRange
	to: CellRange
	/** The spreadsheet the fill made; the options apply while it is still the one shown. */
	after: Spreadsheet
	/** How it was filled: the guess, or the option chosen since. */
	mode: FillMode | 'flash'
}

/** One choice of the options menu. */
export interface FillChoice {
	mode: FillMode | 'flash'
	title: string
}

/** What each choice is called in the menu. */
const choiceTitles: Record<FillMode | 'flash', string> = {
	copy: 'Copy cells',
	series: 'Fill series',
	formatsOnly: 'Formatting only',
	withoutFormats: 'Without formatting',
	days: 'Fill days',
	weekdays: 'Fill weekdays',
	months: 'Fill months',
	years: 'Fill years',
	linear: 'Linear trend',
	growth: 'Growth trend',
	flash: 'Flash Fill'
}

/** What the source's filled cells hold, for which options fit. */
type SourceKind = 'dates' | 'numbers' | 'other'

/** Whether a source holds only dates, only numbers (dates aside), or anything else, by its cells' typed inputs. */
export function sourceKind(spreadsheet: Spreadsheet, sheetId: string, source: CellRange): SourceKind {
	const cells = cellMap(spreadsheet, sheetId)
	let kind: SourceKind | null = null
	for (let row = source.start.row; row <= source.end.row; row++) {
		for (let col = source.start.col; col <= source.end.col; col++) {
			const input = cells.get(formatCell({ row, col }))?.input
			if (!input) continue
			if (splitInput(input).kind !== 'literal') return 'other'
			const literal = readLiteral(input)
			const format = literal.format?.kind
			const here: SourceKind = typeof literal.value !== 'number' ? 'other' : format === 'date' || format === 'datetime' ? 'dates' : 'numbers'
			if (kind && kind !== here) return 'other'
			kind = here
		}
	}
	return kind ?? 'other'
}

/**
 * The options that fit a drag: always Copy cells, Fill series, Formatting only and Without formatting;
 * Days, Weekdays, Months and Years when the source holds dates; Linear and Growth when it holds numbers;
 * and Flash Fill for a drag down one column.
 */
export function fillChoices(spreadsheet: Spreadsheet, fill: Pick<DragFill, 'sheetId' | 'source' | 'to'>): FillChoice[] {
	const modes: (FillMode | 'flash')[] = ['copy', 'series', 'formatsOnly', 'withoutFormats']
	const kind = sourceKind(spreadsheet, fill.sheetId, fill.source)
	if (kind === 'dates') modes.push('days', 'weekdays', 'months', 'years')
	if (kind === 'numbers') modes.push('linear', 'growth')
	const oneColumnDown = fill.source.start.col === fill.source.end.col && fill.to.start.col === fill.to.end.col && fill.to.end.row > fill.source.end.row
	if (oneColumnDown) modes.push('flash')
	return modes.map((mode) => ({ mode, title: choiceTitles[mode] }))
}

/**
 * The fill handle released: fills (`fillFromHandle`) and returns the drag, for its options; null when
 * nothing changed. Its mode says what the guess did: `copy` when it copied (a lone number, text that
 * doesn't count on), else `series`.
 */
export function dragFill(session: SheetSession, to: CellRange): DragFill | null {
	const source = session.range
	const { sheetId } = session
	const before = session.spreadsheet
	if (!fillFromHandle(session, to)) return null
	const { lists, languages } = session.options.fill
	const mode = sameIn(fillRange(before, sheetId, source, to, { lists, languages }), fillRange(before, sheetId, source, to, { mode: 'copy' }), sheetId, to) ? 'copy' : 'series'
	return { sheetId, source, to, after: session.spreadsheet, mode }
}

/** Whether two spreadsheets hold the same cells in `range` of a tab. */
function sameIn(a: Spreadsheet, b: Spreadsheet, sheetId: string, range: CellRange): boolean {
	const cellsA = cellMap(a, sheetId)
	const cellsB = cellMap(b, sheetId)
	for (let row = range.start.row; row <= range.end.row; row++) {
		for (let col = range.start.col; col <= range.end.col; col++) {
			const address = formatCell({ row, col })
			if (JSON.stringify(cellsA.get(address) ?? null) !== JSON.stringify(cellsB.get(address) ?? null)) return false
		}
	}
	return true
}

/**
 * The fill mode an option runs: Fill series on numbers one cell long steps them by 1 (`linear`), as Excel's
 * does, where the guess copies a lone number.
 */
export function modeFor(spreadsheet: Spreadsheet, fill: Pick<DragFill, 'sheetId' | 'source' | 'to'>, mode: FillMode): FillMode {
	if (mode !== 'series' || sourceKind(spreadsheet, fill.sheetId, fill.source) !== 'numbers') return mode
	const vertical = fill.to.start.row !== fill.source.start.row || fill.to.end.row !== fill.source.end.row
	const length = vertical ? fill.source.end.row - fill.source.start.row + 1 : fill.source.end.col - fill.source.start.col + 1
	return length === 1 ? 'linear' : mode
}

/** Whether a drag's options still apply: nothing has changed since it filled, and its tab is shown. */
export function canRefill(session: SheetSession, fill: DragFill): boolean {
	return session.spreadsheet === fill.after && session.sheetId === fill.sheetId && !session.editing
}

/**
 * Fills a drag again another way (an options choice), from the spreadsheet as it was before the drag: the
 * drag is undone and made again, so the history holds one step for it. A choice that changes nothing there
 * (Flash Fill finding no pattern) puts the drag back; one that fills the cells as they already were (Fill
 * series on text that doesn't count on) says so. Returns the drag as it now
 * stands (to keep offering the options), or null when it no longer applies.
 */
export function refill(session: SheetSession, fill: DragFill, mode: FillMode | 'flash'): DragFill | null {
	if (!canRefill(session, fill)) return null
	if (mode === fill.mode) return fill
	session.undo()
	// (The undo put back the selection the drag started from, so the drag's source is the current range again.)
	const changed =
		mode === 'flash'
			? flashFillColumn(session, fill.source.start, { from: fill.source.end.row + 1, to: fill.to.end.row })
			: fillFromHandle(session, fill.to, modeFor(session.spreadsheet, fill, mode))
	// (Nothing recorded: redo brings the drag back as it was. Flash Fill has said why itself.)
	if (!changed) session.redo()
	const unchanged = !changed || sameIn(session.spreadsheet, fill.after, fill.sheetId, fill.to)
	if (unchanged && mode !== 'flash') session.host.notify(`Fill options: “${choiceTitles[mode]}” leaves these cells as they were.`)
	if (!changed) return fill
	if (mode === 'flash') session.selection = { ...session.selection, ranges: [...session.selection.ranges.slice(0, -1), fill.to] }
	return { ...fill, after: session.spreadsheet, mode }
}
