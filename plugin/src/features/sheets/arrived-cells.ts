/*
	──────────────────────────────
	  Undo past others' changes
	──────────────────────────────
	What lets undo and redo keep working after another device's change arrives (`SheetSession.load`): the
	cells that change touched, and an older version of the spreadsheet with those cells brought up to date.
	Undo then takes back this person's own steps and never writes an older part of a cell over one someone else
	changed since. Pure.

	→ KEY: undo goes back on this person's work, never on someone else's. In an undo or redo of a step that isn't a
	  structural change, each part of a cell another device changed since the step (its input, each style or
	  number-format key, each comment thread) is theirs, as it is now, and every other part is the step's
	  (`cellSinceStep`): this person's typing goes back where they only commented or restyled it. A number format changed
	  since stays whole where the step's would put another `kind` under the other's settings. A structural change's
	  step takes such a cell through whole (`arrivedThrough`), the input the command made `#REF!` put back
	  (`stepInputsBack`).
	→ NOTE: before 0.6.1 every step took such a cell whole: an undo of this person's typing did nothing to a cell only
	  commented, restyled or formatted elsewhere since, and used the step up, unsaid (O-arrived-undo-noop).
	→ NOTE: a cut and paste is a step of cells too, as in 0.8.0: nothing changed elsewhere since is taken through it. What
	  below takes a cell through a cut (`CellsMove`) is asked by nothing now (op-replay.ts).
	→ NOTE: only cells. A change to anything else (sheets, named ranges, charts, the header) is reported as
	  null, and the session then clears its history as before: those are rare, and undoing past them would
	  need a merge of the whole spreadsheet per step.
	→ NOTE: imports own-changes.ts for `throughChange`, which imports `typedChanged` from here: a cycle of function
	  declarations, each called only once both are loaded.
*/

import { emphasisLayers, emphasisOf, wrapInEmphasis, type Emphasis } from './emphasis'
import { unwrapEmphasis, type EmphasisMark } from './engine/input'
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
 * @description The parts of a cell another device can change on their own, each with its value: its input, each key
 * of its style (`style.bold`) and of its number format (`format.kind`), as `mergeSheets` merges them, and any other
 * field by its name. Never its address, nor its comments, which go by thread (`threadsChanged`). An empty input is none.
 * @param cell - the cell (absent or null: it has no parts)
 * @example cellParts({ sheet: 's1', cell: 'B2', input: 'mine', style: { underline: true } }) // → input: 'mine', style.underline: true
 */
export function cellParts(cell: CellData | null | undefined): Map<string, unknown> {
	const parts = new Map<string, unknown>()
	if (!cell) return parts
	for (const [field, value] of Object.entries(cell)) {
		if (field === 'sheet' || field === 'cell' || field === 'comments' || value === undefined) continue
		if (field === 'input') {
			if (value !== '') parts.set(field, value)
		} else if ((field === 'style' || field === 'format') && isRecord(value)) {
			for (const [key, inner] of Object.entries(value)) if (inner !== undefined) parts.set(`${field}.${key}`, inner)
		} else parts.set(field, value)
	}
	return parts
}

/** Whether a value is a plain object (a style, a number format), not a list. */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * @description Which parts (`cellParts`) of each cell that arrived (`arrivedCells`) arrived changed: those whose value
 * differs from what was shown there before (`SheetSession`'s `ArrivedCell.partsAt`).
 * @param before - the spreadsheet shown before another device's change
 * @param changed - the cells that change touched, by `cellKey` (null: it says nothing now)
 * @returns by key, the names of its parts that changed
 */
export function changedParts(before: Spreadsheet, changed: ReadonlyMap<string, CellData | null>): Map<string, Set<string>> {
	const old = byKey(before.cells)
	const parts = new Map<string, Set<string>>()
	for (const [key, cell] of changed) {
		const was = cellParts(old.get(key))
		const now = cellParts(cell)
		const names = new Set([...was.keys(), ...now.keys()])
		parts.set(key, new Set([...names].filter((name) => canonical(was.get(name)) !== canonical(now.get(name)))))
	}
	return parts
}

/**
 * @description The comment threads another device's change moved: put on a cell, taken off every cell, or moved to
 * another cell or to another spot on its own. Each with whether it is on a cell after (`SheetSession`'s `#threads`).
 * @param before - the spreadsheet shown before the change
 * @param after - the spreadsheet with it
 */
export function threadsChanged(before: Spreadsheet, after: Spreadsheet): Map<string, boolean> {
	const anchors = (spreadsheet: Spreadsheet) =>
		new Map(spreadsheet.cells.flatMap((cell) => (cell.comments ?? []).map((comment) => [comment.thread, `${cellKey(cell)} ${canonical(comment)}`] as const)))
	const was = anchors(before)
	const now = anchors(after)
	const changed = new Map<string, boolean>()
	for (const thread of new Set([...was.keys(), ...now.keys()])) if (was.get(thread) !== now.get(thread)) changed.set(thread, now.has(thread))
	return changed
}

/** What arrived on one cell since the history began, as `SheetSession` notes it (`ArrivedCell`): enough to put it in part by part. */
export interface ArrivedParts {
	/** The cell as it is now; null when it says nothing. */
	cell: CellData | null
	/** The count (`SheetSession`'s `#arrivals`) each part (`cellParts`) last arrived changed at. */
	partsAt: ReadonlyMap<string, number>
	/** The count its input last arrived typed at (`typedChanged`): changed in what was typed, not only in its emphasis. */
	typedAt: number
}

/**
 * @description One cell changed elsewhere since an undo step that isn't a structural change's, as the undo
 * or redo puts it in: part by part (`cellParts`). A part changed elsewhere since the step is as it is now; every other
 * part is the step's. A comment thread moved elsewhere since (`threadsChanged`) is where it is now; the others are where
 * the step has them. An input whose emphasis alone changed elsewhere since is the step's own typed text in the marks
 * merged three ways (`inMarksSinceStep`): a mark the cell gained since the change from the step left it is on, one it
 * lost since is off, every other is the step's own (none where the step had no input: the emphasis has nothing to go
 * round).
 * A number format is key by key too, but its settings go with its `kind`: where any key of it changed elsewhere since
 * and the step's `kind` isn't the one now, whichever side changed the kind, the whole format is as it is now.
 * → KEY: the format's settings (decimals, currency, grouping, a custom code) mean nothing without its `kind`, which
 *   `formatNumber` reads first. Key by key, his percent undone after her 3 decimals on it left `{"decimals":3}`: no
 *   `kind`, so a typed `50%` showed 0.5 and a date its serial (R1's F1, review 1-noop; coordinator: F1 (d)). Her
 *   decimals were set on his kind, so the two stay together and the cell is left as it is (Call 2 says so where the
 *   format was all the step changed there). Where the kind is the same either way, key by key keeps a kind.
 * → KEY: whichever side changed the kind (coordinator, ratifying review 1-noop delta's 🟢), and her whole format, not
 *   her kind alone. His More decimals 1→2 undone after her Percent pick (its decimals still 2, so not a part she
 *   changed) would, key by key, be his 1 under her percent (R1's C1). Her kind alone, with the step's other settings,
 *   would put his USD under her percent where his Percent over a USD currency is undone after her decimal (R1's C4).
 * → KEY: no guard on that emphasis, where `stepInputsBack` has one, and none is wanted. The typed text there now is
 *   always what this step left. Two facts make it so:
 *   - The history is one stack: an undo takes the newest step (`History.undo`), and a step made clears what was left to
 *     redo (`History.push`). So every later step is undone before this one, and every earlier one redone before a redo.
 *   - The input didn't arrive typed since (`typedAt` ≤ `since`): what arrived changed its emphasis only (`typedChanged`).
 *   A guard comparing the two could only ever pass (review of 0.6.1, O-arrived-undo-noop). `stepInputsBack`'s exists for
 *   a formula typed after a structural change, which this never sees: those steps take such a cell whole.
 * @param key - its `cellKey`
 * @param step - the cell in the step (absent: none)
 * @param arrived - what arrived there
 * @param threadsAt - by thread, the count it last moved elsewhere at
 * @param since - the step's count: only what arrived after it is as it is now
 * @param left - the cell as the change between the step and now left it, where that change touched it: the step's own
 *   change for an undo, the undo's for a redo (`SheetSession`'s `Snapshot.touched`; null: it emptied the cell). Absent:
 *   that change left the cell as the step has it.
 * @returns the cell, or null where it says nothing
 * @example cellSinceStep('s1!B2', { sheet: 's1', cell: 'B2', input: 'old' }, { cell: { sheet: 's1', cell: 'B2', input: '**mine**' }, partsAt: new Map([['input', 3]]), typedAt: 0 }, new Map(), 2) // → input '**old**'
 */
export function cellSinceStep(key: string, step: CellData | undefined, arrived: ArrivedParts, threadsAt: ReadonlyMap<string, number>, since: number, left?: CellData | null): CellData | null {
	const theirs = cellParts(arrived.cell)
	const own = cellParts(step)
	const changedSince = (part: string) => (arrived.partsAt.get(part) ?? 0) > since
	const names = new Set([...own.keys(), ...theirs.keys()])
	const formatTheirs = [...names].some((part) => part.startsWith('format.') && changedSince(part)) && own.get('format.kind') !== theirs.get('format.kind')
	const parts = new Map<string, unknown>()
	for (const part of names) {
		const value = changedSince(part) || (formatTheirs && part.startsWith('format.')) ? theirs.get(part) : own.get(part)
		if (value !== undefined) parts.set(part, value)
	}

	if (changedSince('input') && arrived.typedAt <= since) {
		const typed = typedOf(step?.input)
		if (!typed) parts.delete('input')
		else parts.set('input', inMarksSinceStep(typed, step?.input, left === undefined ? step?.input : left?.input, arrived.cell?.input))
	}

	const movedSince = (thread: string) => (threadsAt.get(thread) ?? 0) > since
	const comments = [...(step?.comments ?? []).filter((comment) => !movedSince(comment.thread)), ...(arrived.cell?.comments ?? []).filter((comment) => movedSince(comment.thread))]

	const cell: CellData = { sheet: key.slice(0, key.lastIndexOf('!')), cell: key.slice(key.lastIndexOf('!') + 1) }
	const style: Record<string, unknown> = {}
	const format: Record<string, unknown> = {}
	for (const [part, value] of parts) {
		if (part.startsWith('style.')) style[part.slice('style.'.length)] = value
		else if (part.startsWith('format.')) format[part.slice('format.'.length)] = value
		else cell[part] = value
	}
	if (Object.keys(style).length) cell.style = style as CellData['style']
	if (Object.keys(format).length) cell.format = format as CellData['format']
	if (comments.length) cell.comments = comments
	return contentOf(cell) === null ? null : cell
}

/**
 * @description The step's typed text in the marks an undo or redo gives it where the cell's emphasis alone changed
 * elsewhere since (`cellSinceStep`): merged three ways, mark by mark, against the cell as the change from the step left
 * it. A mark the cell gained since is on, one it lost since is off, and every other is the step's own (coordinator,
 * Call 2 (a)). Written round the way it is now wherever the marks come out as they are now, so markers of hers (`__`
 * for bold, say) stay as she wrote them.
 * → GOTCHA: neither side alone. In the marks now only, her italic was lost where his typing over had dropped it (a cell
 *   opened on its input, its asterisks deleted) and she then made his value bold: the undo gave back her value bold, not
 *   italic, on every device (the checked fuzz, fr seed 929 at 47089487). In the step's marks with those now, a mark she
 *   took off his value since came back: typed over (`keepingEmphasis`), her `*x*` became his `*a3*`, she took the italic
 *   off, and the undo would have given back `*x*`.
 * @param typed - the step's typed text, inside no emphasis
 * @param step - the step's input
 * @param left - the input the change from the step left there (the step's own where it didn't touch the cell)
 * @param now - the input there now
 * @returns the input
 * @example inMarksSinceStep('x', '*x*', 'a3', '**a3**') // → '***x***': her italic, his typing having dropped it, and her bold since
 */
function inMarksSinceStep(typed: string, step: string | undefined, left: string | undefined, now: string | undefined): string {
	const [own, base, current] = [emphasisOf(step), emphasisOf(left), emphasisOf(now)]
	const marks: Emphasis = {}
	for (const mark of new Set([...Object.keys(own), ...Object.keys(base), ...Object.keys(current)]) as Set<EmphasisMark>) {
		const on = current[mark] !== base[mark] ? current[mark] : own[mark]
		if (on) marks[mark] = true
	}
	if (!now || emphasisLayers(marks).join() !== emphasisLayers(current).join()) return wrapInEmphasis(typed, marks)
	const { start, end } = unwrapEmphasis(now)
	return now.slice(0, start) + typed + now.slice(end)
}

/**
 * @description The cells changed elsewhere since an undo step that isn't a structural change's, each as
 * the undo or redo puts it in (`cellSinceStep`), for `withArrivedCells`.
 * @param arrived - by `cellKey`, what arrived on each cell and the count it last did (`at`)
 * @param step - the step gone to
 * @param threadsAt - by thread, the count it last moved elsewhere at
 * @param since - the step's count: only cells that arrived after it
 * @param left - the cells the change between the step and now changed, each as it left them (`changedCells`,
 *   `SheetSession`'s `Snapshot.touched`): the base an emphasis is merged against
 */
export function cellsSinceStep(arrived: ReadonlyMap<string, ArrivedParts & { at: number }>, step: Spreadsheet, threadsAt: ReadonlyMap<string, number>, since: number, left?: ReadonlyMap<string, CellData | null>): Map<string, CellData | null> {
	const stepCells = byKey(step.cells)
	const cells = new Map<string, CellData | null>()
	for (const [key, entry] of arrived) if (entry.at > since) cells.set(key, cellSinceStep(key, stepCells.get(key), entry, threadsAt, since, left?.has(key) ? (left.get(key) ?? null) : undefined))
	return cells
}

/**
 * @description The cells a change made here changed (not a structural change, whose cells keep no keys), each
 * as the change left it: those whose content differs between the two versions (`contentOf`), by `cellKey`, null where it
 * emptied one. What its undo or redo would change, and what an emphasis changed elsewhere since is merged against
 * (`SheetSession`'s `Snapshot.touched`).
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
 * @description The keys of the cells a change made here changed (`changedCells`).
 * @param before - the spreadsheet before the change
 * @param after - the spreadsheet with it
 */
export function cellsChangedBetween(before: Spreadsheet, after: Spreadsheet): Set<string> {
	return new Set(changedCells(before, after).keys())
}

/**
 * @description The cells an undo or redo leaves wholly as they are though its step would change them, because every part
 * of them the step would change was changed elsewhere since (`cellSinceStep`): another device typed over a value this
 * person typed, say. A cell partly put back is not one of them, nor one the change it goes back over never touched.
 * @param since - the cells changed elsewhere since the step, as the undo or redo puts them in (`cellsSinceStep`)
 * @param touched - the cells changed by the change this undo or redo goes back over, as last done (`changedCells`): the
 *   command itself, or the undo or redo that did it last (`SheetSession`'s `Snapshot.touched`), never the command's
 *   first doing once it was redone. The only ones it would change
 * @param step - the step gone to
 * @param current - the spreadsheet shown before the undo or redo
 * @returns their keys
 */
export function leftAsTheyAre(since: ReadonlyMap<string, CellData | null>, touched: ReadonlySet<string> | ReadonlyMap<string, unknown>, step: Spreadsheet, current: Spreadsheet): string[] {
	const stepCells = byKey(step.cells)
	const now = byKey(current.cells)
	const left = ([key, cell]: [string, CellData | null]) => touched.has(key) && contentOf(stepCells.get(key)) !== contentOf(now.get(key)) && contentOf(cell ?? undefined) === contentOf(now.get(key))
	return [...since].filter(left).map(([key]) => key)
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
	return `Your ${step} left ${cells.length} cells as they are: they were changed elsewhere ${when}: ${cells.join('; ')}.`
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
 *   of it (`movedCell`). It keeps what another device typed since the command: Basia's value over the `#REF!` cell, or
 *   over a cell the command moved, stays hers (`arrived-formula-refs.test.ts`, "the #REF! restore's guard"); the
 *   command never made that input, and the step's would erase it. A cell with no input in the step was typed after the
 *   command too.
 * → NOTE: it was written for Arthur's own formula typed after his sort and restyled elsewhere (review 1's 🟡1), kept
 *   through his own undo. That case is gone: an undo of his typing now takes it back first, part by part
 *   (`cellSinceStep`), so the command's undo meets what the command made.
 * → GOTCHA: the guard asks what the command left there, never when the input last arrived typed. Asked by its count
 *   (`ArrivedCell.typedAt` after the command), as before, her own undo putting back the `#REF!` the command made read
 *   as fresh typing: Arthur's undo of the deletion then left `=#REF!*10`, on every device, unsaid. And two checks over one
 *   hazard left neither testable (coordinator, undo-fix Call 1 (a): keep the guard, drop `asMade`).
 * → NOTE: before 0.6.1 such a cell kept the `#REF!` through the undo, on every device, unsaid: a deletion's or a cut's,
 *   made bold or commented elsewhere since (the checked fuzz's comment mode, seeds 386 and 904).
 * @param arrived - by `cellKey` as shown now, each with what it holds now and the count it last arrived at
 * @param sheets - the spreadsheet shown now (the inverse is done on it)
 * @param inverse - the command's inverse, as the undo does it
 * @param step - the step undone to
 * @param command - the command, as it was made from the step
 * @param since - the step's count: only what arrived after it
 * @returns each such cell's input, by its key in the step
 */
export function stepInputsBack<T extends { cell: CellData | null; at: number }>(arrived: ReadonlyMap<string, T>, sheets: Spreadsheet, inverse: CellChange, step: Spreadsheet, command: CellChange, since: number): Map<string, string> {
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
 * @description For an undo or redo of a command (a structural change or a cut): the cells that arrived since its step
 * whose input the command changes (a reference it rewrites, one it makes `#REF!`) and that come out otherwise than the
 * undo or redo would leave them, changed elsewhere since: the undo doesn't give back what such a cell held before the
 * command, the redo doesn't make the command's change to it. By their keys as the undo or redo leaves them. Told
 * (`changesNotMadeNotice`); the rest is made. (O-arrived-undo-noop, Q3.)
 * → NOTE: never a cell the command only moved (a cut's own cell, a sorted value): it goes where the step has it. Nor one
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
 *   cell it cuts, is rewritten by the redo (`#REF!`, or a reference that followed): the redo made its change to it, and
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
export function changesNotMade(arrived: ReadonlyMap<string, { cell: CellData | null; at: number }>, sheets: Spreadsheet, change: CellChange, before: Spreadsheet, back: boolean, target: Spreadsheet, since: number, made: Spreadsheet): string[] {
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
	const list = one ? '' : `: ${cells.join('; ')}`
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
