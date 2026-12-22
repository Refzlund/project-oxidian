/*
	──────────────────────────────
	     What the grid can do
	──────────────────────────────
	The actions behind the keys, the right-click menu, the style bar and the command palette, each a
	plain function of the session: one place for each, so the menu and the key can't disagree.

	→ KEY: every change goes through `session.apply`, with the selection it leaves (so undo puts the
	  selection back too).
	→ NOTE: styling acts on the selection cut down to the cells in use (`targetRanges`): Ctrl+B on a
	  whole column bolds the column's cells that hold something.
*/

import { sheetPdfPaste, withPdfPart, withQuoteCell } from './pdf-parts'
import { formatCell, formatRange, maxCols, maxRows, parseSheetRangeReference, quoteSheetName, rangeOf, type CellPosition, type CellRange } from './address'
import { parseHtmlTableCells, parseMarkdownTable, parseTsv, toHtmlTable, toTsv, type CopiedCell } from './clipboard'
import { numberFormatCode } from './xlsx-styles'
import { copyCells, pasteCopied, type PasteMode } from './copy'
import { cellAt, clearRanges, mergeCells, mergesOf, overlaps, pasteBlock, restyleBorders, setBorders, setFormat, setFramePart, setFrozen, setHidden, setInputs, setSizes, setStyle, unmergeCells, type BlockCell, type ClearWhat } from './edit'
import { shiftFormula } from './engine/refs'
import { readLiteral, splitInput, type EmphasisMark } from './engine/input'
import { emphasisOf, emphasisTurnsOn, type Emphasis, keepingEmphasis, setEmphasis, toggleEmphasisInText, wrapInEmphasis } from './emphasis'
import { fillRange } from './fill'
import type { FillMode } from './fill-series'
import { showsFramePart, type BorderSide, type CellStyle, type CellValue, type NumberFormat, type SheetFramePart, type Spreadsheet } from './model'
import { moveCells } from './move'
import { formatCodeDecimals, withFormatCodeDecimals } from './format-code'
import { formatCellValue } from './number-format'
import { readTypedInput } from './engine/typed-maths'
import { isQuoteCell, quoteWords } from './quote-words'
import { isRich, type Rich } from '../math/value'
import { exactText } from '../math/value-text'
import { sameValue } from '../math/compare'
import { plainNumber } from '../math/coerce'
import { currentRange, selectCell, type Selection } from './selection'
import type { SheetSession } from './session.svelte'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines } from './structure'
import { addSheet, deleteSheet, duplicateSheet, moveSheet, nameProblem, renameSheetTo, setSheetColor, sortedSheets } from './tabs'
import { effectiveFormat } from './display'
import { createFilter, dataRegion, filterRange, keepRows, removeFilter, skipHiddenRows } from './filter'

/** The rows (or columns) the selection covers: the first one and how many. */
export function selectedLines(session: SheetSession, axis: 'row' | 'col'): { at: number; count: number } {
	const range = session.range
	const info = session.gridInfo()
	const end = Math.min(range.end[axis], (axis === 'row' ? info.rows : info.cols) - 1)
	return { at: range.start[axis], count: end - range.start[axis] + 1 }
}

/** Whether the current range is whole rows (from its header) or whole columns. */
export function wholeLines(session: SheetSession): 'row' | 'col' | null {
	const range = session.range
	const info = session.gridInfo()
	if (range.start.col === 0 && range.end.col >= info.cols - 1) return 'row'
	if (range.start.row === 0 && range.end.row >= info.rows - 1) return 'col'
	return null
}

/*
	──────────────────────────────
	       Rows and columns
	──────────────────────────────
*/

/** Inserts as many rows as are selected, above or below them. */
export function insertRows(session: SheetSession, where: 'above' | 'below') {
	const { at, count } = selectedLines(session, 'row')
	const index = where === 'above' ? at : at + count
	const { sheetId } = session
	const selection = shiftedSelection(session, 'row', where === 'above' ? count : 0)
	session.apply((s) => insertLines(s, sheetId, 'row', index, count), { selection })
}

/** Inserts as many columns as are selected, left or right of them. */
export function insertColumns(session: SheetSession, where: 'left' | 'right') {
	const { at, count } = selectedLines(session, 'col')
	const index = where === 'left' ? at : at + count
	const { sheetId } = session
	const selection = shiftedSelection(session, 'col', where === 'left' ? count : 0)
	session.apply((s) => insertLines(s, sheetId, 'col', index, count), { selection })
}

/** Deletes the selected rows or columns. */
export function deleteSelectedLines(session: SheetSession, axis: 'row' | 'col') {
	const { at, count } = selectedLines(session, axis)
	const { sheetId } = session
	session.apply((s) => deleteLines(s, sheetId, axis, at, count), { selection: selectCell(axis === 'row' ? { row: at, col: session.selection.active.col } : { row: session.selection.active.row, col: at }, session.gridInfo()) })
}

/** Moves the selected rows (or columns) one place up or down (left or right); references follow. */
export function moveSelectedLines(session: SheetSession, axis: 'row' | 'col', delta: -1 | 1) {
	const { at, count } = selectedLines(session, axis)
	if (at + delta < 0) return
	const { sheetId } = session
	const selection = shiftedSelection(session, axis, delta)
	session.apply((s) => moveLines(s, sheetId, axis, at, count, at + delta), { selection })
}

/** The selection moved along an axis (to follow inserted or moved lines). */
function shiftedSelection(session: SheetSession, axis: 'row' | 'col', by: number): Selection {
	const shift = (p: CellPosition) => ({ ...p, [axis]: Math.max(0, p[axis] + by) })
	const s = session.selection
	return { ranges: s.ranges.map((r) => ({ start: shift(r.start), end: shift(r.end) })), active: shift(s.active), focus: shift(s.focus) }
}

/** Hides the selected rows or columns. */
export function hideSelectedLines(session: SheetSession, axis: 'row' | 'col') {
	const { at, count } = selectedLines(session, axis)
	const { sheetId } = session
	session.apply((s) => setHidden(s, sheetId, axis, Array.from({ length: count }, (_, i) => at + i), true))
}

/** Hidden rows or columns inside or next to the selection (what "Show" brings back). */
export function hiddenNearSelection(session: SheetSession, axis: 'row' | 'col'): number[] {
	const hidden = (axis === 'row' ? session.sheet.hiddenRows : session.sheet.hiddenCols) ?? []
	const { at, count } = selectedLines(session, axis)
	return hidden.filter((i) => i >= at - 1 && i <= at + count)
}

/** Shows hidden rows or columns inside or next to the selection (all of them, with nothing near). */
export function showHiddenLines(session: SheetSession, axis: 'row' | 'col') {
	const near = hiddenNearSelection(session, axis)
	const all = (axis === 'row' ? session.sheet.hiddenRows : session.sheet.hiddenCols) ?? []
	const { sheetId } = session
	session.apply((s) => setHidden(s, sheetId, axis, near.length ? near : all, false))
}

/** Freezes the rows (or columns) up to and including the active cell's; 0 unfreezes. */
export function freeze(session: SheetSession, axis: 'row' | 'col', count: number) {
	const { sheetId } = session
	session.apply((s) => setFrozen(s, sheetId, axis === 'row' ? { rows: count } : { cols: count }))
}

/**
 * Hides a sheet's gridlines (or headings) when they show, shows them when hidden: View › Gridlines in Excel. Saved on
 * the sheet, so it travels with the file; an undo step like any other change to it.
 * @param sheetId - the tab's (its menu's), the shown one by default
 */
export function toggleFramePart(session: SheetSession, part: SheetFramePart, sheetId = session.sheetId) {
	const sheet = session.spreadsheet.sheets.find((s) => s.sheet === sheetId)
	if (!sheet) return
	const shown = showsFramePart(sheet, part)
	session.apply((s) => setFramePart(s, sheetId, part, !shown))
}

/** Hides a shown formula bar, shows a hidden one, on this device (`formula-bar.svelte.ts`); nothing where the host has none. */
export function toggleFormulaBar(session: SheetSession) {
	session.host.formulaBar?.toggle()
}

/** Column widths (or row heights) for the selected lines; undefined goes back to the default. */
export function resizeLines(session: SheetSession, axis: 'row' | 'col', indexes: readonly number[], size: number | undefined) {
	const { sheetId } = session
	session.apply((s) => setSizes(s, sheetId, axis, indexes, size))
}

/*
	──────────────────────────────
	          Cell contents
	──────────────────────────────
*/

/** Delete: clears what was typed in the selection (or styles too); rows the filter hides stay as they are, as in Sheets. */
export function clearSelection(session: SheetSession, what: ClearWhat = 'contents') {
	const { sheetId } = session
	const ranges = session.selection.ranges
	session.apply((s) => skippingFiltered(session, s, clearRanges(s, sheetId, ranges, what), ranges))
}

/**
 * A change kept out of the rows the filter hides, within the columns of the ranges it was made on, so
 * clearing or filling a filtered range leaves its hidden rows alone, as Sheets does.
 */
export function skippingFiltered(session: SheetSession, before: Spreadsheet, after: Spreadsheet, ranges: readonly CellRange[]): Spreadsheet {
	const hidden = session.filterHidden()
	if (!hidden.size || before === after) return after
	let next = after
	for (const range of ranges) next = keepRows(before, next, session.sheetId, hidden, { start: range.start.col, end: range.end.col })
	return next
}

/**
 * Bold, italic, strikethrough or highlight (written as Markdown, `toggleEmphasis`), or underline or wrap
 * (cell styles) on the selection. A Markdown look goes on unless every selected cell with input already
 * has it (in either form; with no input selected, unless the active cell has it: `emphasisTurnsOn`);
 * underline and wrap go on unless the active cell already has them, as in Sheets.
 */
export function toggleStyle(session: SheetSession, key: EmphasisMark | 'underline' | 'wrap') {
	if (key !== 'underline' && key !== 'wrap') return toggleEmphasis(session, key)
	const { row, col } = session.selection.active
	const on = !session.cellAt(row, col)?.style?.[key]
	setStyleOn(session, { [key]: on || undefined })
}

/**
 * A look written as Markdown (see `emphasis.ts`): while typing, round the selected text (or the whole
 * input); otherwise round every selected cell's input, taken off again when every one already shows it.
 */
export function toggleEmphasis(session: SheetSession, mark: EmphasisMark) {
	const editing = session.editing
	if (editing) {
		const next = toggleEmphasisInText({ text: editing.text, from: editing.caret, to: editing.caretEnd }, mark)
		session.updateEdit(next.text, next.from, next.to)
		return
	}
	const { sheetId } = session
	const ranges = session.targetRanges()
	const on = emphasisTurnsOn(session.spreadsheet, sheetId, ranges, session.selection.active, mark)
	session.apply((s) => setEmphasis(s, sheetId, ranges, mark, on))
}

/** Sets style fields on the selection (undefined removes one). */
export function setStyleOn(session: SheetSession, patch: Partial<CellStyle>) {
	const { sheetId } = session
	const ranges = session.targetRanges()
	session.apply((s) => setStyle(s, sheetId, ranges, patch))
}

/** Borders on the selection, as the border picker offers them, drawn with `side` (a thin default line when not given). */
export function setBordersOn(session: SheetSession, which: Parameters<typeof setBorders>[3], side?: BorderSide) {
	const { sheetId } = session
	const ranges = session.targetRanges()
	session.apply((s) => setBorders(s, sheetId, ranges, which, side))
}

/** The borders already on the selection redrawn with another line and colour (nothing happens where there are none). */
export function restyleBordersOn(session: SheetSession, side: BorderSide) {
	const { sheetId } = session
	const ranges = session.targetRanges()
	session.apply((s) => restyleBorders(s, sheetId, ranges, side))
}

/** A number format on the selection (undefined: automatic). */
export function setNumberFormat(session: SheetSession, format: NumberFormat | undefined) {
	const { sheetId } = session
	const ranges = session.targetRanges()
	session.apply((s) => setFormat(s, sheetId, ranges, format))
}

/** One more or one fewer decimal on the selection, starting from what each cell shows now. */
export function changeDecimals(session: SheetSession, delta: 1 | -1) {
	decimalsOn(session, (now) => now + delta)
}

/** A number of decimals on the selection (the number format picker's decimals): each cell keeps its kind of format. */
export function setDecimals(session: SheetSession, decimals: number) {
	decimalsOn(session, () => decimals)
}

/** Each selected cell's decimals changed by `next`, from what it shows now (see `withDecimals`). */
function decimalsOn(session: SheetSession, next: (now: number) => number) {
	const { sheetId } = session
	const ranges = session.targetRanges()
	session.apply((s) =>
		setFormat(s, sheetId, ranges, (current, at) => {
			// (A format with no `kind` is none: "More decimals" goes on from what the cell shows, not from settings it ignores.)
			const shown = current?.kind ? current : effectiveFormat(session.cellAt(at.row, at.col), (r, c) => session.cellAt(r, c))
			return withDecimals(shown, session.value(at.row, at.col), next)
		})
	)
}

/**
 * A cell's format with its decimals changed by `next`, from what it shows now: automatic and plain text
 * become numbers (decimals mean nothing to them), and the result stays within 0–10. A custom format
 * keeps its code with the decimals written into it (as Excel's buttons do); one showing no plain number
 * (a date, a fraction) is left as it is.
 *
 * @param shown - The format the cell shows its value with (its own, or the one its input implies).
 * @param value - The cell's value, for how many decimals automatic shows now.
 */
export function withDecimals(shown: NumberFormat | undefined, value: CellValue, next: (now: number) => number): NumberFormat {
	const clamp = (n: number) => Math.max(0, Math.min(10, n))
	if (shown?.kind === 'custom') {
		const code = String(shown.code ?? '')
		const now = formatCodeDecimals(code)
		return now === undefined ? shown : { ...shown, code: withFormatCodeDecimals(code, clamp(next(now))) }
	}
	const kind = shown?.kind && shown.kind !== 'automatic' && shown.kind !== 'text' ? shown.kind : 'number'
	const now = shown?.decimals ?? (kind === 'number' && typeof value === 'number' ? decimalsShown(value) : 2)
	return { ...(shown ?? {}), kind, decimals: clamp(next(now)) }
}

/** How many decimals the automatic format shows for a number. */
function decimalsShown(value: number): number {
	const text = String(Number(value.toPrecision(10)))
	const dot = text.indexOf('.')
	return dot === -1 || text.includes('e') ? 0 : text.length - dot - 1
}

/** Merges each selected range, or undoes the merges in it when it already is one. */
export function toggleMerge(session: SheetSession) {
	const { sheetId } = session
	const ranges = session.targetRanges()
	const merged = mergesOf(session.sheet).some((m) => ranges.some((r) => overlaps(m, r)))
	if (merged) session.apply((s) => unmergeCells(s, sheetId, ranges))
	else session.apply((s) => mergeCells(s, sheetId, ranges))
}

/** Whether the selection holds a merge. */
export function selectionHasMerge(session: SheetSession): boolean {
	return mergesOf(session.sheet).some((m) => session.selection.ranges.some((r) => overlaps(m, r)))
}

/** Sorts the selected range by the active cell's column (with a header row kept on top when asked). */
export function sortSelection(session: SheetSession, descending: boolean, header = false) {
	const range = session.targetRanges().at(-1)!
	sortBy(session, range, [{ col: session.selection.active.col, descending }], header)
}

/** Sorts a range of the tab shown by some columns (the first key first). */
export function sortBy(session: SheetSession, range: CellRange, keys: readonly { col: number; descending?: boolean }[], header: boolean) {
	const { sheetId } = session
	session.apply((s) => sortRange(s, sheetId, range, keys, header, (row, c) => session.value(row, c, sheetId)))
}

/*
	──────────────────────────────
	           Filters
	──────────────────────────────
*/

/**
 * "Create a filter": on the selected range, or, with one cell selected, on the block of data around it (as
 * Sheets does). Its first row is the header, where the filter buttons go.
 */
export function createFilterOnSelection(session: SheetSession) {
	const { sheetId } = session
	const range = session.targetRanges().at(-1)!
	const single = range.start.row === range.end.row && range.start.col === range.end.col
	const info = session.gridInfo()
	const area = single ? dataRegion(range.start, info.isEmpty, info) : range
	session.apply((s) => createFilter(s, sheetId, area))
}

/** "Remove filter": the tab's rows show again. */
export function removeFilterOnSheet(session: SheetSession) {
	const { sheetId } = session
	session.apply((s) => removeFilter(s, sheetId))
}

/** Whether the tab shown has a filter. */
export function hasFilter(session: SheetSession): boolean {
	return !!filterRange(session.sheet)
}

/** Ctrl/Cmd+D (down) and Ctrl/Cmd+R (right): the first row (column) of the selection copied over the rest. */
export function fillSelection(session: SheetSession, direction: 'down' | 'right') {
	const { sheetId } = session
	const range = session.targetRanges().at(-1)!
	const single = range.start.row === range.end.row && range.start.col === range.end.col
	// A single cell takes the one above (left of) it, as in Sheets.
	const source: CellRange = single
		? direction === 'down'
			? { start: { row: Math.max(0, range.start.row - 1), col: range.start.col }, end: { row: Math.max(0, range.start.row - 1), col: range.end.col } }
			: { start: { row: range.start.row, col: Math.max(0, range.start.col - 1) }, end: { row: range.end.row, col: Math.max(0, range.start.col - 1) } }
		: direction === 'down'
			? { start: range.start, end: { row: range.start.row, col: range.end.col } }
			: { start: range.start, end: { row: range.end.row, col: range.start.col } }
	const to: CellRange = single ? rangeOf(source.start, range.end) : range
	if (source.start.row === to.start.row && source.end.row === to.end.row && source.start.col === to.start.col && source.end.col === to.end.col) return
	session.apply((s) => skippingFiltered(session, s, fillRange(s, sheetId, source, to, { series: false }), [to]))
}

/**
 * The fill handle released: the current range filled out to `to`, and `to` selected. Rows the filter hides
 * aren't filled. Month and day names are read in the app's language first, and the user's own lists
 * (the "Custom fill lists" setting) continue too (`session.options.fill`).
 * @param mode - a Fill options choice (`fill-options.ts`); the guess when absent
 * @returns whether anything changed
 */
export function fillFromHandle(session: SheetSession, to: CellRange, mode?: FillMode): boolean {
	const { sheetId } = session
	const source = session.range
	const selection = { ...session.selection, ranges: [...session.selection.ranges.slice(0, -1), to] }
	const { lists, languages } = session.options.fill
	return session.apply((s) => skippingFiltered(session, s, fillRange(s, sheetId, source, to, { lists, languages, mode }), [to]), { selection })
}

/**
 * Ctrl/Cmd+Enter while typing: the typed input in every selected cell, formulas shifted from the edited cell
 * to each, in each cell's own emphasis.
 *
 * @param edited - whether the cell at `origin` was opened on its input (F2), so its text is written as it stands
 */
export function fillTyped(spreadsheet: Spreadsheet, sheetId: string, ranges: CellRange[], input: string, origin: CellPosition, edited = false): Spreadsheet {
	const entries: { row: number; col: number; input: string }[] = []
	// Each cell keeps its emphasis, as typing over it does; the cell whose input was edited keeps what was written.
	const written = (row: number, col: number, typed: string) =>
		edited && row === origin.row && col === origin.col ? typed : keepingEmphasis(cellAt(spreadsheet, sheetId, { row, col })?.input, typed)
	for (const range of ranges) {
		for (let row = range.start.row; row <= range.end.row && row < maxRows; row++) {
			for (let col = range.start.col; col <= range.end.col && col < maxCols; col++) entries.push({ row, col, input: written(row, col, shiftFormula(input, row - origin.row, col - origin.col)) })
			if (entries.length > 100_000) break
		}
	}
	return setInputs(spreadsheet, sheetId, entries)
}

/** Ctrl/Cmd+; (today's date) and Ctrl/Cmd+Shift+; (the time) typed into the active cell, as in Sheets. */
export function typeNow(session: SheetSession, time: boolean) {
	const now = new Date()
	const pad = (n: number) => String(n).padStart(2, '0')
	const text = time ? `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}` : `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
	const { sheetId } = session
	const { row, col } = session.selection.active
	session.apply((s) => setInputs(s, sheetId, [{ row, col, input: keepingEmphasis(cellAt(s, sheetId, { row, col })?.input, text) }]))
}

/*
	──────────────────────────────
	       Copy, cut and paste
	──────────────────────────────
*/

/**
 * Copies (or cuts) the current range: kept in the session for pasting here, and returned as the text and
 * HTML table Sheets and Excel read (what each cell shows). A copy leaves out the rows the filter hides,
 * as Sheets does; a cut moves the whole range.
 */
export function copySelection(session: SheetSession, cut: boolean): { text: string; html: string } {
	const range = session.targetRanges().at(-1)!
	const hidden = cut ? new Set<number>() : session.filterHidden()
	const shown: string[][] = []
	const looks: Emphasis[][] = []
	for (let row = range.start.row; row <= range.end.row; row++) {
		if (hidden.has(row)) continue
		const line: string[] = []
		const lineLooks: Emphasis[] = []
		for (let col = range.start.col; col <= range.end.col; col++) {
			line.push(copiedText(session, row, col))
			lineLooks.push(emphasisOf(session.cellAt(row, col)?.input))
		}
		shown.push(line)
		looks.push(lineLooks)
	}
	// The text keeps a cell's Markdown emphasis (`**5**`), so it pastes into a note as it looks; the HTML
	// says it with tags, which Sheets and Excel read as bold and the rest, and Obsidian turns back into Markdown.
	const text = toTsv(shown.map((line, r) => line.map((cell, c) => wrapInEmphasis(cell, looks[r][c]))))
	const copied = copyCells(session.spreadsheet, session.sheetId, range, mergesOf(session.sheet), (row, col) => valueInput(session, row, col))
	const cells = hidden.size ? skipHiddenRows(copied, hidden) : copied
	session.copied = { cells, text, cut }
	return { text, html: toHtmlTable(shown, looks, copiedLooks(session, range, hidden)) }
}

/**
 * A cell's text as a copy carries it: what it shows, but text read from another note that could fetch or run as
 * Markdown (`Workbook.readsOutsideText`) in a quote's stored form (`quoteWords`), so wherever it is pasted (a
 * note, another sheet) it is Markdown that shows it as written. Any other cell's text is copied as before.
 */
function copiedText(session: SheetSession, row: number, col: number): string {
	const shown = shownText(session, row, col)
	return session.workbook.readsOutsideText(session.sheetId, row, col) ? quoteWords(shown) : shown
}

/**
 * Each copied cell's merge, style, number, format code and whether it is a quote cell, row by row as `copySelection` copies them
 * (hidden rows left out), for the HTML a note reads its looks from (`toHtmlTable`).
 * → NOTE: a merge cut by the copied range spans only its part inside; its anchor is its top-left cell there.
 */
function copiedLooks(session: SheetSession, range: CellRange, hidden: ReadonlySet<number>): CopiedCell[][] {
	const rows: number[] = []
	for (let row = range.start.row; row <= range.end.row; row++) if (!hidden.has(row)) rows.push(row)
	const out: CopiedCell[][] = rows.map((row) => {
		const line: CopiedCell[] = []
		for (let col = range.start.col; col <= range.end.col; col++) {
			const cell = session.cellAt(row, col)
			const value = session.value(row, col)
			const code = numberFormatCode(cell?.format)
			line.push({
				...(cell?.style && Object.keys(cell.style).length ? { style: cell.style } : {}),
				...(typeof value === 'number' ? { value } : {}),
				...(code && cell?.format?.kind !== 'automatic' ? { code } : {}),
				...(isQuoteCell(cell) ? { quote: true as const } : {})
			})
		}
		return line
	})
	for (const merge of mergesOf(session.sheet)) {
		if (!overlaps(merge, range)) continue
		const top = Math.max(merge.start.row, range.start.row)
		const left = Math.max(merge.start.col, range.start.col)
		const right = Math.min(merge.end.col, range.end.col)
		const inside = rows.map((row, r) => ({ row, r })).filter(({ row }) => row >= top && row <= Math.min(merge.end.row, range.end.row))
		if (!inside.length) continue
		inside.forEach(({ r }, i) => {
			for (let col = left; col <= right; col++) {
				const c = col - range.start.col
				if (i === 0 && col === left) out[r][c] = { ...out[r][c], colspan: right - left + 1, rowspan: inside.length }
				else out[r][c] = { ...out[r][c], covered: true }
			}
		})
	}
	return out
}

/** The text a cell shows on the tab shown (its value in its number format). */
export function shownText(session: SheetSession, row: number, col: number): string {
	return session.shown(row, col)
}

/**
 * A cell's value written so it can be typed back (for pasting values only): text that would read as something
 * else gets a leading `'`. Text read from another note that could fetch or run as Markdown is written in a quote's
 * stored form first (`copiedText`), as a copy carries it.
 */
function valueInput(session: SheetSession, row: number, col: number): string {
	const read = session.value(row, col)
	if (read === null) return ''
	const value = typeof read === 'string' && session.workbook.readsOutsideText(session.sheetId, row, col) ? quoteWords(read) : read
	// (Read as typing reads it, typed maths included: `$\frac12$` kept as text would otherwise paste as 0.5.)
	if (typeof value === 'string') return value && (readTypedInput(value).value !== value || splitInput(value).kind !== 'literal') ? `'${value}` : value
	if (isRich(value)) return richInput(value)
	return formatCellValue(value, undefined, 'en-US')
}

/**
 * An exact or complex value written so it types back as itself (`1/3`, `3+4i`). When its exact text would
 * read as something else (`1/3` can read as 3 January), its plain number instead; with no plain number,
 * its shown text kept as text.
 */
function richInput(value: Rich): string {
	const exact = exactText(value)
	if (sameValue(readTypedInput(exact).value, value)) return exact
	const plain = plainNumber(value)
	return plain === null ? `'${formatCellValue(value, undefined, 'en-US')}` : formatCellValue(plain, undefined, 'en-US')
}

/** Line ends and a final line end don't count when comparing clipboard text with our own copy. */
export const sameClipboardText = (a: string, b: string) => a.replace(/\r\n?/g, '\n').replace(/\n$/, '') === b.replace(/\r\n?/g, '\n').replace(/\n$/, '')

/**
 * Pastes clipboard data at the selection: our own copy when the clipboard still holds it (formulas shift,
 * styles come along; a cut moves the cells once), else an HTML table (Sheets, Excel, web pages), a
 * Markdown table, or tab-separated text.
 *
 * @returns Where clipboard data from outside went (a block as big as it, at the selection's top-left
 *   cell), for offering to split pasted text into columns; null for a paste of cells copied here or of
 *   formatting only.
 */
export function pasteData(session: SheetSession, data: { text: string; html: string | null }, mode: PasteMode = 'all', parser?: DOMParser): CellRange | null {
	const { sheetId } = session
	const area = session.range
	const at = area.start
	const own = session.copied && sameClipboardText(session.copied.text, data.text) ? session.copied : null

	if (own?.cut && mode === 'all') {
		const height = own.cells.range.end.row - own.cells.range.start.row
		const width = own.cells.range.end.col - own.cells.range.start.col
		const target = { start: at, end: { row: at.row + height, col: at.col + width } }
		session.copied = null
		session.apply((s) => moveCells(s, own.cells.sheet, own.cells.range, sheetId, at), { selection: selectionOf(target) })
		return null
	}
	if (own) {
		const height = own.cells.range.end.row - own.cells.range.start.row
		const width = own.cells.range.end.col - own.cells.range.start.col
		const single = area.start.row === area.end.row && area.start.col === area.end.col
		const target = single ? { start: at, end: { row: at.row + height, col: at.col + width } } : area
		session.apply((s) => pasteCopied(s, own.cells, sheetId, at, mode, single ? undefined : area, copyThreadOf(session)), { selection: selectionOf(target), keepCopied: true })
		return null
	}

	// A PDF region or page embed floats as a PDF part; a quote callout or footnote with its source becomes a quote
	// cell. Pasted as values, a quote is its stored words alone (`quote-words.ts`): never the words as copied,
	// which a table writer would make live (`\<img` → `\\<img`).
	const pdf = mode === 'formats' ? null : sheetPdfPaste(data.text)
	if (pdf?.kind === 'quote' && mode === 'values') {
		session.apply((s) => setInputs(s, sheetId, [{ ...at, input: pdf.text }]), { selection: selectionOf({ start: at, end: at }) })
		return null
	}
	if (pdf && mode === 'all') {
		if (pdf.kind === 'part') session.apply((s) => withPdfPart(s, sheetId, at, pdf))
		else session.apply((s) => withQuoteCell(s, sheetId, at, pdf), { selection: selectionOf({ start: at, end: at }) })
		return null
	}

	const block = blockFromClipboard(data, mode, parser)
	if (!block.length) return null
	const height = block.length
	const width = Math.max(...block.map((row) => row.length))
	const single = area.start.row === area.end.row && area.start.col === area.end.col
	const target = single ? { start: at, end: { row: at.row + height - 1, col: at.col + width - 1 } } : area
	session.apply((s) => pasteBlock(s, sheetId, at, block, single ? undefined : area), { selection: selectionOf(target) })
	return mode === 'formats' ? null : { start: at, end: { row: at.row + height - 1, col: at.col + width - 1 } }
}

/** Clipboard data as cells: an HTML table with its looks, a Markdown table, or tab-separated text (text without tabs is one cell per line). */
export function blockFromClipboard(data: { text: string; html: string | null }, mode: PasteMode, parser?: DOMParser): BlockCell[][] {
	const looks = mode !== 'values'
	if (data.html) {
		const cells = parseHtmlTableCells(data.html, parser)
		if (cells?.length) return cells.map((row) => row.map((cell) => (looks ? { input: cell.text, style: cell.style ?? {} } : { input: cell.text })))
	}
	const table = parseMarkdownTable(data.text)
	if (table) return table.rows.map((row) => row.map((text, c) => (looks && table.align[c] ? { input: text, style: { align: table.align[c] } } : { input: text })))
	const rows = parseTsv(data.text)
	return rows.map((row) => row.map((text) => ({ input: text })))
}

/** What makes copied comments' new threads (`comment-host.ts`); absent where no comments are shown, so copies carry none. */
export function copyThreadOf(session: SheetSession): ((thread: string) => string | null) | undefined {
	const comments = session.host.comments
	return comments ? (thread) => comments.copyThread(thread) : undefined
}

/** A selection of a range, the active cell at its top left. */
function selectionOf(range: CellRange): Selection {
	return { ranges: [range], active: { ...range.start }, focus: { ...range.end } }
}

/** `![[Note#A1:C4]]` for the selection (`![[Note#'Sheet 2'!A1:C4]]` on another tab than the first). */
export function selectionEmbedLink(session: SheetSession): string | null {
	const range = session.targetRanges().at(-1)!
	const first = sortedSheets(session.spreadsheet)[0]
	const target = session.sheetId === first.sheet ? formatRange(range) : `${quoteSheetName(session.sheet.name)}!${formatRange(range)}`
	return session.host.embedLink?.(target) ?? null
}

/*
	──────────────────────────────
	             Tabs
	──────────────────────────────
*/

/** Adds a sheet after the last tab and shows it. */
export function addTab(session: SheetSession) {
	let added = ''
	session.apply((s) => {
		const result = addSheet(s)
		added = result.sheetId
		return result.spreadsheet
	})
	// (Typing, the selection stays on the cell typed in: Ctrl+Enter never fills its tab at the new one's A1.)
	if (added) session.showMadeSheet(added)
}

/** Renames a tab; a name that can't be used is refused with a notice. Links in other notes follow. */
export function renameTab(session: SheetSession, sheetId: string, name: string): boolean {
	const problem = nameProblem(session.spreadsheet, sheetId, name)
	if (problem) {
		session.host.notify(problem)
		return false
	}
	const from = session.spreadsheet.sheets.find((s) => s.sheet === sheetId)?.name
	const changed = session.apply((s) => renameSheetTo(s, sheetId, name))
	if (changed && from) session.host.sheetRenamed?.(from, name.trim())
	return true
}

/** Deletes a tab (never the last). */
export function deleteTab(session: SheetSession, sheetId: string) {
	if (session.spreadsheet.sheets.length <= 1) return
	session.apply((s) => deleteSheet(s, sheetId))
}

/** Copies a tab and shows the copy. */
export function duplicateTab(session: SheetSession, sheetId: string) {
	let copy = ''
	session.apply((s) => {
		const result = duplicateSheet(s, sheetId, undefined, copyThreadOf(session))
		copy = result.sheetId
		return result.spreadsheet
	})
	if (copy) session.showMadeSheet(copy)
}

/** Moves a tab to a place among the tabs. */
export function moveTab(session: SheetSession, sheetId: string, toIndex: number) {
	session.apply((s) => moveSheet(s, sheetId, toIndex))
}

/** Colours a tab (undefined removes the colour). */
export function colorTab(session: SheetSession, sheetId: string, color: string | undefined) {
	session.apply((s) => setSheetColor(s, sheetId, color))
}

/** The A1 text of the active cell, or of the range for a multi-cell selection (the name box). */
export function nameBoxText(session: SheetSession): string {
	const range = currentRange(session.selection)
	const single = range.start.row === range.end.row && range.start.col === range.end.col
	return single ? formatCell(session.selection.active) : formatRange(range)
}

/**
 * The name box: goes to a cell or range (`B5`, `A1:C9`, `'Sheet 2'!B5`) or a named range, and selects it.
 * Returns false when the text is none of those.
 */
export function goToName(session: SheetSession, text: string): boolean {
	const named = session.spreadsheet.names.find((n) => n.name.toLowerCase() === text.trim().toLowerCase())
	const target = parseSheetRangeReference(named ? named.range : text)
	if (!target) return false
	const sheets = sortedSheets(session.spreadsheet)
	const sheet = target.sheet === undefined ? (named ? sheets[0] : session.sheet) : sheets.find((s) => s.name.toLowerCase() === target.sheet!.toLowerCase())
	if (!sheet) return false
	session.commitEdit(null)
	session.showSheet(sheet.sheet)
	const range = target.range
	session.selection = { ranges: [range], active: { ...range.start }, focus: { ...range.end } }
	return true
}
