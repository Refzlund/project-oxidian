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
	→ NOTE: imports own-changes.ts for `throughChange`, which imports `typedChanged` from here: a cycle of function
	  declarations, each called only once both are loaded.
*/

import { unwrapEmphasis } from './engine/input'
import { serializeSheet } from './format'
import { withoutEmptyComments, type CellData, type Spreadsheet } from './model'
import { movedCell, readsApart, type CellChange } from './op-replay'
import { throughChange } from './own-changes'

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
 * @description Whether a cell's input changed in what was typed: the formula or value inside any emphasis it is wrapped
 * in. Emphasis doesn't count: bold, italic, strikethrough and highlight are written into the input as Markdown
 * (`emphasis.ts`: Ctrl/Cmd+B makes `=B2*10` into `**=B2*10**`), and are a look, as a style, a number format or a comment
 * is, none of which an input holds. So a formula only made bold elsewhere was typed where it was, not anew.
 * → KEY: one judgement for every path that asks whether a formula arrived typed afresh: an undo or redo's (`typedCells`)
 *   and a change made at the same moment's. Ask it here; never compare inputs as written.
 * @param before - the input as it was (undefined: none)
 * @param after - the input as it is now (undefined: none)
 * @example typedChanged('=B2*10', '**=B2*10**') // → false
 * @example typedChanged('**=B2*10**', '*=B3*10*') // → true
 */
export function typedChanged(before: string | undefined, after: string | undefined): boolean {
	return typedOf(before) !== typedOf(after)
}

/** What was typed in an input: the text inside its emphasis (`unwrapEmphasis`), '' for none. */
function typedOf(input: string | undefined): string {
	if (!input) return ''
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end)
}

/**
 * @description The cells among those that arrived (`arrivedCells`) whose input arrived with them: what was typed in it
 * differs from what was shown there before (`typedChanged`). A style, a number format, a comment or emphasis changed
 * alone leaves a formula as it was, rewritten by whatever moved it before (`SheetSession`'s `typedAt`).
 * @param before - the spreadsheet shown before another device's change
 * @param changed - the cells that change touched, by `cellKey` (null: it says nothing now)
 * @returns their keys
 */
export function typedCells(before: Spreadsheet, changed: ReadonlyMap<string, CellData | null>): Set<string> {
	const old = byKey(before.cells)
	return new Set([...changed].filter(([key, cell]) => typedChanged(old.get(key)?.input, cell?.input)).map(([key]) => key))
}

/**
 * @description The cells among those that arrived (`arrivedCells`) that a comment arrived on: a thread anchored there
 * that wasn't before (`SheetSession`'s `commentedAt`). A comment taken off, or moved within the cell, arrives as no
 * comment: it leaves nothing for a paste to put on no cell (`commentedAwayThrough`).
 * @param before - the spreadsheet shown before another device's change
 * @param changed - the cells that change touched, by `cellKey` (null: it says nothing now)
 * @returns their keys
 */
export function commentedCells(before: Spreadsheet, changed: ReadonlyMap<string, CellData | null>): Set<string> {
	const old = byKey(before.cells)
	return new Set(
		[...changed]
			.filter(([key, cell]) => {
				const had = new Set(old.get(key)?.comments?.map((comment) => comment.thread))
				return !!cell?.comments?.some((comment) => !had.has(comment.thread))
			})
			.map(([key]) => key)
	)
}

/**
 * @description Cells changed elsewhere (`SheetSession`'s, by `cellKey`), each where a structural change or a cut and
 * paste done now (a command, or an undo or redo of one) takes it: its key, and the cell itself with its formula
 * rewritten. One on a line the change deletes, or where a paste lands, is left out, as the change leaves it out.
 * → KEY: a cell the change's command moved as it was made has its formula rewritten as the command did it (a sort's
 *   shifted as when copied); one that arrived after the command was first made (`follows`) never went through it, and
 *   its references follow the cells they read (`followedCell`). One of those whose references have nowhere to follow
 *   to is left out too: the caller doesn't make the change (`apartThrough`).
 * @param arrived - by `cellKey`, each with what it holds now (null: nothing) and anything else kept beside it
 * @param sheets - the spreadsheet the change is done on (its sheets' ids and names)
 * @param op - the change
 * @param follows - whether a cell arrived after the change's command was first made; none did for the command itself
 */
export function arrivedThrough<T extends { cell: CellData | null }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, op: CellChange, follows: (entry: T) => boolean = () => false): Map<string, T> {
	const through = new Map<string, T>()
	for (const [key, entry] of arrived) {
		const moved = entryThrough(key, entry, sheets, op, follows(entry))
		if (moved && moved !== readsApart) through.set(cellKey(moved), { ...entry, cell: entry.cell ? moved : null })
	}
	return through
}

/**
 * @description The cells that arrived from elsewhere (`SheetSession`'s, by `cellKey`) after the command of `op` was
 * first made whose formulas `op`, done now by an undo or redo, leaves nowhere to read the cells they read
 * (`followedCell`): the ones `arrivedThrough` leaves out though `op` keeps their places. Each by its key now, as it is
 * shown, its formula as typed.
 * @param arrived - by `cellKey`, each with what it holds now (null: nothing) and anything else kept beside it
 * @param sheets - the spreadsheet the change is done on (its sheets' ids and names)
 * @param op - the change
 * @param follows - whether a cell arrived after the change's command was first made (`arrivedThrough`)
 */
export function apartThrough<T extends { cell: CellData | null }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, op: CellChange, follows: (entry: T) => boolean): Map<string, T> {
	return new Map([...arrived].filter(([key, entry]) => follows(entry) && entryThrough(key, entry, sheets, op, true) === readsApart))
}

/**
 * @description The cells that arrived from elsewhere (`SheetSession`'s, by `cellKey`) with an input typed after the
 * command of `op` was first made that `op`, done now by an undo or redo, takes away: on a line it deletes. The rows a
 * Remove duplicates emptied, its undo deleting them to put the duplicates back, and a duplicate's row, its redo removing
 * it again; the lines an insertion added, its undo deleting them, and those a deletion took, its redo deleting them
 * again; the cells a cut emptied, its undo putting the moved cells back there, and those its paste landed on, its redo
 * pasting there again. Each by its key now, as it is shown.
 * → NOTE: only what was typed. A style, a number format or a comment alone on a cell there goes with its line, as it
 *   always did; so does any of it the command itself took away (`follows` is false for that: its redo does again what
 *   the command did).
 * → NOTE: an insertion's undo and a deletion's redo took such a value away too, on every device, with nobody told, until
 *   the coordinator's ruling of 2026-12-20 (O-insert-delete-typed widened): measured for rows and columns, typed before
 *   the step or arriving while the gate held it.
 * @param arrived - by `cellKey`, each with what it holds now (null: nothing) and anything else kept beside it
 * @param sheets - the spreadsheet the change is done on (its sheets' ids and names)
 * @param op - the change
 * @param follows - whether a cell's input arrived after the change's command was first made (`arrivedThrough`)
 */
export function takenAwayThrough<T extends { cell: CellData | null }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, op: CellChange, follows: (entry: T) => boolean): Map<string, T> {
	return new Map([...arrived].filter(([key, entry]) => !!entry.cell?.input && follows(entry) && entryThrough(key, entry, sheets, op, true) === null))
}

/**
 * @description The cells that arrived from elsewhere (`SheetSession`'s, by `cellKey`) holding a comment that arrived
 * since a cut's step (`commented`), where its undo or redo pastes: the cells the cut emptied, its undo putting the moved
 * cells back there, and those its paste landed on, its redo pasting there again. Each by its key now, as it is shown.
 * → NOTE: `moveCells` puts a comment on a cell it pastes over onto the cell landing there; an undo or redo here takes
 *   what arrived since through the move one cell at a time (`entryThrough`), which has no cell landing to put it on, so
 *   the comment would be left on no cell. Carrying it as the cut does is open item O-cut-comment-carry.
 * @param arrived - by `cellKey`, each with what it holds now (null: nothing) and anything else kept beside it
 * @param sheets - the spreadsheet the change is done on (its sheets' ids and names)
 * @param op - the cut, or its undo's inverse (`inverseMove`)
 * @param commented - whether a comment arrived on the cell since the step
 */
export function commentedAwayThrough<T extends { cell: CellData | null }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, op: CellChange, commented: (entry: T) => boolean): Map<string, T> {
	return new Map([...arrived].filter(([key, entry]) => !!entry.cell?.comments?.length && commented(entry) && entryThrough(key, entry, sheets, op) === null))
}

/**
 * @description Where `op`, done now, takes one cell that arrived (`arrivedThrough`), or null where it deletes it or a
 * paste replaces it: a cell gone (null) by its key's address.
 * → KEY: the one judgement the live and race paths make of a cell typed elsewhere (`throughChange`, own-changes.ts),
 *   here for an undo or redo at rest; never a second one beside it. Format v1 holds nothing aside, so where that keeps
 *   a formula as typed, the caller doesn't make the step (`apartThrough`).
 * @param key - its `cellKey`
 * @param entry - what arrived there
 * @param sheets - the spreadsheet the change is done on
 * @param op - the change
 * @param follows - its references follow the cells they read (`followedCell`), else are rewritten as the command did
 * @returns `readsApart` where a reference has nowhere to follow to
 */
function entryThrough(key: string, entry: { cell: CellData | null }, sheets: Spreadsheet, op: CellChange, follows = false): CellData | null | typeof readsApart {
	const sheet = key.slice(0, key.lastIndexOf('!'))
	const address = key.slice(key.lastIndexOf('!') + 1)
	const through = throughChange(sheets, entry.cell ?? { sheet, cell: address }, op, follows)
	return through.apart ? readsApart : through.cell
}

/**
 * @description For an undo of a command (a structural change or a cut): the cells that arrived since its step whose
 * input is still the one the command made of the step's own, only restyled or commented since, where taking them back
 * through the inverse doesn't give that input back (a reference the command made `#REF!`): each the step's own input,
 * inside the emphasis that arrived. By their keys in the step.
 * → KEY: the guard. Only where the step holds an input at that place, and the command makes the arrival's typed input
 *   of it (`movedCell`). A formula with no input there in the step was typed after the command, by anyone; its input
 *   is its own, and the step's (none) would erase it (review 1's 🟡1: Arthur's own formula, typed after his sort and
 *   restyled elsewhere).
 * → NOTE: before 0.6.1 such a cell kept the `#REF!` through the undo, on every device, unsaid: a deletion's or a cut's,
 *   made bold or commented elsewhere since (the checked fuzz's comment mode, seeds 386 and 904).
 * @param arrived - by `cellKey` as shown now, each with what it holds now and the count it last arrived at
 * @param sheets - the spreadsheet shown now (the inverse is done on it)
 * @param inverse - the command's inverse, as the undo does it
 * @param step - the step undone to
 * @param command - the command, as it was made from the step
 * @param since - the step's count: only what arrived after it
 * @param asMade - whether a cell's input went through the command as made (`SheetSession`'s `follows`, negated)
 * @returns each such cell's input, by its key in the step
 */
export function stepInputsBack<T extends { cell: CellData | null; at: number }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, inverse: CellChange, step: Spreadsheet, command: CellChange, since: number, asMade: (entry: T) => boolean): Map<string, string> {
	const stepCells = byKey(step.cells)
	const back = new Map<string, string>()
	for (const [key, entry] of arrived) {
		if (entry.at <= since || !entry.cell?.input || !asMade(entry)) continue
		const placed = entryThrough(key, entry, sheets, inverse)
		if (!placed || placed === readsApart || !placed.input) continue
		const own = stepCells.get(cellKey(placed))
		const commanded = own?.input ? movedCell(step, own, command) : null
		if (!own?.input || !commanded?.input || typedOf(commanded.input) !== typedOf(entry.cell.input)) continue
		if (typedOf(placed.input) === typedOf(own.input)) continue
		const { start, end } = unwrapEmphasis(placed.input)
		back.set(cellKey(placed), placed.input.slice(0, start) + typedOf(own.input) + placed.input.slice(end))
	}
	return back
}

/**
 * @description What the person whose undo or redo wasn't made because it would leave formulas reading other cells
 * (`apartThrough`) is told: which formulas, and where each is. Format v1 holds nothing aside, so the step isn't made:
 * shown after it, each would read other cells than it read, and rewritten it would read other cells too. True whichever
 * way it reads apart: a range the step scatters or reorders, a cell it takes away, a named range over rows it moves.
 * → GOTCHA: never where the formulas came from: what arrived since the step is anything changed elsewhere, a formula
 *   another device's sort moved in as well as one typed there. Never "at the same moment": nothing raced.
 * → GOTCHA: no instruction. Telling the reader to edit the formula and try again promised what they can't do: their own
 *   edit of it is a step of theirs, which undoes first and puts the formula back, and the next undo is refused again;
 *   only a change arriving from elsewhere lets it go (review 🔴2, ruled).
 * @param back - an undo (else a redo)
 * @param formulas - each formula, as typed, and where it is shown (`Sheet 1!D3`); quoted without the Markdown of its
 *   emphasis (`**=SUM(B2:B3)**` as `=SUM(B2:B3)`, `typedChanged`), as the notice is plain text
 */
export function readsApartNotice(back: boolean, formulas: readonly { value: string; at: string }[]): string {
	const step = back ? 'undo' : 'redo'
	const one = formulas.length === 1
	const which = formulas.map(({ value, at }) => `${typedOf(value)} at ${at}`).join('; ')
	const read = one
		? "a formula reads, and the formula can't be rewritten to keep reading them as it does now"
		: `${formulas.length} formulas read, and the formulas can't be rewritten to keep reading them as they do now`
	return `your ${step} wasn't made: it would move or take away cells ${read}: ${which}.`
}

/**
 * @description What the person whose undo or redo wasn't made because it would take away values typed since
 * (`takenAwayThrough`) is told: which values, and where each is. Format v1 holds nothing aside, so the step isn't made.
 * An undo's were typed after the change was made, a redo's after it was undone.
 * → GOTCHA: never where the values came from, nor "at the same moment" (`readsApartNotice`); and no instruction.
 * @param back - an undo (else a redo)
 * @param values - each value, as typed, and where it is shown (`Sheet 1!A4`); quoted without the Markdown of its emphasis
 *   (`**d**` as `d`), as `readsApartNotice` quotes a formula
 */
export function takenAwayNotice(back: boolean, values: readonly { value: string; at: string }[]): string {
	const what = values.length === 1 ? 'a value' : `${values.length} values`
	const which = values.map(({ value, at }) => `${typedOf(value)} at ${at}`).join('; ')
	return `your ${back ? 'undo' : 'redo'} wasn't made: it would take away ${what} typed after the change was ${back ? 'made' : 'undone'}: ${which}.`
}

/**
 * @description What the person whose undo or redo of a cut wasn't made because it would paste over cells commented since
 * (`commentedAwayThrough`) is told: which cells. Format v1 holds nothing aside, so the step isn't made. An undo's were
 * commented after the change was made, a redo's after it was undone.
 * → GOTCHA: never who commented, nor "at the same moment" (`readsApartNotice`); and no instruction.
 * @param back - an undo (else a redo)
 * @param cells - each cell, where it is shown (`Sheet 1!B3`)
 * @example commentedAwayNotice(true, ['Sheet 1!B3']) // → "your undo wasn't made: it would paste over a cell commented after the change was made: Sheet 1!B3."
 */
export function commentedAwayNotice(back: boolean, cells: readonly string[]): string {
	const what = cells.length === 1 ? 'a cell' : `${cells.length} cells`
	return `your ${back ? 'undo' : 'redo'} wasn't made: it would paste over ${what} commented after the change was ${back ? 'made' : 'undone'}: ${cells.join('; ')}.`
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
