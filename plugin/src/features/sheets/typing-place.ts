/*
	──────────────────────────────
	   Someone typing: where it is
	──────────────────────────────
	Which cell of the sheet shown here another person's typing belongs to. Their draft names a row and a column of the
	grid THEY have (`TypingDraft.on`), and rows have no ids in format v1, so the number is trusted only in a version of
	the sheet shown here with that very grid, and taken from there to the version shown now one change at a time.

	→ KEY: the invariant. Text is shown over a cell only when that is certain to be the cell being typed in; in every
	  other case it is hidden, until the sheets match again (their next packet, at most `heartbeatMs` away, or the next
	  change here). Hiding a preview for a moment is acceptable; showing it on another record never is.
	→ KEY: a change (`Step`) is certain when:
	  - the grid is the same before and after: the cell stays (the typist's editor stays then too, whatever else moved);
	  - this device made it, and it says itself where every line went (`lineOpBetween`; its own cut and paste is judged as
	    one that arrived is, and hides a text over what it cut or pasted). Of rows sorted or taken out as duplicates, only
	    where the contents say the same;
	  - it arrived with its changes of rows or columns beside it, and the cell taken through those is where the
	    contents say it went as well (`cellShift`);
	  - it arrived with none: only to stay. One cell of another row was filled in, and nothing else changed; or the cell's
	    row and its column both hold something else and are exactly as they were; or the contents say it stayed, and its own
	    input is as it was.
	→ GOTCHA: the row alone proves nothing of the column: a record being filled in from the left reads the same whatever
	  happens to the columns on its right, and a text was shown under another heading (a cut and paste of a column; a
	  column inserted, in a note too long for changes to go beside the text).
	→ GOTCHA: a sort, or duplicates removed, moves only the columns of its range. The cell beside the table that is being typed
	  in stays, by the change, while the record it belongs to goes: the text stood beside another record, on the sorter's
	  own screen, for up to half a second.
	→ GOTCHA: the cases left, both of a record deleted and another like it added in one arrival. (1) Alike in every cell,
	  the one typed in included, and nothing beside the text to tell (an older version, an outside edit): it stays, on a
	  row that reads exactly as the one it was on. (2) Alike in every column but the one typed in: the typist's editor itself goes by contents (`line-shift.ts`, its accepted blind spots)
	  takes the added one for its own and will write there. Here the preview is hidden at the change; but the typist's
	  next packet names that row in a grid that matches, so it is shown there. That is the row the text will be written
	  to, which is what a preview says; that it is another record, neither device can tell. (Two alike all along, one
	  deleted: the editor ends, with a notice, and the preview with it.)
*/

import { formatCell, inRange, parseCell, type CellPosition } from './address'
import { cellShift, type SheetShift } from './line-shift'
import type { Spreadsheet } from './model'
import { cellsMoved } from './move'
import { movedAddress } from './op-replay'
import { lineOpBetween, type LineOp } from './sheet-ops'
import { gridHash } from './typing-draft'

/** The changes of rows and columns that came beside the text with a spreadsheet read from it, by that spreadsheet. */
const beside = new WeakMap<Spreadsheet, readonly LineOp[]>()

/**
 * @description Notes the changes of rows and columns that came beside the text `after` was read from (`SheetSession.load`).
 * @param ops - oldest first
 * @sideeffect remembered (weakly) until `after` is dropped
 */
export function arrivedBeside(after: Spreadsheet, ops: readonly LineOp[] = []): void {
	if (ops.length) beside.set(after, ops)
}

/** A tab's cell at `at`: its input ('' for none). */
export function inputAt(spreadsheet: Spreadsheet, sheetId: string, at: CellPosition): string {
	const address = formatCell(at)
	return spreadsheet.cells.find((cell) => cell.sheet === sheetId && cell.cell === address)?.input ?? ''
}

/** The inputs of the row or the column the cell at `address` is in, by address, as one text; '' when it holds none but there. */
function lineInputs(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col', address: string): string {
	const letters = address.replace(/\d+$/, '')
	const number = address.slice(letters.length)
	// (The row's number ends the address, with a letter before it; the column's letters begin it, with a digit after them.)
	const inLine =
		axis === 'row'
			? (cell: string) => cell.endsWith(number) && cell.charCodeAt(cell.length - number.length - 1) >= 65
			: (cell: string) => cell.startsWith(letters) && cell.charCodeAt(letters.length) < 65
	const parts: string[] = []
	let others = false
	for (const { sheet, cell, input } of spreadsheet.cells) {
		if (sheet !== sheetId || !input || !inLine(cell)) continue
		parts.push(`${cell}\u0001${input}`)
		if (cell !== address) others = true
	}
	return others ? parts.sort().join('\u0002') : ''
}

/** Whether a line of the tab holds something besides the cell at `address`, and reads the same in both versions. */
function lineStays(before: Spreadsheet, after: Spreadsheet, sheetId: string, axis: 'row' | 'col', address: string): boolean {
	const was = lineInputs(before, sheetId, axis, address)
	return was !== '' && was === lineInputs(after, sheetId, axis, address)
}

/**
 * The one cell of the tab whose input differs between the versions, when it is one, and holds something now: a cell
 * filled in. Else null. (Rows or columns moved, a cut and a paste, or a deletion change two cells at least, or empty one;
 * where all that moved was empty, they can change just a formula that read it, so a formula changed is none either.)
 */
function onlyFilled(before: Spreadsheet, after: Spreadsheet, sheetId: string): string | null {
	const inputs = new Map<string, string>()
	for (const { sheet, cell, input } of before.cells) if (sheet === sheetId && input) inputs.set(cell, input)
	let filled: string | null = null
	let same = 0
	for (const { sheet, cell, input } of after.cells) {
		if (sheet !== sheetId || !input) continue
		if (inputs.get(cell) === input) same++
		else if (filled === null) filled = cell
		else return null
	}
	if (filled === null || same + (inputs.has(filled) ? 1 : 0) !== inputs.size) return null
	return inputs.get(filled)?.includes('=') ? null : filled
}

/** Where `op` takes the cell at `at` on `sheetId`; null when it deletes it. */
function through(op: LineOp, sheets: Spreadsheet, sheetId: string, at: CellPosition): CellPosition | null {
	if (op.sheet !== sheetId) return at
	const moved = movedAddress(sheets, sheetId, formatCell(at), op)
	const to = moved === null ? null : parseCell(moved)
	return to && { row: to.row, col: to.col }
}

/**
 * Most cells in a spreadsheet for its contents to be compared here, on top of what reading the change costs anyway: about
 * 10 µs a cell, on the thread everything is drawn from. In a larger one a preview is hidden wherever that is needed.
 */
export const maxComparedCells = 10_000

/**
 * The comparison made of each version of the sheet with the one before it: every cell asked for after that change shares
 * it. It holds on to that earlier version, so it goes when that one does (`SheetVersions.forget`).
 */
const compared = new WeakMap<Spreadsheet, { before: Spreadsheet; sheetId: string; shift: SheetShift }>()

/** Where the contents say the cell at `at` went (`cellShift`); null when they don't tell, or are too many to compare. */
function byContents(before: Spreadsheet, after: Spreadsheet, sheetId: string, at: CellPosition): CellPosition | null {
	if (before.cells.length > maxComparedCells || after.cells.length > maxComparedCells) return null
	let known = compared.get(after)
	if (known?.before !== before || known.sheetId !== sheetId) compared.set(after, (known = { before, sheetId, shift: cellShift(before, after, sheetId) }))
	const followed = known.shift.cell(at)
	return 'at' in followed ? followed.at : null
}

/**
 * @description Where the cell at `at` of tab `sheetId` is after one change to the sheet shown, when that is certain (see
 *   the section note); null when it isn't, or the cell is gone.
 * @param before - the version it is at `at` in
 * @param after - the version shown in its place
 */
export function placeAfter(before: Spreadsheet, after: Spreadsheet, sheetId: string, at: CellPosition): CellPosition | null {
	if (!after.sheets.some((sheet) => sheet.sheet === sheetId)) return null
	if (gridHash(before, sheetId) === gridHash(after, sheetId)) return at
	const own = lineOpBetween(before, after)
	if (own) {
		const to = through(own, before, sheetId, at)
		if (!to || own.kind !== 'rows' || own.sheet !== sheetId) return to
		const by = byContents(before, after, sheetId, at)
		return by && by.row === to.row && by.col === to.col ? to : null
	}

	const ops = (beside.get(after) ?? []).filter((op) => op.sheet === sheetId)
	const address = formatCell(at)
	if (!ops.length) {
		// (Cut away or pasted over here, empty as it reads: it may stay by the contents, and be elsewhere all the same once this
		// device moves rows or columns next, which are followed exactly.)
		if (cellsMoved(before, after).some(({ sheet, range }) => sheet === sheetId && inRange(range, at))) return null
		// (Someone filled in a cell elsewhere, much the commonest: nothing moved.)
		const filled = onlyFilled(before, after, sheetId)
		if (filled && parseCell(filled)?.row !== at.row) return at
		if (lineStays(before, after, sheetId, 'row', address) && lineStays(before, after, sheetId, 'col', address)) return at
		if (inputAt(before, sheetId, at) !== inputAt(after, sheetId, at)) return null
	}
	const followed = byContents(before, after, sheetId, at)
	let named: CellPosition | null = at
	for (const op of ops) named = named && through(op, before, sheetId, named)
	return named && followed && followed.row === named.row && followed.col === named.col ? named : null
}

/** How long a version of the sheet is kept after another took its place: longer than a packet ever takes to come. */
export const keepVersionMs = 3000
/** Most versions kept: each may hold a whole sheet of its own. */
const maxVersions = 8

/** The last few versions of the spreadsheet shown here, and where a cell of one of them is now. */
export class SheetVersions {
	/** Oldest first; the last is the one shown. `until`: when it was replaced. */
	#versions: { spreadsheet: Spreadsheet; until: number }[]

	/** @param shown - the spreadsheet shown now */
	constructor(shown: Spreadsheet) {
		this.#versions = [{ spreadsheet: shown, until: Infinity }]
	}

	/** The spreadsheet shown now. */
	get shown(): Spreadsheet {
		return this.#versions[this.#versions.length - 1].spreadsheet
	}

	/** How many are kept. */
	get kept(): number {
		return this.#versions.length
	}

	/** @description `after` took the shown one's place at `now`. */
	replaced(after: Spreadsheet, now: number): void {
		if (after === this.shown) return
		this.#versions[this.#versions.length - 1].until = now
		this.#versions.push({ spreadsheet: after, until: Infinity })
		this.forget(now)
	}

	/** @description Lets go of versions replaced more than `keepVersionMs` before `now`, and of any past `maxVersions`. */
	forget(now: number): void {
		this.#versions = this.#versions.slice(-maxVersions).filter((version) => version.until + keepVersionMs > now)
		compared.delete(this.#versions[0].spreadsheet)
	}

	/**
	 * @description Where the cell at `at` of tab `sheetId`, counted in the grid `on`, is in the sheet shown now. The latest
	 *   version with that grid counts, so a draft counted in the grid shown now is where it says.
	 * @returns null when no version kept has that grid, or a change since leaves it uncertain
	 */
	place(sheetId: string, on: string, at: CellPosition): CellPosition | null {
		const from = this.#versions.findLastIndex(({ spreadsheet }) => gridHash(spreadsheet, sheetId) === on)
		if (from < 0 || !this.#versions[from].spreadsheet.sheets.some((sheet) => sheet.sheet === sheetId)) return null
		let place: CellPosition | null = at
		for (let i = from + 1; i < this.#versions.length && place; i++) place = placeAfter(this.#versions[i - 1].spreadsheet, this.#versions[i].spreadsheet, sheetId, place)
		return place
	}
}
