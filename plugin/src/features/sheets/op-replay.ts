/*
	──────────────────────────────
	  Doing a structural change again
	──────────────────────────────
	Another device's structural change (`sheet-ops.ts`), done again here with the very functions its author's
	command used, so the result is the same to the letter: on a whole spreadsheet, or on one cell alone to learn
	where it went and what its formula became.

	→ KEY: on a tab that isn't there (somebody deleted it meanwhile, or made it and hasn't sent it), a change does nothing:
	  its lines are gone with the tab, and formulas that read them say so already (`deleteSheet`).
	→ KEY: one cell alone moves, and its formula is rewritten, as it would be among all the others: each change
	  here reads only the cell's own address and formula and the sheets' names (`changeLines`, `moveCells`,
	  `reorderRows`). The one difference: a row moved onto a cell holding comments gives the moved cell those
	  comments too (`moveCells`), which alone it can't.
*/

import { formatCell, parseCell, type CellRange } from './address'
import { hasSheet } from './edit'
import { cellLine, lineKey, serializeSheet } from './format'
import type { CellData, Spreadsheet } from './model'
import type { SheetShift } from './line-shift'
import type { LineOp } from './sheet-ops'
import { deleteLines, insertLines, moveLines, reorderRows } from './structure'

/** `spreadsheet` with `op` done to it, as its author's command did it; as it is where it hasn't got `op`'s sheet. */
export function replayOp(spreadsheet: Spreadsheet, op: LineOp): Spreadsheet {
	if (!hasSheet(spreadsheet, op.sheet)) return spreadsheet
	if (op.kind === 'rows') return reorderRows(spreadsheet, op.sheet, op.first, op.cols, op.order)
	if (op.kind === 'move') return moveLines(spreadsheet, op.sheet, op.axis, op.at, op.count, op.to)
	return op.count > 0 ? insertLines(spreadsheet, op.sheet, op.axis, op.at, op.count) : deleteLines(spreadsheet, op.sheet, op.axis, op.at, -op.count)
}

/**
 * Where `op` takes one cell, and what it makes of it (its formula's references rewritten), or null when it
 * deletes it.
 * @param sheets - the spreadsheet whose sheets (their ids and names) the change is done among; its cells don't matter
 */
export function movedCell(sheets: Spreadsheet, cell: CellData, op: LineOp): CellData | null {
	const alone: Spreadsheet = { ...sheets, cells: [cell], names: [], charts: [], broken: [] }
	return replayOp(alone, op).cells.find((c) => c.sheet === cell.sheet) ?? null
}

/** Where `op` takes the cell at `address` on `sheet` (null: deleted). */
export function movedAddress(sheets: Spreadsheet, sheet: string, address: string, op: LineOp): string | null {
	return movedCell(sheets, { sheet, cell: address }, op)?.cell ?? null
}

/**
 * @description What a change of rows or columns this device made (`op`) did to `sheetId`'s cells, as the shape an
 * arrival's is read in (`cellShift`), but known exactly: a cell goes where `op` takes it, or ends where `op` deleted
 * it, never by reading where alike content went. A range stays only when `op` moves or deletes none of its cells.
 * → GOTCHA: read by content instead, beside a twin row, an own Move row down took the edit with its record (by the op)
 *   while the selection stayed on the row that slid into its place: Ctrl+Enter overwrote that record (0.6.1 review).
 * @param sheets - the spreadsheet `op` was done on (only its tabs are read)
 * @param op - the change
 * @param sheetId - the sheet asked about: another than `op`'s stays whole
 * @returns the shift, for `followedSelection` and the edit
 */
export function opShift(sheets: Spreadsheet, op: LineOp, sheetId: string): SheetShift {
	if (op.sheet !== sheetId) return { cell: (at) => ({ at }), rangeStays: () => true }
	return {
		cell(at) {
			const moved = movedAddress(sheets, sheetId, formatCell(at), op)
			const to = moved === null ? null : parseCell(moved)
			return to ? { at: { row: to.row, col: to.col } } : { ended: true }
		},
		rangeStays: (range) => !opTouches(op, range)
	}
}

/**
 * @description Whether `op` moves or deletes any cell of `range` (on `op`'s sheet), worked out from its lines rather
 * than cell by cell, so a whole column selected costs nothing more.
 */
function opTouches(op: LineOp, range: CellRange): boolean {
	if (op.kind === 'rows') {
		const [from, to] = op.cols
		if (range.end.col < from || range.start.col > to) return false
		// (Every row of `order` that goes elsewhere: one moved into the range moved the range's own row away too.)
		return op.order.some((target, i) => target !== op.first + i && op.first + i >= range.start.row && op.first + i <= range.end.row)
	}
	const [low, high] = op.axis === 'row' ? [range.start.row, range.end.row] : [range.start.col, range.end.col]
	// (Inserted before `at`, or deleted from it: every line from `at` on moves or goes.)
	if (op.kind === 'lines') return high >= op.at
	// (A move swaps places among the lines from the lower of `at` and `to` to the higher's last.)
	return high >= Math.min(op.at, op.to) && low <= Math.max(op.at, op.to) + op.count - 1
}

/** Whether two cells (or none) say the same, as their lines in the block do: a cell with nothing in it is none. */
export function sameCell(a: CellData | null | undefined, b: CellData | null | undefined): boolean {
	return (a ? cellLine(a) : null) === (b ? cellLine(b) : null)
}

/** The lines a spreadsheet's block holds, by the record each holds (`lineKey`): the header and broken lines left out. */
export function linesByRecord(spreadsheet: Spreadsheet): Map<string, string> {
	const lines = new Map<string, string>()
	for (const line of serializeSheet(spreadsheet).split('\n')) {
		const key = lineKey(line)
		if (key) lines.set(key, line)
	}
	return lines
}

/**
 * A hash of the whole spreadsheet as its block writes it (cyrb53): two devices holding the same spreadsheet get the
 * same, so a change can be done again here only on the spreadsheet its author made it on.
 */
export function sheetHash(spreadsheet: Spreadsheet): string {
	const text = serializeSheet(spreadsheet)
	let h1 = 0xdeadbeef
	let h2 = 0x41c6ce57
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i)
		h1 = Math.imul(h1 ^ code, 2654435761)
		h2 = Math.imul(h2 ^ code, 1597334677)
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}
