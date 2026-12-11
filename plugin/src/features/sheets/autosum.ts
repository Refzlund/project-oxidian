/*
	──────────────────────────────
	   AutoSum and sum suggestions
	──────────────────────────────
	AutoSum (Alt+=, the cell menu, the palette) writes `=SUM(…)` into the active cell with the numbers
	above it picked, or else those to its left, as Excel guesses; typing `=` under a column of numbers
	offers its SUM, AVERAGE and COUNT, as Google Sheets does.

	→ KEY: the guessed range is the run of NUMBERS right next to the cell: a blank or a text (a header)
	  ends it, and the column above wins over the row to the left, as in Excel.
	→ NOTE: AutoSum leaves the range picked, not typed: clicking or an arrow key replaces it, as picking
	  a cell into a formula does, and Enter keeps it.
*/

import { formatRange, type CellPosition, type CellRange } from './address'
import { rangeNumber } from './engine/values'
import type { CellValue } from './model'
import type { SheetSession } from './session.svelte'
import { selectionStats } from './stats'

/** A cell's value on the sheet being typed on. */
export type ValueReader = (row: number, col: number) => CellValue

/** How far the run of numbers is followed: a long column mustn't stall a key press. */
const reach = 100_000

/** Whether a value counts for a sum: a finite number (dates and times included, as in Excel), or a rich value SUM counts (`rangeNumber`). */
const isNumber = (value: CellValue) => {
	const number = rangeNumber(value)
	return number !== null && Number.isFinite(number)
}

/** The run of numbers directly above `at`, or null when the cell above holds none. */
export function numbersAbove(read: ValueReader, at: CellPosition): CellRange | null {
	let top = at.row
	while (top > 0 && at.row - top < reach && isNumber(read(top - 1, at.col))) top--
	return top === at.row ? null : { start: { row: top, col: at.col }, end: { row: at.row - 1, col: at.col } }
}

/** The run of numbers directly left of `at`, or null when the cell to the left holds none. */
function numbersLeft(read: ValueReader, at: CellPosition): CellRange | null {
	let left = at.col
	while (left > 0 && at.col - left < reach && isNumber(read(at.row, left - 1))) left--
	return left === at.col ? null : { start: { row: at.row, col: left }, end: { row: at.row, col: at.col - 1 } }
}

/** AutoSum's guess for a cell: the numbers above it, else those to its left, else null. */
export function sumRangeGuess(read: ValueReader, at: CellPosition): CellRange | null {
	return numbersAbove(read, at) ?? numbersLeft(read, at)
}

/**
 * What AutoSum types: `=SUM(B2:B9)` with the span of the range in it (to pick it), or `=SUM()` with the
 * caret between the brackets when there is nothing to guess.
 */
export function autoSumText(range: CellRange | null): { text: string; caret: number; picked: { start: number; end: number } | null } {
	if (!range) return { text: '=SUM()', caret: 5, picked: null }
	const reference = formatRange(range)
	return { text: `=SUM(${reference})`, caret: 5 + reference.length, picked: { start: 5, end: 5 + reference.length } }
}

/**
 * AutoSum on the active cell: starts typing `=SUM(…)` there with the guessed range picked (outlined,
 * and replaced by the next click or arrow), ready to change or to keep with Enter.
 */
export function autoSum(session: SheetSession) {
	if (session.editing) session.commitEdit(null)
	const at = session.selection.active
	const range = sumRangeGuess((row, col) => session.value(row, col), at)
	const typed = autoSumText(range)
	session.startEdit({ text: typed.text, caret: typed.caret })
	const editing = session.editing
	if (!editing || !range || !typed.picked) return
	session.editing = { ...editing, picked: typed.picked, point: { sheetId: session.sheetId, anchor: range.start, focus: range.end } }
}

/** A formula offered under a column of numbers: what it writes and what it gives now. */
export interface FormulaSuggestion {
	/** `SUM`, `AVERAGE` or `COUNT`. */
	name: string
	/** The whole input it writes: `=SUM(B2:B9)`. */
	text: string
	/** What it calculates to now. */
	value: number
}

/**
 * The SUM, AVERAGE and COUNT of the column of numbers above a cell, for the list under `=`: none unless
 * at least two numbers sit right above it (one number is no column).
 */
export function columnFormulas(read: ValueReader, at: CellPosition): FormulaSuggestion[] {
	const range = numbersAbove(read, at)
	if (!range || range.end.row - range.start.row < 1) return []
	const values: CellValue[] = []
	for (let row = range.start.row; row <= range.end.row; row++) values.push(read(row, at.col))
	const stats = selectionStats(values)
	const reference = formatRange(range)
	return [
		{ name: 'SUM', text: `=SUM(${reference})`, value: stats.sum },
		{ name: 'AVERAGE', text: `=AVERAGE(${reference})`, value: stats.average },
		{ name: 'COUNT', text: `=COUNT(${reference})`, value: stats.count }
	]
}
