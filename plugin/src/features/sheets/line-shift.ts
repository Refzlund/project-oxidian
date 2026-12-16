/*
	──────────────────────────────
	  Lines moved by someone else
	──────────────────────────────
	Whether the cell being typed in (and the selection) is still its own cell after another device's change
	arrived (`SheetSession.load`), judged once per arrival, previous version against next, chained across
	arrivals from wherever the last one left it. The change arrives as a whole spreadsheet (the note's text read
	again and merged, `SheetView.#takeIn`), never as an operation, so it is judged from positions alone: no
	alignment, no guess at what was done.

	→ KEY: the invariant. A draft is written only at a cell this is CERTAIN is its own; in every other case the
	  edit ends, a notice shows what was typed, and nothing is written. Losing a draft visibly is acceptable;
	  writing it onto another record never is.
	→ KEY: rule v3, for the cell (r, c), on INPUTS only (style, number formats and comments never decide; references
	  in formulas are blanked, as inserting lines rewrites them). rowSig(i) is row i's column → input, leaving out
	  column c; colSig(j) is column j's row → input, leaving out row r. "Unchanged" compares the same index before
	  and after. The counts are the last filled row and the last filled column.
	  STAY at (r, c) only when both counts are equal and: (1) row r and column c are unchanged; or (2) row r
	      changed, column c is unchanged, and the nearest filled rows above and below r (those there were) are
	      unchanged: someone typed in another cell of this row; or (3) the mirror of (2) for column c.
	  FOLLOW, only when STAY fails: to (r', c) when the column count is equal, row r's signature is non-empty
	      and found exactly once before (at r) and exactly once after (at r'), and column c still holds what it
	      held but for at most one cell; or to (r, c') the same way for column c (its row checked likewise) when
	      the row count is equal. When both are possible, the row follow only if the column follow keeps c, the
	      column follow only if the row follow keeps r; else neither.
	  END in every other case.
	→ KEY: a range (a multi-cell selection) is kept only when every row and every column of it STAYs, as a line:
	  unchanged, or changed with its nearest filled neighbours unchanged. Otherwise it collapses to its active cell.
	→ GOTCHA: the accepted blind spots, indistinguishable from legitimate cases in two snapshots: after a structural
	  change, an exact twin of this row (identical inputs in every other column) taking its place; and this record
	  replaced in place by a different one while both its neighbours stay put at the same index (an edit of every
	  other cell of the row reads the same). Rule (3) has the mirror of the second: this column replaced in place.
	→ NOTE: references typed into a draft formula (`=A5+` while rows are inserted above) aren't rewritten.
*/

import { parseCell, type CellPosition, type CellRange } from './address'
import type { Spreadsheet } from './model'
import type { Selection } from './selection'

/** Where the cell being typed in is now for certain, or that there's no telling (END). */
export type CellFollowed = { at: CellPosition } | { ended: true }

/** What one arrival did to a sheet's cells, as rule v3 judges it. */
export interface SheetShift {
	/** STAY, FOLLOW or END for one cell (see the section notes). */
	cell(at: CellPosition): CellFollowed
	/** Whether every row and column of a range STAYs, as lines (a range is kept only then). */
	rangeStays(range: CellRange): boolean
}

/** Ranges longer than this along an axis aren't checked line by line: they collapse. */
const maxRangeLines = 10_000

/** Cell references (`A5`, `$B$12`), whole rows (`3:5`) and whole columns (`A:C`): what inserting lines rewrites. */
const references = /\$?\b[A-Za-z]{1,3}\$?\d+\b|\$?\b\d+:\$?\d+\b|\$?\b[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}\b/g

/** One sheet's inputs by position, built from its occupied cells only (a cell far down costs nothing more). */
interface Grid {
	/** Row index → column → input. */
	rows: Map<number, Map<number, string>>
	/** Column index → row → input. */
	cols: Map<number, Map<number, string>>
	/** The filled row indices, ascending. */
	rowOrder: number[]
	/** The filled column indices, ascending. */
	colOrder: number[]
}

/** One sheet's cells holding an input, by row and by column (references in formulas blanked). */
function gridOf(spreadsheet: Spreadsheet, sheetId: string): Grid {
	const rows = new Map<number, Map<number, string>>()
	const cols = new Map<number, Map<number, string>>()
	const put = (lines: Map<number, Map<number, string>>, line: number, place: number, input: string) => {
		const cells = lines.get(line)
		if (cells) cells.set(place, input)
		else lines.set(line, new Map([[place, input]]))
	}
	for (const cell of spreadsheet.cells) {
		if (cell.sheet !== sheetId || !cell.input) continue
		const at = parseCell(cell.cell)
		if (!at) continue
		const input = cell.input.includes('=') || cell.input.includes('{{') ? cell.input.replace(references, '#') : cell.input
		put(rows, at.row, at.col, input)
		put(cols, at.col, at.row, input)
	}
	const order = (lines: Map<number, unknown>) => [...lines.keys()].sort((a, b) => a - b)
	return { rows, cols, rowOrder: order(rows), colOrder: order(cols) }
}

/** A line's signature: its place → input, leaving out the place `skip` ('' for nothing). */
function signature(line: Map<number, string> | undefined, skip: number): string {
	if (!line) return ''
	const parts: string[] = []
	for (const [place, input] of line) if (place !== skip) parts.push(`${place}\u0001${input}`)
	return parts.sort().join('\u0000')
}

/** The nearest filled line before and after `line` in `order` (ascending), those there are. */
function neighbours(order: readonly number[], line: number): number[] {
	let low = 0
	let high = order.length
	while (low < high) {
		const middle = (low + high) >> 1
		if (order[middle] < line) low = middle + 1
		else high = middle
	}
	const after = order[low] === line ? low + 1 : low
	return [order[low - 1], order[after]].filter((found) => found !== undefined)
}

/** The one line whose signature (leaving out `skip`) is `wanted`; -1 for none, -2 for several. */
function onlyLine(lines: Map<number, Map<number, string>>, wanted: string, skip: number): number {
	let found = -1
	for (const [line, cells] of lines) {
		if (signature(cells, skip) !== wanted) continue
		if (found !== -1) return -2
		found = line
	}
	return found
}

/**
 * @description Whether a line holds what it held, in any order, but for at most one input added or taken away:
 * the other axis of a FOLLOW, which one row (or column) inserted or deleted changes by one cell.
 * @param was - the line before, leaving out place `wasSkip` (the edited cell)
 * @param now - the line after, leaving out place `nowSkip`
 */
function nearlySame(was: Map<number, string> | undefined, wasSkip: number, now: Map<number, string> | undefined, nowSkip: number): boolean {
	const counts = new Map<string, number>()
	for (const [place, input] of was ?? []) if (place !== wasSkip) counts.set(input, (counts.get(input) ?? 0) + 1)
	let added = 0
	for (const [place, input] of now ?? []) {
		if (place === nowSkip) continue
		const count = counts.get(input) ?? 0
		if (count) counts.set(input, count - 1)
		else added++
	}
	let taken = 0
	for (const count of counts.values()) taken += count
	return added + taken <= 1
}

/**
 * @description What one arrival did to a sheet's cells, by rule v3 (see the section notes). Worked out on demand
 * per cell asked about; building costs one pass over each version's cells.
 * @param before - the spreadsheet shown
 * @param after - the version arriving
 * @param sheetId - the sheet whose cells are judged
 * @example cellShift(before, withRowInsertedAbove, 's1').cell({ row: 4, col: 1 }) // → { at: { row: 5, col: 1 } } if its row is unique
 */
export function cellShift(before: Spreadsheet, after: Spreadsheet, sheetId: string): SheetShift {
	const was = gridOf(before, sheetId)
	const now = gridOf(after, sheetId)
	const last = (order: readonly number[]) => order[order.length - 1] ?? -1
	const sameRows = last(was.rowOrder) === last(now.rowOrder)
	const sameCols = last(was.colOrder) === last(now.colOrder)

	/** Row `i` unchanged at its own index, leaving out column `skip`. */
	const rowKept = (i: number, skip: number) => signature(was.rows.get(i), skip) === signature(now.rows.get(i), skip)
	/** Column `j` unchanged at its own index, leaving out row `skip`. */
	const colKept = (j: number, skip: number) => signature(was.cols.get(j), skip) === signature(now.cols.get(j), skip)
	/** A changed row (or column) edited in place: its nearest filled neighbours before are unchanged at their index. */
	const rowInPlace = (i: number, skip: number) => neighbours(was.rowOrder, i).every((other) => rowKept(other, skip))
	const colInPlace = (j: number, skip: number) => neighbours(was.colOrder, j).every((other) => colKept(other, skip))

	/** STAY (see the section notes). */
	const stays = ({ row, col }: CellPosition) => {
		if (!sameRows || !sameCols) return false
		const rowSame = rowKept(row, col)
		const colSame = colKept(col, row)
		if (rowSame && colSame) return true
		if (!rowSame && colSame) return rowInPlace(row, col)
		if (rowSame && !colSame) return colInPlace(col, row)
		return false
	}

	/** FOLLOW (see the section notes). */
	const follows = ({ row, col }: CellPosition): CellPosition | null => {
		const rowSig = signature(was.rows.get(row), col)
		let toRow = sameCols && rowSig && onlyLine(was.rows, rowSig, col) === row ? onlyLine(now.rows, rowSig, col) : -1
		const colSig = signature(was.cols.get(col), row)
		let toCol = sameRows && colSig && onlyLine(was.cols, colSig, row) === col ? onlyLine(now.cols, colSig, row) : -1
		// The other axis checked: following its row, its column must still hold what it held (but for one cell a
		// row inserted or deleted adds or takes); following its column, likewise its row. Two rows (or columns)
		// alike in that one line, swapped, would otherwise carry the draft onto the other.
		if (toRow >= 0 && !nearlySame(was.cols.get(col), row, now.cols.get(col), toRow)) toRow = -1
		if (toCol >= 0 && !nearlySame(was.rows.get(row), col, now.rows.get(row), toCol)) toCol = -1
		// (Both possible: one of them must keep its own index, so the two agree on one cell; else neither.)
		if (toRow >= 0 && toCol >= 0) {
			if (toCol === col) return { row: toRow, col }
			if (toRow === row) return { row, col: toCol }
			return null
		}
		if (toRow >= 0) return { row: toRow, col }
		if (toCol >= 0) return { row, col: toCol }
		return null
	}

	return {
		cell: (at) => {
			if (stays(at)) return { at }
			const to = follows(at)
			return to ? { at: to } : { ended: true }
		},
		rangeStays: (range) => {
			if (!sameRows || !sameCols) return false
			if (range.end.row - range.start.row >= maxRangeLines || range.end.col - range.start.col >= maxRangeLines) return false
			for (let row = range.start.row; row <= range.end.row; row++) if (!rowKept(row, -1) && !rowInPlace(row, -1)) return false
			for (let col = range.start.col; col <= range.end.col; col++) if (!colKept(col, -1) && !colInPlace(col, -1)) return false
			return true
		}
	}
}

/**
 * @description A selection after an arrival: a multi-cell one kept only when every range STAYs as a whole
 * (`rangeStays`); otherwise, and for a single cell, its active cell by the cell rule, left where it was on END
 * (the grid keeps it inside, `keepSelection`).
 * @param selection - the selection on the sheet the shift was judged for
 * @param shift - the arrival's shift (`cellShift`)
 * @returns the selection (`selection` itself when it stays), and whether a multi-cell one had to collapse
 */
export function followedSelection(selection: Selection, shift: SheetShift): { selection: Selection; collapsed: boolean } {
	const single = selection.ranges.length === 1 && selection.ranges[0].start.row === selection.ranges[0].end.row && selection.ranges[0].start.col === selection.ranges[0].end.col
	if (!single && selection.ranges.every((range) => shift.rangeStays(range))) return { selection, collapsed: false }
	const followed = shift.cell(selection.active)
	const active = 'at' in followed ? followed.at : selection.active
	if (single && active.row === selection.active.row && active.col === selection.active.col) return { selection, collapsed: false }
	return { selection: { ranges: [{ start: active, end: active }], active, focus: active }, collapsed: !single }
}
