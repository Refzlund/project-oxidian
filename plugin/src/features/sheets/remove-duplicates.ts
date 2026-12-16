/*
	──────────────────────────────
	       Remove duplicates
	──────────────────────────────
	Sheets' and Excel's "Remove duplicates": rows of a range whose chosen columns read the same as an
	earlier row's go, the first of each kept, and the rows left close up at the top of the range. Pure.

	→ KEY: rows match on what their cells SHOW, without regard to case (`Oslo` and `OSLO` match), as both
	  Sheets and Excel do. Excel also compares what is shown rather than what is stored (a date shown two
	  ways is two values); Sheets compares the value and looks past formatting. Shown text keeps this
	  predictable: two rows that look alike are alike.
	→ NOTE: the rows left move up as a sort moves them: with their styles, a formula's relative
	  references shifting with its row. Cells outside the range's columns stay put.
*/

import type { CellRange } from './address'
import type { Spreadsheet } from './model'
import { reorderRows } from './structure'

/** What "Remove duplicates" was asked. */
export interface DuplicateChoice {
	/** The range's first row names the columns: it is never removed and never matched. */
	header: boolean
	/** The sheet columns compared; a row is a duplicate when all of them match an earlier row's. */
	columns: readonly number[]
}

/** What removing duplicates did. */
export interface DuplicateOutcome {
	spreadsheet: Spreadsheet
	/** How many rows went. */
	removed: number
	/** How many data rows remain (the header not counted). */
	remaining: number
}

/**
 * The rows of a range that duplicate an earlier one (see the section note).
 *
 * @param shownAt - What a cell shows.
 * @returns The duplicate rows, in order.
 */
export function duplicateRows(range: CellRange, choice: DuplicateChoice, shownAt: (row: number, col: number) => string): number[] {
	const seen = new Set<string>()
	const duplicates: number[] = []
	for (let row = range.start.row + (choice.header ? 1 : 0); row <= range.end.row; row++) {
		// (A separator no cell text can hold keeps `a`+`bc` apart from `ab`+`c`.)
		const key = choice.columns.map((col) => shownAt(row, col).toLowerCase()).join('\u0000')
		if (seen.has(key)) duplicates.push(row)
		else seen.add(key)
	}
	return duplicates
}

/**
 * Removes the rows of a range that duplicate an earlier one (see the section note).
 *
 * @param shownAt - What a cell shows.
 * @returns The spreadsheet (the same one when nothing went), how many rows went and how many remain.
 */
export function removeDuplicateRows(spreadsheet: Spreadsheet, sheetId: string, range: CellRange, choice: DuplicateChoice, shownAt: (row: number, col: number) => string): DuplicateOutcome {
	const first = range.start.row + (choice.header ? 1 : 0)
	const total = Math.max(0, range.end.row - first + 1)
	if (!choice.columns.length) return { spreadsheet, removed: 0, remaining: total }
	const gone = new Set(duplicateRows(range, choice, shownAt))
	const remaining = total - gone.size
	if (!gone.size) return { spreadsheet, removed: 0, remaining }

	// Each row's new place (-1: it goes): the rows above it that went close up under it.
	const order: number[] = []
	let next = first
	for (let row = first; row <= range.end.row; row++) order.push(gone.has(row) ? -1 : next++)
	return { spreadsheet: reorderRows(spreadsheet, sheetId, first, [range.start.col, range.end.col], order), removed: gone.size, remaining }
}

/** "Removed 3 duplicate rows, 12 remain", the notice after removing duplicates. */
export function duplicatesNotice(outcome: Pick<DuplicateOutcome, 'removed' | 'remaining'>): string {
	const rows = (n: number) => `${n} duplicate row${n === 1 ? '' : 's'}`
	if (!outcome.removed) return `No duplicate rows found, ${outcome.remaining} remain.`
	return `Removed ${rows(outcome.removed)}, ${outcome.remaining} remain${outcome.remaining === 1 ? 's' : ''}.`
}
