/*
	──────────────────────────────
	  Undo past others' changes
	──────────────────────────────
	What lets undo and redo keep working after another device's change arrives (`SheetSession.load`): the
	cells that change touched, and an older version of the spreadsheet with those cells brought up to date.
	Undo then takes back this person's own steps and never writes an older cell over one someone else changed
	since. Pure.

	→ KEY: a cell another device changed takes their version in every undo step, also where this person had
	  changed it too: undo goes back on this person's work, never on someone else's.
	→ NOTE: only cells. A change to anything else (sheets, named ranges, charts, the header) is reported as
	  null, and the session then clears its history as before: those are rare, and undoing past them would
	  need a merge of the whole spreadsheet per step.
*/

import { serializeSheet } from './format'
import { withoutEmptyComments, type CellData, type Spreadsheet } from './model'
import { movedCell } from './op-replay'
import type { LineOp } from './sheet-ops'

/** A cell's key across versions: `sheet!A1`. */
export const cellKey = (cell: Pick<CellData, 'sheet' | 'cell'>) => `${cell.sheet}!${cell.cell}`

/** JSON with object keys sorted, so the same cell built in two places (typed here, read from a note) compares equal. */
function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]])) : v))
}

/**
 * What a cell holds, comparable across versions, or null for a cell that says nothing beyond its address
 * (as the file format leaves it out: no input, style, format or comments).
 */
export function contentOf(cell: CellData | undefined): string | null {
	if (!cell) return null
	const { sheet: _sheet, cell: _address, ...rest } = withoutEmptyComments(cell)
	const said = Object.entries(rest).filter(([key, value]) => value !== undefined && !(key === 'input' && value === ''))
	return said.length ? canonical(Object.fromEntries(said)) : null
}

/** Cells by key, the first of a repeated key kept (as reading a note keeps it). */
function byKey(cells: readonly CellData[]): Map<string, CellData> {
	const map = new Map<string, CellData>()
	for (const cell of cells) if (!map.has(cellKey(cell))) map.set(cellKey(cell), cell)
	return map
}

/**
 * @description The cells that differ between two versions of a spreadsheet, by `cellKey`, each with its
 * new line (null: it says nothing now). Null when anything besides cells differs, as the file writes it.
 * @param before - the spreadsheet shown before another device's change
 * @param after - the spreadsheet with it
 */
export function arrivedCells(before: Spreadsheet, after: Spreadsheet): Map<string, CellData | null> | null {
	if (serializeSheet({ ...before, cells: [] }) !== serializeSheet({ ...after, cells: [] })) return null
	const old = byKey(before.cells)
	const changed = new Map<string, CellData | null>()
	for (const [key, cell] of byKey(after.cells)) {
		const was = old.get(key)
		old.delete(key)
		if (was !== cell && contentOf(was) !== contentOf(cell)) changed.set(key, contentOf(cell) === null ? null : cell)
	}
	for (const [key, was] of old) if (contentOf(was) !== null) changed.set(key, null)
	return changed
}

/**
 * @description Cells changed elsewhere (`SheetSession`'s, by `cellKey`), each where a structural change done
 * now (an undo or redo of one) takes it: its key, and the cell itself with its formula rewritten. One on a line the
 * change deletes is left out, as the change leaves it out.
 * @param arrived - by `cellKey`, each with what it holds now (null: nothing) and anything else kept beside it
 * @param sheets - the spreadsheet the change is done on (its sheets' ids and names)
 * @param op - the change
 */
export function arrivedThrough<T extends { cell: CellData | null }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, op: LineOp): Map<string, T> {
	const through = new Map<string, T>()
	for (const [key, entry] of arrived) {
		const moved = entryThrough(key, entry, sheets, op)
		if (moved) through.set(cellKey(moved), { ...entry, cell: entry.cell ? moved : null })
	}
	return through
}

/**
 * @description The cells that arrived from elsewhere (`SheetSession`'s, by `cellKey`) that `op`, done now, takes out
 * with the lines it deletes, those gone (null) included: the ones `arrivedThrough` leaves out, each by its key now.
 * @param arrived - by `cellKey`, each with what it holds now (null: nothing) and anything else kept beside it
 * @param sheets - the spreadsheet the change is done on (its sheets' ids and names)
 * @param op - the change
 */
export function takenOutThrough<T extends { cell: CellData | null }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, op: LineOp): Map<string, T> {
	return new Map([...arrived].filter(([key, entry]) => !entryThrough(key, entry, sheets, op)))
}

/**
 * @description Where `op`, done now, takes one cell that arrived (`arrivedThrough`), or null where it deletes it: a
 * cell gone (null) by its key's address.
 * @param key - its `cellKey`
 * @param entry - what arrived there
 * @param sheets - the spreadsheet the change is done on
 * @param op - the change
 */
function entryThrough(key: string, entry: { cell: CellData | null }, sheets: Spreadsheet, op: LineOp): CellData | null {
	const sheet = key.slice(0, key.lastIndexOf('!'))
	const address = key.slice(key.lastIndexOf('!') + 1)
	return movedCell(sheets, entry.cell ?? { sheet, cell: address }, op)
}

/**
 * @description An older version of the spreadsheet (an undo step) with cells changed elsewhere since put
 * in as they are now. A cell arriving on a sheet this version doesn't have (added here after it, then typed
 * in elsewhere) brings that sheet back from `current`, so undoing the sheet's addition doesn't lose their cells.
 * @param spreadsheet - the older version
 * @param arrived - the cells changed elsewhere since, by `cellKey` (null: gone)
 * @param current - the spreadsheet shown now, for the sheets those cells are on
 * @returns `spreadsheet` itself when nothing arrived
 */
export function withArrivedCells(spreadsheet: Spreadsheet, arrived: ReadonlyMap<string, CellData | null>, current: Spreadsheet): Spreadsheet {
	if (!arrived.size) return spreadsheet

	const sheets = [...spreadsheet.sheets]
	const present = new Set(sheets.map((s) => s.sheet))
	for (const cell of arrived.values()) {
		if (!cell || present.has(cell.sheet)) continue
		const sheet = current.sheets.find((s) => s.sheet === cell.sheet)
		if (!sheet) continue
		sheets.push(sheet)
		present.add(sheet.sheet)
	}

	const cells: CellData[] = []
	const placed = new Set<string>()
	for (const cell of spreadsheet.cells) {
		const key = cellKey(cell)
		if (!arrived.has(key)) {
			cells.push(cell)
			continue
		}
		// (In the cell's place in the list, so the version reads as it did but for these cells.)
		if (placed.has(key)) continue
		placed.add(key)
		const now = arrived.get(key)
		if (now) cells.push(now)
	}
	for (const [key, cell] of arrived) if (cell && !placed.has(key) && present.has(cell.sheet)) cells.push(cell)

	return { ...spreadsheet, sheets, cells }
}
