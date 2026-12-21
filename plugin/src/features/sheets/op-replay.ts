/*
	──────────────────────────────
	  Doing a structural change again
	──────────────────────────────
	Another device's structural change (`sheet-ops.ts`), done again here with the very functions its author's
	command used, so the result is the same to the letter: on a whole spreadsheet, or on one cell alone to learn
	where it went and what its formula became.

	→ KEY: one cell alone moves, and its formula is rewritten, as it would be among all the others: each change
	  here reads only the cell's own address and formula and the sheets' names (`changeLines`, `moveCells`,
	  `reorderRows`). The one difference: a row moved onto a cell holding comments gives the moved cell those
	  comments too (`moveCells`), which alone it can't.
	→ GOTCHA: a sort or Remove duplicates shifts a formula with its row as when copied, as Sheets does; right for the
	  cells the command moved as it was made, wrong for one typed elsewhere afterwards that an undo or redo of it takes
	  along: that one never went through the command, and its references name the cells its typist read. So such a cell
	  goes through `followedCell`, its references following those cells (Basia's `=B2*10` in c's price read the
	  duplicate a Remove duplicates had taken away once it was undone, on every device: 0.6.0 to 0.6.1, and v2).
	→ KEY: a cut and paste (`CellsMove`) takes one cell the same way, for an undo or redo of it here: it is never done
	  again elsewhere, as it travels as cells (`move.ts`). Its references to the moved cells follow them as every
	  reference does; one typed elsewhere afterwards that reads past the moved cells, or cells the paste replaces, has
	  nowhere to follow to (`readsAcrossMove`).
	→ NOTE: nothing takes a cell through a cut now. An undo or redo of one is a step of cells, as in 0.8.0 (`Snapshot.touched`,
	  session.svelte.ts), with the known limits `arrived-cut-refs.test.ts` pins; taking cells through it was built for 0.6.1
	  and taken out before release, for losing more than it kept. Kept for a later one, with `cellsMoveBetween`,
	  `inverseMove` (move.ts), `readsAcrossMove` (relocate.ts) and `commentedAwayThrough` (arrived-cells.ts).
*/

import { formatCell, parseCell, type CellRange } from './address'
import { followedFormula, namedReference } from './engine/refs'
import type { ReferenceText } from './engine/reference-text'
import { cellLine, lineKey, serializeSheet } from './format'
import type { CellData, Spreadsheet } from './model'
import { moveCells, placeThrough, relocationOf, type CellsMove } from './move'
import { readsAcrossMove } from './relocate'
import type { SheetShift } from './line-shift'
import type { LineOp } from './sheet-ops'
import { deleteLines, insertLines, moveLines, reorderRows } from './structure'

/** A change one cell is taken through (`movedCell`): a structural change, or a cut and paste. */
export type CellChange = LineOp | CellsMove

/** `spreadsheet` with `op` done to it, as its author's command did it. Its sheet must be there. */
export function replayOp(spreadsheet: Spreadsheet, op: LineOp): Spreadsheet {
	if (op.kind === 'rows') return reorderRows(spreadsheet, op.sheet, op.first, op.cols, op.order)
	if (op.kind === 'move') return moveLines(spreadsheet, op.sheet, op.axis, op.at, op.count, op.to)
	return op.count > 0 ? insertLines(spreadsheet, op.sheet, op.axis, op.at, op.count) : deleteLines(spreadsheet, op.sheet, op.axis, op.at, -op.count)
}

/**
 * Where `op` takes one cell, and what it makes of it (its formula's references rewritten), or null when it
 * deletes it, or a paste replaces it.
 * → GOTCHA: a paste replaces a cell but for its comments, kept on a line of their own for the cell landing there
 *   (`moveCells`). That line is not this cell, so the cell is looked for at its own place (`placeThrough`): one the
 *   paste replaces is null, as a deleted one is, and an undo or redo asks whether a value typed in it is lost.
 * @param sheets - the spreadsheet whose sheets (their ids and names) the change is done among; its cells don't matter
 */
export function movedCell(sheets: Spreadsheet, cell: CellData, op: CellChange): CellData | null {
	const alone: Spreadsheet = { ...sheets, cells: [cell], names: [], charts: [], broken: [] }
	if (op.kind !== 'cells') return replayOp(alone, op).cells.find((c) => c.sheet === cell.sheet) ?? null
	const place = placeThrough(op, cell.sheet, cell.cell)
	return place && (moveCells(alone, op.from, op.range, op.to, op.at).cells.find((c) => c.sheet === place.sheet && c.cell === place.cell) ?? null)
}

/** What `followedCell` says of a formula whose references have nowhere to follow to: the undo or redo isn't made. */
export const readsApart = 'reads apart'

/**
 * @description Where `op`, done by an undo or redo, takes a cell that arrived from elsewhere after the command was first
 * made, and what it makes of it: placed as `movedCell` places it, its formula's references each following the cell it
 * reads. An insertion, deletion or move of lines already rewrites them so, and so does a cut and paste, within the
 * cells it moved; a sort or Remove duplicates would shift them as when copied (see the GOTCHA above), so its references
 * are rewritten by the cells' moves instead (`followedFormula`).
 * @param sheets - the spreadsheet whose sheets (their ids and names) and named ranges the change is done among; its
 *   cells don't matter
 * @returns the cell; null when `op` deletes it, or a paste replaces it; `readsApart` when a reference has nowhere to
 *   follow to (a range whose rows `op` scatters or reorders, a cell `op` deletes, a named range over any cell `op`
 *   moves, or a range or name over some of the cells a cut moves or any cell its paste replaces: `readsAcrossMove`),
 *   which read where it stands would show another value
 */
export function followedCell(sheets: Spreadsheet, cell: CellData, op: CellChange): CellData | null | typeof readsApart {
	const placed = movedCell(sheets, cell, op)
	if (!placed || cell.input === undefined) return placed
	const name = (sheet: string) => sheets.sheets.find((s) => s.sheet === sheet)?.name ?? sheet
	if (op.kind === 'cells') return readsAcrossMove(cell.input, name(cell.sheet), relocationOf(op, new Map(sheets.sheets.map((s) => [s.sheet, s.name]))), namedRanges(sheets)) ? readsApart : placed
	if (op.kind !== 'rows') return placed
	const input = followedFormula(cell.input, name(cell.sheet), { sheet: name(op.sheet), first: op.first, cols: op.cols, order: op.order }, namedRanges(sheets))
	if (input === null) return readsApart
	return input === placed.input ? placed : { ...placed, input }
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

/** A spreadsheet's named ranges, by their names in lower case, each where it points (`followedFormula`'s `names`). */
function namedRanges(spreadsheet: Spreadsheet): Map<string, ReferenceText> {
	const first = [...spreadsheet.sheets].sort((a, b) => a.order - b.order)[0]?.name ?? ''
	const named = new Map<string, ReferenceText>()
	for (const { name, range } of spreadsheet.names) {
		const ref = namedReference(range, first)
		if (ref) named.set(name.toLowerCase(), ref)
	}
	return named
}
