/*
	──────────────────────────────
	  Undo past others' changes
	──────────────────────────────
	What lets undo and redo keep working after another device's change arrives (`SheetSession.load`): the
	cells that change touched, and an older version of the spreadsheet with those cells brought up to date.
	Undo then takes back this person's own steps and never writes an older part of a cell over one someone else
	changed since. Pure.

	→ KEY: undo goes back on this person's work, never on someone else's: a cell another device changed since the step is
	  as it is now, whole, whatever changed of it. In an undo or redo of a step that isn't a structural change, one the step
	  would change is left as it is, told (`leftAsTheyAre`), what this person did there included: their value goes on
	  standing where the other only commented or styled it, as in 0.8.0, which said nothing. A structural change's step
	  takes such a cell through (`arrivedThrough`), the input the command made `#REF!` put back (`stepInputsBack`).
	→ NOTE: putting such a cell in part by part, what they changed as it is now and the rest the step's, was built for 0.6.1
	  and taken out before release (coordinator, 2026-12-22): left whole and told, it needs no rule of which parts go together.
	→ NOTE: a cut and paste is a step of cells too, as in 0.8.0: nothing changed elsewhere since is taken through it.
	→ NOTE: only cells, by address. What a change to anything else (tabs, named ranges, charts, the header), or one that
	  moved cells to other rows or columns, does to the history is `undo-past-moves.ts`'s.
	→ NOTE: imports own-changes.ts for `throughChange`, which imports `typedChanged` from here: a cycle of function
	  declarations, each called only once both are loaded.
*/

import { unwrapEmphasis } from './engine/input'
import { serializeSheet } from './format'
import { withoutEmptyComments, type CellData, type Spreadsheet } from './model'
import { movedCell, readsApart } from './op-replay'
import { throughChange } from './own-changes'
import type { LineOp } from './sheet-ops'

/** A cell's key across versions: `sheet!A1`. */
export const cellKey = (cell: Pick<CellData, 'sheet' | 'cell'>) => `${cell.sheet}!${cell.cell}`

/** JSON with object keys sorted, so the same cell built in two places (typed here, read from a note) compares equal. */
export function canonical(value: unknown): string {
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
export function byKey(cells: readonly CellData[]): Map<string, CellData> {
	const map = new Map<string, CellData>()
	for (const cell of cells) if (!map.has(cellKey(cell))) map.set(cellKey(cell), cell)
	return map
}

/**
 * @description Whether two versions of a spreadsheet are the same in everything besides their cells, as the file writes
 * it: its tabs with their sizes, hidden and frozen lines, filters and merged cells, its named ranges and charts, and what
 * this version can't read.
 * → KEY: 0.8.0 ended the undo history at every arriving change where they aren't, and nowhere else. An undo or redo from
 *   before such a change isn't made (`SheetSession.#settingsAt`), so none can go wrong there that 0.8.0 didn't make: only
 *   while this stays that comparison, whole. Never a list of what counts.
 */
export function sameBesidesCells(before: Spreadsheet, after: Spreadsheet): boolean {
	return serializeSheet({ ...before, cells: [] }) === serializeSheet({ ...after, cells: [] })
}

/**
 * @description The cells that differ between two versions of a spreadsheet, by `cellKey`, each with its
 * new line (null: it says nothing now). Null when anything besides cells differs (`sameBesidesCells`).
 * @param before - the spreadsheet shown before another device's change
 * @param after - the spreadsheet with it
 */
export function arrivedCells(before: Spreadsheet, after: Spreadsheet): Map<string, CellData | null> | null {
	if (!sameBesidesCells(before, after)) return null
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
 * @description The comment threads another device's change moved: put on a cell, moved to another cell or to another spot
 * on its own, or gone from every cell. Each with false where it was taken off (`SheetSession`'s `#threads`), else true.
 * → KEY: one that is gone was taken off only where its cell still says the same but for its comments. Else it went with
 *   its cell, cleared or on a row deleted, and comes back with it: his undo of a cut gave back the value without the
 *   comment, unsaid, where 0.8.0 gave back both (the coordinator's ruling, 2026-12-22).
 * → NOTE: where the two look alike, a cell that held only the comment counts as taken off, and one whose text was changed
 *   as well, in the same change, as gone with its cell: the comment is back after an undo then, as in 0.8.0.
 * @param before - the spreadsheet shown before the change
 * @param after - the spreadsheet with it
 */
export function threadsChanged(before: Spreadsheet, after: Spreadsheet): Map<string, boolean> {
	const anchors = (spreadsheet: Spreadsheet) =>
		new Map(spreadsheet.cells.flatMap((cell) => (cell.comments ?? []).map((comment) => [comment.thread, { cell, as: `${cellKey(cell)} ${canonical(comment)}` }] as const)))
	const was = anchors(before)
	const now = anchors(after)

	const besideComments = (cell: CellData | undefined) => contentOf(cell && { ...cell, comments: undefined })
	let left: Map<string, CellData> | undefined
	const takenOff = (cell: CellData) => {
		left ??= byKey(after.cells)
		return besideComments(left.get(cellKey(cell))) === besideComments(cell)
	}

	const changed = new Map<string, boolean>()
	for (const thread of new Set([...was.keys(), ...now.keys()])) if (was.get(thread)?.as !== now.get(thread)?.as) changed.set(thread, now.has(thread) || !takenOff(was.get(thread)!.cell))
	return changed
}

/**
 * @description The cells a change made here changed (not a structural change, whose cells keep no keys), each
 * as the change left it: those whose content differs between the two versions (`contentOf`), by `cellKey`, null where it
 * emptied one. What its undo or redo would change (`SheetSession`'s `Snapshot.touched`).
 * @param before - the spreadsheet before the change
 * @param after - the spreadsheet with it
 */
export function changedCells(before: Spreadsheet, after: Spreadsheet): Map<string, CellData | null> {
	// (Asked on every edit, as `arrivedCells` asks it: one map, one pass, the same cell object first. An edit leaves every
	// cell it didn't touch as it was; serialising each of them twice cost 14 ms an edit at 5,000 cells and 58 ms at 20,000,
	// review 1-noop's 🟡3.)
	const was = byKey(before.cells)
	const changed = new Map<string, CellData | null>()
	const seen = new Set<string>()
	for (const cell of after.cells) {
		const key = cellKey(cell)
		if (seen.has(key)) continue
		seen.add(key)
		const old = was.get(key)
		was.delete(key)
		if (old !== cell && contentOf(old) !== contentOf(cell)) changed.set(key, cell)
	}
	for (const [key, old] of was) if (contentOf(old) !== null) changed.set(key, null)
	return changed
}

/**
 * @description The cells an undo or redo leaves as they are though its step would change them, because they were changed
 * elsewhere since: another device typed over a value this person typed, or commented on it, say. One the change it goes
 * back over never touched is not one of them.
 * @param since - the keys of the cells changed elsewhere since the step
 * @param touched - the cells changed by the change this undo or redo goes back over, as last done (`changedCells`): the
 *   command itself, or the undo or redo that did it last (`SheetSession`'s `Snapshot.touched`), never the command's
 *   first doing once it was redone. The only ones it would change
 * @param step - the step gone to, without the comments taken off elsewhere since, which stay off
 * @param current - the spreadsheet shown before the undo or redo
 * @param after - the spreadsheet it gives
 * @returns their keys
 */
export function leftAsTheyAre(since: Iterable<string>, touched: ReadonlySet<string> | ReadonlyMap<string, unknown>, step: Spreadsheet, current: Spreadsheet, after: Spreadsheet): string[] {
	const [stepCells, now, then] = [step, current, after].map((spreadsheet) => byKey(spreadsheet.cells))
	const left = (key: string) => touched.has(key) && contentOf(stepCells.get(key)) !== contentOf(now.get(key)) && contentOf(then.get(key)) === contentOf(now.get(key))
	return [...since].filter(left)
}

/** How many cells a notice names one by one; any more are counted (`cellList`). */
const mostNamed = 5

/**
 * @description The cells a notice is about, as its end lists them: each of them, or the first five and how many others,
 * so an undo of a large paste can't fill the screen.
 * @param cells - each cell, where it is shown (`Sheet 1!B2`), after what it holds where the notice quotes that
 * @param what - what one of the others is counted as
 * @example cellList(['Sheet 1!B2', 'Sheet 1!B3']) // → 'Sheet 1!B2; Sheet 1!B3'
 */
function cellList(cells: readonly string[], what: 'cell' | 'formula' | 'value' = 'cell'): string {
	const others = cells.length - mostNamed
	if (others <= 0) return cells.join('; ')
	return `${cells.slice(0, mostNamed).join('; ')}; and ${others} other ${others === 1 ? what : `${what}s`}`
}

/**
 * @description What the person whose undo or redo left cells as they are (`leftAsTheyAre`) is told. The rest of it is
 * made. An undo's were changed after the change was made, a redo's after it was undone. (O-arrived-undo-noop, Call 2.)
 * → GOTCHA: never who changed them, nor "at the same moment" (`readsApartNotice`); and no instruction.
 * @param back - an undo (else a redo)
 * @param cells - each cell, where it is shown (`Sheet 1!B2`)
 * @example leftAsItIsNotice(true, ['Sheet 1!B2']) // → "Your undo left Sheet 1!B2 as it is: it was changed elsewhere after the change was made."
 */
export function leftAsItIsNotice(back: boolean, cells: readonly string[]): string {
	const step = back ? 'undo' : 'redo'
	const when = `after the change was ${back ? 'made' : 'undone'}`
	if (cells.length === 1) return `Your ${step} left ${cells[0]} as it is: it was changed elsewhere ${when}.`
	return `Your ${step} left ${cells.length} cells as they are: they were changed elsewhere ${when}: ${cellList(cells)}.`
}

/**
 * @description Cells changed elsewhere (`SheetSession`'s, by `cellKey`), each where a structural change done
 * now (a command, or an undo or redo of one) takes it: its key, and the cell itself with its formula rewritten. One on
 * a line the change deletes is left out, as the change leaves it out.
 * → KEY: a cell the change's command moved as it was made has its formula rewritten as the command did it (a sort's
 *   shifted as when copied); one that arrived after the command was first made (`follows`) never went through it, and
 *   its references follow the cells they read (`followedCell`). One of those whose references have nowhere to follow
 *   to is left out too: the caller doesn't make the change (`apartThrough`).
 * @param arrived - by `cellKey`, each with what it holds now (null: nothing) and anything else kept beside it
 * @param sheets - the spreadsheet the change is done on (its sheets' ids and names)
 * @param op - the change
 * @param follows - whether a cell arrived after the change's command was first made; none did for the command itself
 */
export function arrivedThrough<T extends { cell: CellData | null }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, op: LineOp, follows: (entry: T) => boolean = () => false): Map<string, T> {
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
export function apartThrough<T extends { cell: CellData | null }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, op: LineOp, follows: (entry: T) => boolean): Map<string, T> {
	return new Map([...arrived].filter(([key, entry]) => follows(entry) && entryThrough(key, entry, sheets, op, true) === readsApart))
}

/**
 * @description The cells that arrived from elsewhere (`SheetSession`'s, by `cellKey`) with an input typed after the
 * command of `op` was first made that `op`, done now by an undo or redo, takes away: on a line it deletes. The rows a
 * Remove duplicates emptied, its undo deleting them to put the duplicates back, and a duplicate's row, its redo removing
 * it again; the lines an insertion added, its undo deleting them, and those a deletion took, its redo deleting them
 * again. Each by its key now, as it is shown.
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
export function takenAwayThrough<T extends { cell: CellData | null }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, op: LineOp, follows: (entry: T) => boolean): Map<string, T> {
	return new Map([...arrived].filter(([key, entry]) => !!entry.cell?.input && follows(entry) && entryThrough(key, entry, sheets, op, true) === null))
}

/**
 * @description For an undo or redo of a command (a structural change): whether a cell that arrived holds what the
 * command, or its undo, last left there, as the command made it: his formula, which a sort shifted as when copied, cleared
 * elsewhere and put back. Nothing in it is anybody else's, so it goes through the undo or redo as if it had never been
 * changed (`arrivedThrough`'s `follows` is false for it). What was typed is asked, never how it came to be there: the
 * same typed again by hand counts, as in 0.8.0; and emphasis alone is no difference (`typedChanged`).
 * → GOTCHA: that the command made it is asked too, not only that it is what was left there. A formula typed after a sort
 *   follows its cells through the sort's undo and redo, so it is what the redo left there and the sort never shifted it:
 *   undone as copied, it read another row (`arrived-taken-back.test.ts`, the last two guards).
 * @param sheets - the spreadsheet shown now (the undo or redo is done on it)
 * @param change - what the undo or redo does: the command, or its inverse
 * @param command - the command, as it was made
 * @param back - an undo (else a redo)
 * @param from - the cells the command was last made from: for an undo its step, for a redo what its undo gave
 * @param made - the cells the command last made of them
 * @returns the question, asked of each cell as it is shown now
 */
export function leftByCommand(sheets: Spreadsheet, change: LineOp, command: LineOp, back: boolean, from: Spreadsheet, made: Spreadsheet): (cell: CellData) => boolean {
	const fromCells = byKey(from.cells)
	const madeCells = byKey(made.cells)
	return (cell) => {
		const here = cellKey(cell)
		const moved = movedCell(sheets, { sheet: cell.sheet, cell: cell.cell }, change)
		const there = moved ? cellKey(moved) : ''
		const was = fromCells.get(back ? there : here)
		const commanded = madeCells.get(back ? here : there)
		if (typedChanged(cell.input, (back ? commanded : was)?.input)) return false
		return !typedChanged(commanded?.input, was && movedCell(from, was, command)?.input)
	}
}

/**
 * @description Where `op`, done now, takes one cell that arrived (`arrivedThrough`), or null where it deletes it: a
 * cell gone (null) by its key's address.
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
function entryThrough(key: string, entry: { cell: CellData | null }, sheets: Spreadsheet, op: LineOp, follows = false): CellData | null | typeof readsApart {
	const sheet = key.slice(0, key.lastIndexOf('!'))
	const address = key.slice(key.lastIndexOf('!') + 1)
	const through = throughChange(sheets, entry.cell ?? { sheet, cell: address }, op, follows)
	return through.apart ? readsApart : through.cell
}

/**
 * @description For an undo of a command (a structural change): the cells that arrived since its step whose
 * input is still the one the command made of the step's own, only restyled or commented since, where taking them back
 * through the inverse doesn't give that input back (a reference the command made `#REF!`): each the step's own input,
 * inside the emphasis that arrived. By their keys in the step.
 * → KEY: the guard. Only where the step holds an input at that place, and the command makes the arrival's typed input
 *   of it (`movedCell`). It keeps what another device typed since the command: Basia's value over the `#REF!` cell, or
 *   over a cell the command moved, stays hers (`arrived-formula-refs.test.ts`, "the #REF! restore's guard"); the
 *   command never made that input, and the step's would erase it. A cell with no input in the step was typed after the
 *   command too.
 *   So was Arthur's own formula typed after his sort and restyled elsewhere (review 1's 🟡1): his typing's undo leaves it,
 *   told, so the sort's undo meets it.
 * → GOTCHA: the guard asks what the command left there, never when the input last arrived typed. Asked by its count
 *   (`ArrivedCell.typedAt` after the command), as before, her own undo putting back the `#REF!` the command made read
 *   as fresh typing: Arthur's undo of the deletion then left `=#REF!*10`, on every device, unsaid. And two checks over one
 *   hazard left neither testable (coordinator, undo-fix Call 1 (a): keep the guard, drop `asMade`).
 * → NOTE: before 0.6.1 such a cell kept the `#REF!` through the undo, on every device, unsaid: one
 *   made bold or commented elsewhere since (the checked fuzz's comment mode, seeds 386 and 904).
 * @param arrived - by `cellKey` as shown now, each with what it holds now and the count it last arrived at
 * @param sheets - the spreadsheet shown now (the inverse is done on it)
 * @param inverse - the command's inverse, as the undo does it
 * @param step - the step undone to
 * @param command - the command, as it was made from the step
 * @param since - the step's count: only what arrived after it
 * @returns each such cell's input, by its key in the step
 */
export function stepInputsBack<T extends { cell: CellData | null; at: number }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, inverse: LineOp, step: Spreadsheet, command: LineOp, since: number): Map<string, string> {
	const stepCells = byKey(step.cells)
	const back = new Map<string, string>()
	for (const [key, entry] of arrived) {
		if (entry.at <= since || !entry.cell?.input) continue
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
 * @description For an undo or redo of a command (a structural change): the cells that arrived since its step
 * whose input the command changes (a reference it rewrites, one it makes `#REF!`) and that come out otherwise than the
 * undo or redo would leave them, changed elsewhere since: the undo doesn't give back what such a cell held before the
 * command, the redo doesn't make the command's change to it. By their keys as the undo or redo leaves them. Told
 * (`changesNotMadeNotice`); the rest is made. (O-arrived-undo-noop, Q3.)
 * → NOTE: never a cell the command only moved (a sorted value): it goes where the step has it. Nor one
 *   only restyled or commented elsewhere: its input comes out as the undo or redo would leave it (`stepInputsBack`), so
 *   no separate "changed elsewhere" check is asked, which could only agree.
 * → GOTCHA: that holds only while what the command makes of a cell is judged as the doing judges it. A redo reads it
 *   from its own step, which holds what arrived before the command's undo; an undo from what the command's last doing
 *   made (`made`: the command, or its last redo). Re-derived with `movedCell` it was a formula typed after a sort or
 *   Remove duplicates shifted as copied, where the redo follows its cells instead: so a redo named a cell only made bold
 *   since, though it made its change (review 1-noop delta, R1 🔴1), and an undo after that redo named her formula the
 *   redo had only moved, retyped since, as not given back (the checked fuzz, fr seeds 174 and 183 at 47089487;
 *   coordinator: defect B).
 * → GOTCHA: a redo names only a cell whose content it leaves as it was. Her formula reading a column it deletes, or a
 *   row it moves, is rewritten by the redo (`#REF!`, or a reference that followed): the redo made its change to it, and
 *   "didn't make its change" was false (review 1-noop, R1; coordinator). An undo needs no such check: it says what it
 *   didn't give back, and names only a cell that doesn't hold that, rewritten or not.
 * @param arrived - by `cellKey` as shown before the undo or redo, each with what it holds now and the count it last
 *   arrived at
 * @param sheets - the spreadsheet shown before the undo or redo
 * @param change - how the undo or redo moves cells: the command's inverse, or the command
 * @param before - what the command was made from: the step (an undo), or what the command's undo gave (a redo,
 *   `SheetSession`'s `Snapshot.undoneTo`)
 * @param back - an undo (else a redo)
 * @param target - the spreadsheet the undo or redo leaves
 * @param since - the step's count: only what arrived after it
 * @param made - what the command made: for an undo, the spreadsheet its last doing left (`SheetSession`'s
 *   `Snapshot.madeTo`), by its keys then, which are those shown before the undo; for a redo, the step it goes to
 *   (`Snapshot.spreadsheet`), what the command made with what arrived before its undo, by its keys after the redo
 * @returns their keys in `target`
 */
export function changesNotMade(arrived: ReadonlyMap<string, { cell: CellData | null; at: number }>, sheets: Spreadsheet, change: LineOp, before: Spreadsheet, back: boolean, target: Spreadsheet, since: number, made: Spreadsheet): string[] {
	const beforeCells = byKey(before.cells)
	const madeCells = byKey(made.cells)
	const shown = byKey(target.cells)
	const now = byKey(sheets.cells)
	const keys: string[] = []
	for (const [key, entry] of arrived) {
		if (entry.at <= since) continue
		const placed = entryThrough(key, entry, sheets, change)
		if (!placed || placed === readsApart) continue
		const at = cellKey(placed)

		// (The cell as the command was made from it, and what the command makes of it: only a cell it changes.)
		const was = beforeCells.get(back ? at : key)
		if (!was?.input) continue
		const commanded = madeCells.get(back ? key : at)
		if (typedOf(commanded?.input) === typedOf(was.input)) continue

		const wanted = back ? was.input : commanded?.input
		const after = typedOf(shown.get(at)?.input)
		if (after === typedOf(wanted)) continue
		// (A redo names only a cell it left as it was. One it rewrote, a reference made `#REF!` or one that followed, had
		// its change made: "didn't make its change" would be false.)
		if (!back && after !== typedOf(now.get(key)?.input)) continue
		keys.push(at)
	}
	return keys
}

/**
 * @description What the person whose undo or redo of a command couldn't change some cells as it would (`changesNotMade`)
 * is told, in the sentences the coordinator approved. The rest of it is made. An undo didn't give back what they held
 * before the change; a redo didn't make its change to them.
 * → GOTCHA: never who changed them, nor "at the same moment" (`readsApartNotice`); and no instruction.
 * @param back - an undo (else a redo)
 * @param cells - each cell, where it is shown after the undo or redo (`Sheet 1!C2`)
 * @example changesNotMadeNotice(true, ['Sheet 1!C2']) // → "Your undo didn't give back what Sheet 1!C2 held before the change: it was changed elsewhere after the change was made."
 */
export function changesNotMadeNotice(back: boolean, cells: readonly string[]): string {
	const one = cells.length === 1
	const what = one ? cells[0] : `${cells.length} cells`
	const was = one ? 'it was' : 'they were'
	const list = one ? '' : `: ${cellList(cells)}`
	if (back) return `Your undo didn't give back what ${what} held before the change: ${was} changed elsewhere after the change was made${list}.`
	return `Your redo didn't make its change to ${what}: ${was} changed elsewhere after the change was undone${list}.`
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
	const which = cellList(formulas.map(({ value, at }) => `${typedOf(value)} at ${at}`), 'formula')
	const read = one
		? "a formula reads, and the formula can't be rewritten to keep reading them as it does now"
		: `${formulas.length} formulas read, and the formulas can't be rewritten to keep reading them as they do now`
	return `your ${step} wasn't made: it would move or take away cells ${read}: ${which}.`
}

/**
 * @description What the person whose undo or redo wasn't made because it would take away values put in those cells since
 * (`takenAwayThrough`) is told: which values, and where each is. Format v1 holds nothing aside, so the step isn't made.
 * An undo's came after the change was made, a redo's after it was undone.
 * → GOTCHA: never where the values came from, nor "at the same moment" (`readsApartNotice`); and no instruction.
 * → GOTCHA: never "typed" since. At rest a value may have come there with its record, rows deleted above it elsewhere, and
 *   was typed long before (the designer's comparison).
 * @param back - an undo (else a redo)
 * @param values - each value, as typed, and where it is shown (`Sheet 1!A4`); quoted without the Markdown of its emphasis
 *   (`**d**` as `d`), as `readsApartNotice` quotes a formula
 */
export function takenAwayNotice(back: boolean, values: readonly { value: string; at: string }[]): string {
	const what = values.length === 1 ? 'a value put in this cell' : `${values.length} values put in these cells`
	const which = cellList(values.map(({ value, at }) => `${typedOf(value)} at ${at}`), 'value')
	return `your ${back ? 'undo' : 'redo'} wasn't made: it would take away ${what} after the change was ${back ? 'made' : 'undone'}: ${which}.`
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
