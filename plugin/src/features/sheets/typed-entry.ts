/*
	──────────────────────────────
	   Saving what was typed
	──────────────────────────────
	What saving a typed cell does beyond writing its input: what was typed may be read as a date or a
	fraction (`enteredInput`), and a row typed right under a list takes the list's look and its repeated
	formulas (Excel's "extend data range formats and formulas"). Pure; `session.svelte.ts` calls both
	when typing is saved.
*/

import { formatCell, inRange, parseCell, type CellPosition, type CellRange } from './address'
import { cellMap, setFormat, setInput, setInputs, updateCells } from './edit'
import { dateParts, dateWordOffset, daysInMonth, serialFromLocal } from './engine/dates'
import { splitInput, unwrapEmphasis } from './engine/input'
import { shiftFormula } from './engine/refs'
import { emphasisLayers, emphasisOf, keepingEmphasis, wrapInEmphasis, type Emphasis } from './emphasis'
import { formulaKey, isPlainFormula } from './formula-consistency'
import type { CellData, CellStyle, NumberFormat, Spreadsheet } from './model'

/*
	──────────────────────────────
	    Read when typed, not when loaded
	──────────────────────────────
	Some typing means a number or a date only at the moment it is typed: a date word (`@today`, `@i går`),
	a day and month without a year (`10/12`) and a fraction (`1 1/2`). The literal reader
	(`engine/literal.ts`) leaves all of them as text, because it reads every saved cell again on each
	load, where yesterday's text "@today" or "8/10" (a score) must not change. So they are turned into
	what they mean here, once, when the typing is saved: the date written ISO (`2026-12-10`), the
	fraction as its number with a fraction format on the cell.
	→ KEY: only what the user typed in this edit is read. A cell opened and saved unchanged (F2, Enter),
	  and an AutoComplete entry taken from the column, are saved as they are.
	→ KEY: Excel's rule for `a/b`: a valid day and month is a date in the current year, so a bare `1/2`
	  is a date, never a half. Read day first like `dates.ts` (`10/12` is 10 December; month first only
	  when day first can't be a date, `12/25`), so `1/2` is 1 February, where US Excel says 2 January.
	  A fraction needs its whole part: `0 1/2`, `1 1/2`.
*/

/** What a save has to work with: the editor's text, what it opened on, and an AutoComplete shown in it. */
export interface TypedEdit {
	text: string
	/** The cell's text the editor opened on (F2, a double-click); null when typing replaced the cell. */
	original: string | null
	/** The AutoComplete shown: the editor's text with it, and the column entry's input as stored (`'0045`, `**Apple**`). */
	completion?: { text: string; entry: string } | null
}

/** The input to save, and a number format the cell takes with it (a typed fraction's). */
export interface Entered {
	text: string
	format?: NumberFormat
}

/** `1/2`, `10/12`: a day and month (or month and day) with no year. */
const dayMonthPattern = /^(\d{1,2})\/(\d{1,2})$/
/** `1 1/2`, `-0 3/4`: a whole number, a space and a proper fraction (a denominator of up to three digits). */
const fractionPattern = /^([-+])?(\d+)\s+(\d+)\/(\d{1,3})$/

/**
 * What the editor holds, as typed: the AutoComplete entry's input when its completion is still what the
 * editor shows (`'0045`, `**Apple**`, exactly as stored in the column), else the editor's text.
 */
export function typedText(edit: TypedEdit): string {
	return completionShown(edit) ? edit.completion!.entry : edit.text
}

/** Whether the editor still shows the AutoComplete put in it (the text has not changed since). */
function completionShown(edit: TypedEdit): boolean {
	return !!edit.completion && edit.text === edit.completion.text
}

/**
 * The input to save for an edit: the AutoComplete entry's input when its completion is still what the
 * editor shows (never read further, `typedText`); the text as it is when nothing was changed, or
 * the cell is formatted as text; else what was typed read once (see the section note): a date word or
 * a day and month becomes the date written ISO, a whole number and fraction its number, with a fraction
 * format when the cell has no format of its own.
 *
 * @param format - The cell's own number format, if any.
 * @param now - The moment of saving, read in the device's local time (today, and the current year).
 * @example enteredInput({ text: '1 1/2', original: null }, undefined) // { text: '1.5', format: { kind: 'custom', code: '# ?/?' } }
 */
export function enteredInput(edit: TypedEdit, format: NumberFormat | undefined, now: Date = new Date()): Entered {
	if (completionShown(edit)) return { text: typedText(edit) }
	const text = edit.text
	if (text === edit.original || format?.kind === 'text') return { text }
	const today = Math.floor(serialFromLocal(now))

	const offset = dateWordOffset(text)
	if (offset !== null) return { text: isoDate(today + offset) }

	const dayMonth = dayMonthPattern.exec(text.trim())
	if (dayMonth) {
		const { year } = dateParts(today)
		const a = Number(dayMonth[1])
		const b = Number(dayMonth[2])
		const date = validDate(year, b, a) ?? validDate(year, a, b)
		return { text: date ?? text }
	}

	const fraction = fractionPattern.exec(text.trim())
	if (fraction && Number(fraction[3]) < Number(fraction[4])) {
		const whole = Number(fraction[2]) + Number(fraction[3]) / Number(fraction[4])
		const value = fraction[1] === '-' && whole !== 0 ? -whole : whole
		const slots = '?'.repeat(fraction[4].length)
		return format ? { text: String(value) } : { text: String(value), format: { kind: 'custom', code: `# ${slots}/${slots}` } }
	}
	return { text }
}

/** A real calendar date (no rolling over) written ISO, or null for `31/2` and the like. Month 1 = January. */
function validDate(year: number, month: number, day: number): string | null {
	if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null
	return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** An input without the emphasis round it (`**1.5**` → `1.5`), as Ctrl+Enter wrote it inside a bold cell. */
function unwrapped(input: string | undefined): string | undefined {
	if (input === undefined) return undefined
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end)
}

/** A serial's date written ISO (`2026-12-11`), which the literal reader reads back as a date. */
function isoDate(serial: number): string {
	const { year, month, day } = dateParts(serial)
	return validDate(year, month, day) as string
}

/**
 * Ctrl/Cmd+Enter: what was typed goes into every selected cell through `write` (the fill, which shifts a
 * formula to each), read once as `enteredInput` reads it, except that a target formatted as text keeps
 * it as typed (`typedText`), and a typed fraction's format goes on each target written that has no
 * format of its own.
 *
 * @param write - Writes an input into every selected cell.
 * @param now - As for `enteredInput`.
 */
export function typeIntoSelection(spreadsheet: Spreadsheet, sheetId: string, ranges: readonly CellRange[], edit: TypedEdit, write: (spreadsheet: Spreadsheet, input: string) => Spreadsheet, now: Date = new Date()): Spreadsheet {
	const asTyped = typedText(edit)
	const entered = enteredInput(edit, undefined, now)
	const written = write(spreadsheet, entered.text)
	if (entered.text === asTyped && !entered.format) return written

	// Only a cell line already there can carry a format: look among those, never walk whole-column ranges.
	const inSelection = (cell: CellData) => cell.sheet === sheetId && ranges.some((range) => inRange(range, parseCell(cell.cell) ?? { row: -1, col: -1 }))
	const textCells = spreadsheet.cells.filter((cell) => inSelection(cell) && cell.format?.kind === 'text')
	let next = setInputs(written, sheetId, textCells.map((cell) => ({ ...parseCell(cell.cell)!, input: keepingEmphasis(cell.input, asTyped) })))
	const format = entered.format
	if (format) {
		const unformatted = next.cells.filter((cell) => inSelection(cell) && unwrapped(cell.input) === entered.text && !cell.format).map((cell) => parseCell(cell.cell)!)
		next = setFormat(next, sheetId, unformatted.map((at) => ({ start: at, end: at })), format)
	}
	return next
}

/*
	──────────────────────────────
	       Extending a list
	──────────────────────────────
	Applies when a value (not a formula: that is a total) is typed into a blank cell of the row right
	under a list of at least three rows. The list's columns are the run of filled cells in the row
	above around the typed column.
	→ KEY: only blank cells change, and only what the last three rows SHARE is copied: a style, format
	  or emphasis (`**…**`, what Ctrl+B writes) all three cells of a column have, and a formula all
	  three hold once shifted (`=B2*C2`, `=B3*C3`, `=B4*C4` fills `=B5*C5`). One look or formula that
	  differs is no pattern.
	→ NOTE: Excel asks for 3 of the last 5 rows; three in a row is stricter and never surprising.
*/

/** How many rows above a list must have, and how many must share a look or formula, to be extended. */
const listRows = 3

/** What a cell of the new row gets from the rows above it. */
export interface RowExtension {
	at: CellPosition
	/** The formula filled in (never for the typed cell). */
	input?: string
	/** The style its column shares above, for a cell with none of its own. */
	style?: CellStyle
	/** The number format its column shares above, for a cell with none of its own. */
	format?: NumberFormat
	/** The emphasis the typed value is wrapped in (typed cell only), when its column shares one above. */
	emphasis?: Emphasis
}

/** A cell line by position, on the sheet being typed on. */
export type CellReader = (row: number, col: number) => CellData | undefined

/** Whether a cell holds typed input. */
const filled = (cell: CellData | undefined) => !!cell?.input

/** The value all of some cells have for a field (compared as JSON), or undefined when one differs or none has it. */
function shared<T>(values: readonly (T | undefined)[]): T | undefined {
	const first = values[0]
	if (first === undefined) return undefined
	const key = JSON.stringify(first)
	return values.every((value) => value !== undefined && JSON.stringify(value) === key) ? first : undefined
}

/**
 * What the new row of a list gets when a value is typed at `at`, which was blank: the typed cell the
 * look its column shares above, and each other blank cell of the list a formula its column repeats in
 * the last three rows (with that column's shared look). Empty when `at` isn't right under a list.
 *
 * @param read - The cells as they were BEFORE the typing.
 * @param cols - The grid's column count, where the list's columns stop at the latest.
 */
export function listExtension(read: CellReader, at: CellPosition, cols: number): RowExtension[] {
	const above = at.row - 1
	if (at.row < listRows || filled(read(at.row, at.col)) || !filled(read(above, at.col))) return []

	let first = at.col
	while (first > 0 && filled(read(above, first - 1))) first--
	let last = at.col
	while (last < cols - 1 && filled(read(above, last + 1))) last++

	const rowFilled = (row: number) => {
		for (let col = first; col <= last; col++) if (filled(read(row, col))) return true
		return false
	}
	for (let row = above; row > above - listRows; row--) if (row < 0 || !rowFilled(row)) return []

	const out: RowExtension[] = []
	for (let col = first; col <= last; col++) {
		const cellsAbove = Array.from({ length: listRows }, (_, i) => read(above - i, col))
		const look = { style: shared(cellsAbove.map((cell) => cell?.style)), format: shared(cellsAbove.map((cell) => cell?.format)) }
		const own = read(at.row, col)
		const style = own?.style ? undefined : look.style
		const format = own?.format ? undefined : look.format
		if (col === at.col) {
			// (No emphasis reads as `{}`, which every cell would share: count only a real one.)
			const emphasis = shared(cellsAbove.map((cell) => emphasisOrNone(cell?.input)))
			if (style || format || emphasis) out.push({ at: { row: at.row, col }, style, format, ...(emphasis ? { emphasis } : {}) })
			continue
		}
		if (filled(own)) continue
		const input = repeatedFormula(cellsAbove.map((cell) => cell?.input))
		if (input !== null) out.push({ at: { row: at.row, col }, input, style, format })
	}
	return out
}

/**
 * The formula the next row takes when the last rows of a column hold the same formula once shifted
 * (nearest row first in `inputs`), or null when they don't.
 */
function repeatedFormula(inputs: readonly (string | undefined)[]): string | null {
	if (!inputs.every(isPlainFormula)) return null
	// (Compared as formulas, `formula-consistency.ts`: emphasis, case and spaces outside strings don't count.)
	const next = inputs.map((input, i) => formulaKey(shiftFormula(input as string, i + 1, 0)))
	if (next.some((formula) => formula !== next[0] || formula.includes('#REF!'))) return null
	return shiftFormula(inputs[0] as string, 1, 0)
}

/** The emphasis round an input, or undefined when it has none. */
function emphasisOrNone(input: string | undefined): Emphasis | undefined {
	const emphasis = emphasisOf(input)
	return emphasisLayers(emphasis).length ? emphasis : undefined
}

/**
 * Saves typing into a cell and, when it was blank, sits right under a list and the typing is a value
 * (not a formula), extends the list onto its row (`listExtension`), the typed value wrapped in the
 * emphasis its column shares: one change, so one undo takes it all back.
 *
 * @param format - A number format the typing brings (`enteredInput`'s fraction format), set on the cell.
 */
export function typeIntoList(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition, input: string, cols: number, format?: NumberFormat): Spreadsheet {
	// (A typed fraction's format goes on the cell itself, before the list is asked: the cell then has a format of its own.)
	if (format) spreadsheet = setFormat(spreadsheet, sheetId, [{ start: at, end: at }], format)
	// A value, not a formula: a `=SUM(…)` typed under a list is its total, not a new row of it.
	if (!input || splitInput(input).kind !== 'literal') return setInput(spreadsheet, sheetId, at, input)
	const before = cellMap(spreadsheet, sheetId)
	const extension = listExtension((row, col) => (row < 0 ? undefined : before.get(formatCell({ row, col }))), at, cols)
	const emphasis = extension.find((entry) => entry.at.row === at.row && entry.at.col === at.col)?.emphasis
	// (Emphasis typed by hand wins over the list's.)
	const written = emphasis && !emphasisOrNone(input) ? wrapInEmphasis(input, emphasis) : input
	const typed = setInput(spreadsheet, sheetId, at, written)
	if (!extension.length) return typed
	const byAddress = new Map(extension.map((entry) => [formatCell(entry.at), entry]))
	return updateCells(
		typed,
		sheetId,
		extension.map((entry) => entry.at),
		(cell, position) => {
			const entry = byAddress.get(formatCell(position))!
			const next: CellData = { ...(cell ?? { sheet: sheetId, cell: formatCell(position) }) }
			if (entry.input !== undefined) next.input = entry.input
			if (entry.style) next.style = { ...entry.style }
			if (entry.format) next.format = { ...entry.format }
			return next
		}
	)
}
