/*
	──────────────────────────────
	   The record a draft belongs to
	──────────────────────────────
	The backstop under `line-shift.ts`: what the cell being typed in sat among (the other cells of its row and
	of its column) when changes from elsewhere started arriving, and whether the cell a draft is about to be
	written to still sits among the same. `SheetSession.commitEdit` writes only then. Pure.

	→ KEY: compared as contents only, in any order (`cellContent`), so the record is recognised wherever a
	  sort, a move or an insertion put it, and a few of its cells changed by someone else meanwhile don't make
	  it another: at least half of what it held must still be there (or, held nothing, still nothing).
*/

import { parseCell, type CellPosition } from './address'
import { cellContent } from './line-shift'
import type { Spreadsheet } from './model'

/** What a cell sits among: the contents of the other cells of its row, and of its column. */
export interface EditRecord {
	/** The other cells of its row (`cellContent`), in no order. */
	row: string[]
	/** The other cells of its column, in no order. */
	col: string[]
}

/**
 * @description What the cell at `at` sits among in `spreadsheet`.
 * @param sheetId - the cell's sheet
 * @param at - the cell (itself left out)
 */
export function recordAt(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition): EditRecord {
	const record: EditRecord = { row: [], col: [] }
	for (const cell of spreadsheet.cells) {
		if (cell.sheet !== sheetId) continue
		const place = parseCell(cell.cell)
		if (!place || (place.row === at.row) === (place.col === at.col)) continue
		const content = cellContent(cell)
		if (content !== null) (place.row === at.row ? record.row : record.col).push(content)
	}
	return record
}

/** Whether `now` still holds at least half of `was` (each item once), or nothing when `was` held nothing. */
function holdsHalfOf(was: readonly string[], now: readonly string[]): boolean {
	if (!was.length) return !now.length
	const left = new Map<string, number>()
	for (const item of now) left.set(item, (left.get(item) ?? 0) + 1)
	let kept = 0
	for (const item of was) {
		const count = left.get(item) ?? 0
		if (!count) continue
		left.set(item, count - 1)
		kept++
	}
	return kept * 2 >= was.length
}

/**
 * @description Whether a cell (as `recordAt` reads it now) still belongs to the record a draft was typed for:
 * its row holds at least half of what the record's row held, and its column of what the record's column held.
 * @param was - the record as the edit's cell had it
 * @param now - what the cell about to be written sits among now
 */
export function sameRecord(was: EditRecord, now: EditRecord): boolean {
	return holdsHalfOf(was.row, now.row) && holdsHalfOf(was.col, now.col)
}
