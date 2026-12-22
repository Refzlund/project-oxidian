/*
	──────────────────────────────
	  Undo past moved lines
	──────────────────────────────
	What another device's changes of rows and columns, or of anything besides cells, do to the undo history
	(`SheetSession.#keepHistory`, `#travel`), and what the person is told. A step of the history is the whole spreadsheet
	as it was, each cell at the address it had then; only cells changed elsewhere since are put into it
	(`arrived-cells.ts`), by address. So a row or column inserted, deleted, moved or sorted elsewhere since leaves the step
	out of place: gone back to, it put values beside other records (a sort undone after a row was inserted above), or
	changed nothing and said nothing (typing undone after the same). Pure.

	→ KEY: the history stays. The step is refused when it is asked for, said, and waits where it was, the older ones
	  behind it: each is judged only by what came after it, so the steps made since undo as ever.
	→ KEY: past anything besides cells changed elsewhere (`SheetSession.#settingsAt`) no step is gone to, whatever it or
	  that change is: 0.8.0 had ended the history there, so nothing can go wrong there that didn't then.
	→ GOTCHA: each narrower rule let one more through (the coordinator's ruling, 2026-12-22). As a file, a last row deleted
	  reads as that row emptied, and another record typed there next as that row typed over: his value came back beside
	  hers, unsaid. The rules tried: only a step that changed something besides cells itself; an empty row too; a row that
	  no longer holds what it did too, past which a formula he brought back still read her record.
	→ KEY: refused unless nothing moved, proved line by line (`movedPast`). Bound live, the changes of rows and columns
	  are known; at rest, or where one came without being named, they are judged from what the lines hold
	  (`judgeArrival`). So is every arrival: named changes never prove nothing else moved.
	→ KEY: past a change of rows or columns, a step puts back what it changed and nothing else: its cells (`onlyItsCells`),
	  and of what there is besides cells only the parts it changed itself (`besidesCells`). Where lines place such a part
	  (`placed`) and any were changed elsewhere since, it isn't gone to, even where they were put back.
	→ KEY: every sentence is true on the device that shows it. It names what changed elsewhere, never who changed it nor
	  "at the same moment", which this device can't tell; and where a row's content was, never where it is: what a change
	  did elsewhere may have been taken back since.
	→ GOTCHA: at rest, a change of only empty rows or columns isn't in the note's text at all, so nothing here can see it.
	→ GOTCHA: the judge can't tell a row that moved from one whose content was typed again on another (Milk and Eggs in a
	  list retyped as Bread and Milk): it refuses for both, and never says a row moved. It reads a whole record cut and
	  pasted so too, and a whole row pasted over another as doubt. Rows alike in every cell, one of them moved, read as
	  unmoved.
	→ NOTE: a stopgap (0.6.1). The next format round takes a step through the changes made elsewhere, so that these undos
	  can be made; then this file goes, but for what is told of a change beyond cells.
*/

import { columnName, maxCols, maxRows, parseCell, parseRange } from './address'
import { byKey, canonical, cellKey, changedCells, contentOf, typedCells, withArrivedCells } from './arrived-cells'
import { unwrapEmphasis } from './engine/input'
import { formulaRanges, formulaShape, relativeFormula, type FormulaRange } from './engine/refs'
import { isValuesLine, knowsLine } from './format'
import type { CellData, SheetData, Spreadsheet } from './model'
import { replayOp } from './op-replay'
import type { LineOp } from './sheet-ops'

/** Rows or columns. */
type Axis = 'row' | 'col'

/**
 * What another device's change that wasn't named did to one tab's lines, as far as they show it (`judgeArrival`).
 * - whole: a line's old content is found in another line.
 * - part: a line's old content in the columns that changed (rows, for a column) is.
 * - doubt: every cell of a line changed, so it may have moved.
 */
export interface JudgedMove {
	kind: 'whole' | 'part' | 'doubt'
	axis: Axis
}

/**
 * Where the lines stand: the same object only while this device changed none itself, and again once its change is
 * undone. A change named in one is read in another only where it is known what it is there (`carriedThrough`).
 */
export type LineFrame = object

/** One change made elsewhere that moved lines of a tab, or may have (`SheetSession.#moves`). */
export interface MoveElsewhere {
	/** The count (`SheetSession.#arrivals`) it arrived at: only steps from before it are judged by it. */
	at: number
	/** The tab, by id. */
	sheet: string
	/** What the lines showed; or, for a change that was named, that change as it reads in each frame it is known in. */
	by: JudgedMove | Map<LineFrame, LineOp>
}

/** The change that keeps a step from being gone to (`movedPast`). */
export interface MovedPast {
	by: LineOp | JudgedMove
	/**
	 * What of the step it leaves out of place: its values, or its other changes where it changed nothing typed (a size, a
	 * look, a comment); or, where it moved nothing the step writes, only lines on another tab, a formula or a chart the step
	 * brings back that reads them.
	 */
	harms: 'values' | 'changes' | 'formula' | 'chart'
}

/** What going to a step changes, as `movedPast` reads it (`reachOf`). */
export interface StepReach {
	/** The tabs, for the names formulas read them by. */
	sheets: readonly SheetData[]
	/** Every cell there was on the other side of the change it takes back or makes again, and those it brings back. */
	held: ReadonlySet<CellData>
	/** The cells it brings back, as the step has them. */
	back: readonly CellData[]
	/** The tabs it writes on, by id. */
	tabs: ReadonlySet<string>
	/** What it changes besides cells (`changedSettings`), but for what its own change of lines moves along. */
	settings: ReadonlySet<string>
	/** Whether anything typed is among what it changes: only then can a value end up in a wrong place. */
	typed: boolean
	/** Whether a chart comes back with it, one gone since or one as it was: an undo of adding one only takes it away. */
	chartBack: boolean
	/** The change of lines it makes itself, when it is one. */
	own?: LineOp
}

/*
	──────────────────────────────
	   Nothing moved, proved
	──────────────────────────────
*/

/**
 * @description What going to a step changes, from both sides of the change it takes back or makes again. An insertion or
 * deletion of lines brings back only the cells on the lines it puts in: every other is there, as it reads now.
 * @param step - the spreadsheet the step has
 * @param other - the spreadsheet on the other side of that change, its lines standing as they do now
 * @param change - what else is known of the change: the lines it moves itself, what it changed besides cells
 *   (`changedSettings`), and the cells it touched, as it left them (`Snapshot.touched`): by address they are other cells
 *   now, where lines moved since
 * @param charts - the charts there are now
 */
export function reachOf(step: Spreadsheet, other: Spreadsheet, change: { own?: LineOp; settings?: ReadonlySet<string>; touched?: ReadonlyMap<string, CellData | null> }, charts: Spreadsheet['charts'] = other.charts): StepReach {
	const { own } = change
	const settings = own ? changedSettings(replayOp({ ...other, cells: [] }, own), step) : (change.settings ?? new Set<string>())
	const changed = changedCells(step, other)
	const putIn = (cell: CellData) => {
		if (own?.kind !== 'lines') return changed.has(cellKey(cell))
		const line = cell.sheet === own.sheet ? parseCell(cell.cell)?.[own.axis] : undefined
		return line !== undefined && line >= own.at && line < own.at + own.count
	}
	const back = step.cells.filter(putIn)
	const tabs = new Set([...changed.keys()].map(tabOfKey))
	if (own) tabs.add(own.sheet)
	const typed = !!own || typedCells(step, change.touched ?? changed).size > 0
	const shown = new Set(charts.map(({ chart }) => chart))
	const chartsStay = step.charts.length < shown.size && step.charts.every(({ chart }) => shown.has(chart))
	return { sheets: other.sheets, held: new Set([...other.cells, ...back]), back, tabs, settings, typed, chartBack: settings.has('charts') && !chartsStay, ...(own && { own }) }
}

/**
 * @description The change made elsewhere that keeps a step from being gone to: the first that moved a line, or may have,
 * of a tab the step writes on, else one of lines that the formulas it brings back read on another. None where every
 * line up to the last the spreadsheet had anything on, or read, is where it was: nothing was changed but beyond it, or
 * each change was taken back exactly. A change on a tab the step neither writes on nor reads keeps it from nothing.
 * But one that changed something besides cells that lines place is kept by any change of those, taken back or not
 * (`placedByLines`; ruling, 2026-12-22).
 * → GOTCHA: "taken back" is every line in its place, never as many lines as before: a block moved down and up again by
 *   other bounds leaves two rows swapped.
 * → GOTCHA: what lines place is not back once they are: a named range or a filter that lost its last row to a deletion
 *   doesn't grow again as the row is put in. Taken through her deletion and her undo of it, which had come as one
 *   arrival, his undo of a frozen row left a range a row short and its sum wrong, on both devices, unsaid (review of
 *   67e177f1, 🔴1). Only her own undo knows how to give that back.
 * @param step - the step
 * @param moves - the changes since it, oldest first
 * @param frame - where the lines stand now: the changes are read as they are in it
 * @returns null where the step can be gone to
 */
export function movedPast(step: StepReach, moves: readonly MoveElsewhere[], frame: LineFrame): MovedPast | null {
	const tabs = [...new Set(moves.map((move) => move.sheet))]
	const { own, settings } = step
	const written = step.typed ? 'values' : 'changes'
	// (A change named, as it reads here, where that is known.)
	const known = ({ by }: MoveElsewhere) => (by instanceof Map ? by.get(frame) : undefined)
	const moving = (sheet: string, writes: boolean): LineOp | JudgedMove | null => {
		const last = { row: -1, col: -1 }
		for (const axis of ['row', 'col'] as const) last[axis] = lastReached(writes ? step.held : step.back, step.sheets, sheet, axis, writes)
		if (own?.sheet === sheet) last[axisOf(own)] = Math.max(last[axisOf(own)], lastLine(own))
		const ops: LineOp[] = []
		for (const move of moves.filter((one) => one.sheet === sheet)) {
			const op = known(move)
			const by = move.by instanceof Map ? [...move.by.values()][0] : move.by
			if (op) ops.push(op)
			// (Not known as it reads here, or only judged: it can't be shown to have moved nothing.)
			else if (writes || last[axisOf(by)] >= 0) return by
		}
		return firstMoving(ops, 'row', last.row) ?? firstMoving(ops, 'col', last.col)
	}
	for (const sheet of tabs) {
		const by = step.tabs.has(sheet) ? moving(sheet, true) : null
		if (by) return { by, harms: written }
	}
	for (const sheet of tabs) {
		const by = moving(sheet, false)
		if (by) return { by, harms: 'formula' }
	}
	const lost = moves.find((move) => placedByLines(settings, move))
	return lost ? { by: lost.by instanceof Map ? [...lost.by.values()][0] : lost.by, harms: step.chartBack ? 'chart' : 'changes' } : null
}

/**
 * @description Of changes done one after another, the first that moved or deleted a line, unless together they leave
 * every line up to `last` where it was.
 * @param ops - the changes, all on one tab
 * @param last - the last line that matters; none after it is looked at
 */
function firstMoving(ops: readonly LineOp[], axis: Axis, last: number): LineOp | null {
	const along = ops.filter((op) => axisOf(op) === axis)
	if (!along.length || last < 0) return null
	// (Past every line the changes name, all move alike: one stands for them.)
	const named = along.reduce((sum, op) => Math.max(sum, lastLine(op)) + (op.kind === 'lines' ? Math.abs(op.count) : 0), 0)
	const lines = Array.from({ length: Math.min(last, named + 1) + 1 }, (_, line) => line)
	const inPlace = (through: readonly LineOp[]) => lines.every((line) => through.reduce<number | null>(lineThrough, line) === line)
	// (A sort moves only some columns, so the rest go through the other changes alone. Two over other columns are never
	// one taken back by the other, though each row would seem to be.)
	const sorts = along.filter((op) => op.kind === 'rows')
	const together = sorts.every((op) => op.cols.join() === sorts[0].cols.join())
	if (together && inPlace(along) && (!sorts.length || inPlace(along.filter((op) => op.kind !== 'rows')))) return null
	return along.find((op) => !inPlace([op])) ?? along[0]
}

/** Whether a change is of rows or of columns. */
const axisOf = (by: LineOp | JudgedMove): Axis => (by.kind === 'rows' ? 'row' : by.axis)

/** Where `op` takes a line (a row or a column, as `op` changes), or null where it deletes it, or it was deleted before. */
function lineThrough(line: number | null, op: LineOp): number | null {
	if (line === null) return null
	if (op.kind === 'rows') {
		const to = op.order[line - op.first] ?? line
		return to < 0 ? null : to
	}
	if (op.kind === 'lines') {
		if (line < op.at) return line
		return op.count < 0 && line < op.at - op.count ? null : line + op.count
	}
	if (line >= op.at && line < op.at + op.count) return op.to + line - op.at
	const without = line >= op.at + op.count ? line - op.count : line
	return without >= op.to ? without + op.count : without
}

/** The last line `op` names. */
function lastLine(op: LineOp): number {
	if (op.kind === 'rows') return op.order.reduce((last, to) => Math.max(last, to), op.first + op.order.length - 1)
	return op.kind === 'move' ? Math.max(op.at, op.to) + op.count - 1 : op.at + Math.abs(op.count) - 1
}

/**
 * @description The last row or column of a tab that a formula of `cells` reads, or, with `held`, that any of them is on:
 * -1 where there is none.
 * @param sheets - the tabs, for the names formulas read them by
 */
function lastReached(cells: Iterable<CellData>, sheets: readonly SheetData[], sheet: string, axis: Axis, held: boolean): number {
	const idOf = new Map(sheets.map((s) => [s.name.toLowerCase(), s.sheet]))
	let last = -1
	for (const cell of cells) {
		if (held && cell.sheet === sheet && contentOf(cell) !== null) last = Math.max(last, parseCell(cell.cell)?.[axis] ?? -1)
		if (!cell.input?.includes('=')) continue
		for (const read of formulaRanges(cell.input)) if ((read.sheet === undefined ? cell.sheet : idOf.get(read.sheet.toLowerCase())) === sheet) last = Math.max(last, lastRead(read, axis))
	}
	return last
}

/**
 * @description The last row (column) a formula's reference is written with: moved, the reference reads other cells. A
 * reference to whole columns (`B:B`) has none, for rows: whichever move, it reads the same column. One open at its end
 * (`B2:B`) has the row it begins at.
 */
function lastRead({ range, text }: FormulaRange, axis: Axis): number {
	if (range.end[axis] < (axis === 'row' ? maxRows : maxCols) - 1) return range.end[axis]
	const whole = axis === 'row' ? /^\$?[a-z]+:\$?[a-z]+$/i : /^\$?\d+:\$?\d+$/
	return whole.test(text.slice(text.lastIndexOf('!') + 1)) ? -1 : range.start[axis]
}

/**
 * @description A change made elsewhere as it reads once this device's own change of lines `own` is done or undone, or
 * null where that isn't known: only one wholly after the lines `own` names is, moved with them.
 */
export function carriedThrough(op: LineOp, own: LineOp): LineOp | null {
	if (op.sheet !== own.sheet) return op
	if (axisOf(op) !== axisOf(own)) return op.kind === 'rows' || own.kind === 'rows' ? null : op
	const first = op.kind === 'rows' ? op.first : op.kind === 'move' ? Math.min(op.at, op.to) : op.at
	if (first <= lastLine(own)) return null
	if (own.kind !== 'lines') return op
	const { count } = own
	if (op.kind === 'rows') return { ...op, first: op.first + count, order: op.order.map((to) => (to < 0 ? to : to + count)) }
	return op.kind === 'move' ? { ...op, at: op.at + count, to: op.to + count } : { ...op, at: op.at + count }
}

/**
 * @description The columns filled elsewhere since beside the rows a sort or Remove duplicates of this device's own would
 * reorder, undone or done again: it moves the cells of its own columns, so theirs would stay and stand beside other
 * records. Only on rows it moves, only cells empty when it was last made or undone, and only in a column that touches its
 * own, or through other filled ones: past an empty column is another table, as where a sort's range is picked
 * (`dataRegion`).
 * → NOTE: whether such a column belongs to the rows can't be told (notes do, numbers standing beside the list don't), and
 *   a guess is never made unsaid: the step isn't made (`filledBesideNotice`).
 * @param now - the spreadsheet shown
 * @param made - the spreadsheet as the command left it, or its undo
 * @param op - what the undo or redo would do
 * @returns the columns, from the left
 */
export function filledBeside(now: Spreadsheet, made: Spreadsheet, op: LineOp): number[] {
	if (op.kind !== 'rows') return []
	const [first, last] = [op.first, op.first + op.order.length - 1]
	const [from, to] = op.cols
	const had = byKey(made.cells)
	const filled = new Set<number>()
	const since = new Set<number>()
	for (const cell of now.cells) {
		const at = cell.sheet === op.sheet && cell.input ? parseCell(cell.cell) : null
		// (The row above them too: a title there joins its column to the table.)
		if (!at || at.row < first - 1 || at.row > last) continue
		filled.add(at.col)
		if (at.row >= first && op.order[at.row - first] !== at.row && !had.get(cellKey(cell))?.input) since.add(at.col)
	}
	let [left, right] = [from, to]
	while (filled.has(left - 1)) left--
	while (filled.has(right + 1)) right++
	return [...since].filter((col) => (col >= left && col < from) || (col > to && col <= right)).sort((a, b) => a - b)
}

/*
	──────────────────────────────
	  Lines, judged by content
	──────────────────────────────
	Two versions of a tab say what each cell holds, not what was done. A line's old content found whole in another line
	that didn't hold it, and whose own content left it (or that had none), looks moved. So do parts of lines that changed
	places, in the columns that changed: a sort that left a column out. A line of two or more filled cells, every one
	changed and some still filled, is in doubt: a row inserted, deleted or sorted whose cells were also rewritten looks
	exactly so.

	→ GOTCHA: a formula moved with its line is rewritten by the move, so lines are compared twice: with formulas in their
	  relative form (`relativeFormula`), and with every reference left out (`formulaShape`), for one that reads lines that
	  stayed: a total moved down by an empty row put in above it. Neither alone sees every move: with the references left
	  out, rows of nothing but lookups are all alike. A value is compared as it was typed, inside any emphasis.
	→ GOTCHA: the receiving line's own content must have left it. A cut undone, put back beside what stayed on its line,
	  is a change of cells: taken for a move, it held back the undo after every undo of a cut elsewhere.
	→ GOTCHA: a part counts only where lines changed places: the line it left holds another's. Alone in another line it is
	  what a cut and paste of a few cells looks like.
	→ NOTE: a known limit: a part of one cell is no part. So one column sorted by itself, its rows' other cells left where
	  they were, reads as typing, and an undo past it is made. Counting one cell would catch it, but held back ordinary
	  undos where two people each fill a column of a few repeated values down the rows (Yes, No).
	→ NOTE: a line wholly emptied is not in doubt by itself. It reads the same as the last line deleted, which moves nothing.
	  With an empty line filled at once, one that still holds a cell of it, it is: a line moved and typed in looks so. Where
	  they share nothing, a record was cleared and another typed, or a line moved and every cell of it rewritten, which
	  nothing here can recognise: the undo is made.
*/

/** What one line's filled cells hold, comparable wherever the line is, each by its place across the line. */
type LineContent = Map<number, string>

/** What the changed lines of a tab hold, by index: one holding nothing typed isn't there. */
type LineContents = ReadonlyMap<number, LineContent>

/** How a formula at a row and column is written to be compared with one elsewhere. */
type ReadFormula = (input: string, row: number, col: number) => string

/**
 * @description Judges whether a change made elsewhere moved lines, from the lines its changed cells are on.
 * @param before - the spreadsheet shown before it, with what was named of it already done
 * @param after - the spreadsheet with it
 * @param changed - the cells that differ between them, by `cellKey` (`arrivedCells`)
 * @returns by tab, what says lines of it moved, or may have; a tab whose cells only changed isn't there
 */
export function judgeArrival(before: Spreadsheet, after: Spreadsheet, changed: ReadonlyMap<string, CellData | null>): Map<string, JudgedMove> {
	const judged = new Map<string, JudgedMove>()
	// (One cell can't have moved: the place it left and the one it went to both change.)
	if (changed.size < 2) return judged
	for (const [sheet, lines] of linesOf(changed.keys())) {
		const found = (['row', 'col'] as const).flatMap((axis) => {
			const across = lines[axis === 'row' ? 'col' : 'row']
			const read = (as: ReadFormula) => [before, after].map((one) => lineContents(one, sheet, axis, lines[axis], as)) as [LineContents, LineContents]
			const [exact, shapes] = [read(relativeFormula), read(formulaShape)]
			const doubt = overwritten(...exact) || refilled(...exact) || refilled(...shapes)
			return [...movedLines(...exact, across), ...movedLines(...shapes, across), ...(doubt ? (['doubt'] as const) : [])].map((kind) => ({ kind, axis }))
		})
		const worst = (['whole', 'part', 'doubt'] as const).flatMap((kind) => found.filter((one) => one.kind === kind))[0]
		if (worst) judged.set(sheet, worst)
	}
	return judged
}

/**
 * @description What of one tab's changed rows (or columns) is found in another line, whole or in part (`JudgedMove`).
 * → GOTCHA: asked on every arrival, so never each line against every other: a column filled down 5,000 rows took 30 s so.
 *   Only a line whose own content left it, or that had none, can have received another's, and of those only the ones that
 *   hold the rarest thing in it are compared.
 * @param was - what they held, by index
 * @param now - what they hold
 * @param across - the columns (rows) that changed: the part of a line that could have moved without the rest
 */
function movedLines(was: LineContents, now: LineContents, across: ReadonlySet<number>): ('whole' | 'part')[] {
	const kinds: ('whole' | 'part')[] = []
	const part = (line: LineContent | undefined): LineContent => new Map([...(line ?? [])].filter(([place]) => across.has(place)))
	const parts = { was: byText([...was].map(([index, line]) => [index, part(line)])), now: byText([...now].map(([index, line]) => [index, part(line)])) }
	const receivers = new Map<string, number[]>()
	for (const [index, received] of now) {
		const theirs = was.get(index)
		if (theirs && holds(received, theirs)) continue
		for (const one of received) addTo(receivers, String(one), index)
	}
	// (By what it held: lines that held the same are found in the same places, the line itself never among them.)
	const found = new Set<string>()
	for (const [index, old] of was) {
		const fresh = now.get(index)
		if (fresh && sameContent(old, fresh)) continue
		const held = textOf(old)
		if (!found.has(held)) {
			found.add(held)
			const rarest = [...old].map((one) => receivers.get(String(one)) ?? []).reduce((few, some) => (some.length < few.length ? some : few))
			if (rarest.some((other) => holds(now.get(other), old) && !holds(was.get(other), old))) return ['whole']
		}
		const [oldPart, freshPart] = [part(old), part(fresh)]
		const text = textOf(oldPart)
		const elsewhere = (lines: ReadonlyMap<string, readonly number[]>, of: string) => (lines.get(of) ?? []).some((other) => other !== index)
		const changedPlaces = oldPart.size >= 2 && text !== textOf(freshPart) && elsewhere(parts.now, text) && freshPart.size >= 2 && elsewhere(parts.was, textOf(freshPart))
		if (changedPlaces) kinds.push('part')
	}
	return kinds
}

/** Whether every cell of a line of two or more changed, some of it still filled: it may be another line now. */
function overwritten(was: LineContents, now: LineContents): boolean {
	return [...was].some(([index, old]) => {
		const fresh = now.get(index)
		return old.size >= 2 && !!fresh && [...old].every(([place, content]) => fresh.get(place) !== content)
	})
}

/** Whether a line was emptied whole while an empty one was filled that holds one of its cells: it may be that line, typed in. */
function refilled(was: LineContents, now: LineContents): boolean {
	const emptied = new Set([...was].flatMap(([index, old]) => (now.has(index) ? [] : [...old].map(String))))
	return emptied.size > 0 && [...now].some(([index, fresh]) => !was.has(index) && [...fresh].some((one) => emptied.has(String(one))))
}

/** Lines by what they hold (`textOf`), each with the indexes of those holding just that. */
function byText(lines: readonly (readonly [number, LineContent])[]): Map<string, number[]> {
	const indexes = new Map<string, number[]>()
	for (const [index, line] of lines) addTo(indexes, textOf(line), index)
	return indexes
}

/** Adds `index` to the ones listed under `key`, in place: copied for each, a list of 10,000 alike lines took 50 million copies. */
function addTo(lists: Map<string, number[]>, key: string, index: number) {
	const list = lists.get(key)
	if (list) list.push(index)
	else lists.set(key, [index])
}

/** What a line holds, as one text: the same for two lines holding the same, cell for cell. */
const textOf = (line: LineContent) => JSON.stringify([...line].sort(([a], [b]) => a - b))

/** The rows and columns the cells named by `keys` (`cellKey`) are on, by tab. */
function linesOf(keys: Iterable<string>): Map<string, Record<Axis, Set<number>>> {
	const sheets = new Map<string, Record<Axis, Set<number>>>()
	for (const key of keys) {
		const at = parseCell(key.slice(key.lastIndexOf('!') + 1))
		if (!at) continue
		const sheet = tabOfKey(key)
		const lines = sheets.get(sheet) ?? { row: new Set<number>(), col: new Set<number>() }
		lines.row.add(at.row)
		lines.col.add(at.col)
		sheets.set(sheet, lines)
	}
	return sheets
}

/** The tab a cell is on, by its `cellKey`. */
export const tabOfKey = (key: string) => key.slice(0, key.lastIndexOf('!'))

/** What the lines `indexes` of `sheet` hold, their formulas written by `read`. */
function lineContents(spreadsheet: Spreadsheet, sheet: string, axis: Axis, indexes: ReadonlySet<number>, read: ReadFormula): LineContents {
	const lines = new Map<number, LineContent>()
	for (const cell of spreadsheet.cells) {
		if (cell.sheet !== sheet || !cell.input) continue
		const at = parseCell(cell.cell)
		if (!at || !indexes.has(at[axis])) continue
		const { start, end } = unwrapEmphasis(cell.input)
		const typed = cell.input.slice(start, end)
		if (!typed) continue
		const line = lines.get(at[axis]) ?? new Map<number, string>()
		// (A value comes back as typed, and never reads as a formula: only a formula begins with `=`.)
		line.set(axis === 'row' ? at.col : at.row, read(typed, at.row, at.col))
		lines.set(at[axis], line)
	}
	return lines
}

/** Whether two lines hold the same, cell for cell. */
const sameContent = (a: LineContent, b: LineContent) => a.size === b.size && holds(a, b)

/** Whether `line` holds everything `part` does, each at the same place across it. */
const holds = (line: LineContent | undefined, part: LineContent) => !!line && [...part].every(([across, content]) => line.get(across) === content)

/*
	──────────────────────────────
	    Gone to, all the same
	──────────────────────────────
	Where nothing of a step moved, yet lines did elsewhere since, the spreadsheet the step has isn't put back whole: what
	it never changed stays as it is now.
*/

/**
 * @description The spreadsheet a step of cells gives past changes of lines made elsewhere: the one shown now, with the
 * cells the step changed put back and nothing else.
 * @param now - the spreadsheet shown
 * @param step - the spreadsheet the step has
 * @param touched - the cells the step's change touched, by `cellKey` (`Snapshot.touched`)
 * @param since - the cells changed elsewhere since, whole, as they are now
 * @param besides - everything besides its cells, as it is to be (`besidesCells`)
 */
export function onlyItsCells(now: Spreadsheet, step: Spreadsheet, touched: Iterable<string>, since: ReadonlyMap<string, CellData | null>, besides: Spreadsheet): Spreadsheet {
	const had = byKey(step.cells)
	const cells = new Map<string, CellData | null>(byKey(now.cells))
	for (const key of touched) cells.set(key, (since.has(key) ? since.get(key) : had.get(key)) ?? null)
	// (Onto none: a cell typed elsewhere on a tab the step hasn't got brings its tab back, as it does for any step.)
	return withArrivedCells({ ...besides, cells: [] }, cells, now)
}

/**
 * @description The cells of the tabs a step doesn't write on, as they are now, by `cellKey` (null: there are none now
 * where the step has one).
 * @param tabs - the tabs it writes on
 */
export function cellsBesides(now: Spreadsheet, step: Spreadsheet, tabs: ReadonlySet<string>): Map<string, CellData | null> {
	const cells = new Map<string, CellData | null>()
	for (const cell of step.cells) if (!tabs.has(cell.sheet)) cells.set(cellKey(cell), null)
	for (const [key, cell] of byKey(now.cells)) if (!tabs.has(cell.sheet)) cells.set(key, cell)
	return cells
}

/**
 * @description Everything besides cells as a step gives it past changes of lines made elsewhere: as it is now, taken
 * through the step's own change of lines, with only the parts the step's change changed itself as the step has them. None
 * of those is placed by lines changed since, nor changed elsewhere since (else the step isn't gone to: `movedPast`,
 * `SheetSession.#settingsAt`), so the step's are right as they are.
 * @param now - the spreadsheet shown
 * @param step - the spreadsheet the step has
 * @param own - the change of lines going to the step makes, if it is one
 * @param settings - what the step's change changed besides cells (`changedSettings`)
 */
export function besidesCells(now: Spreadsheet, step: Spreadsheet, own: LineOp | undefined, settings: ReadonlySet<string>): Spreadsheet {
	const besides = { ...now, cells: [] }
	const kept = own && now.sheets.some(({ sheet }) => sheet === own.sheet) ? replayOp(besides, own) : besides
	const given = { ...kept }
	if (settings.has('charts')) given.charts = step.charts
	if (settings.has('names')) given.names = step.names

	const tabs = new Map(kept.sheets.map((tab) => [tab.sheet, tab]))
	const stepTabs = new Map(step.sheets.map((tab) => [tab.sheet, tab]))
	for (const key of settings) {
		if (!key.includes('!')) continue
		const id = tabOfKey(key)
		const [tab, has] = [tabs.get(id), stepTabs.get(id)]
		const part = partOfKey(key)
		// (A tab the step's change added or took away: with the step's own, whole, or not at all.)
		if (!has) tabs.delete(id)
		else if (!tab || part === 'added' || part === 'gone') tabs.set(id, has)
		else tabs.set(id, withPart(tab, has, part === 'mergesMoved' ? 'merges' : part))
	}
	// (The step's order of them, any other after: written, they stand by their `order`.)
	const ids = [...stepTabs.keys(), ...[...tabs.keys()].filter((id) => !stepTabs.has(id))]
	return { ...given, sheets: ids.flatMap((id) => tabs.get(id) ?? []) }
}

/** `tab` with its `part` as `from` has it, or without where that has none. */
function withPart(tab: SheetData, from: SheetData, part: string): SheetData {
	const { [part]: _was, ...rest } = tab
	return { ...rest, ...(part in from && { [part]: from[part] }) } as SheetData
}

/*
	──────────────────────────────
	        Beyond cells
	──────────────────────────────
	Besides its cells, a spreadsheet has tabs, their settings (sizes, hidden and frozen lines, a filter), charts and
	named ranges. Any of them changed elsewhere, no step from before is gone to (`SheetSession.#settingsAt`). Settings keep
	the history all the same: each step says so when it is asked for (`besidesCellsNotice`). A tab gone or renamed, merged
	cells, a named range gone or renamed, a part this version can't read, or lines of the values section left among the
	sheet's own end it, told at once (`beyondCellsNotice`).
*/

/**
 * Which part of a spreadsheet besides its cells changed: `settings`, which keeps the history; or one that ends it, as
 * `beyondCellsNotice` names it: a tab gone or renamed or its merged cells, a part this version can't read, any other,
 * merged cells that only moved, or two changes combined as one piece of text (`changedLinesApart`).
 */
export type BeyondCells = 'settings' | 'tabs' | 'unread' | 'other' | 'mergesMoved' | 'combined'

/** What of a tab, besides its cells, is placed by its rows, or by its columns: moved with them. */
const placed: Record<Axis, readonly string[]> = {
	row: ['rows', 'frozenRows', 'hiddenRows', 'filter', 'merges', 'mergesMoved'],
	col: ['cols', 'frozenCols', 'hiddenCols', 'filter', 'merges', 'mergesMoved']
}

/** What each part besides cells is told as (`BeyondCells`), by its name in `changedSettings`; any other is `unread`. */
const partKinds = new Map<string, BeyondCells>([
	...['added', 'order', 'color', 'gridlines', 'headings', 'charts', 'names', 'spareLines', ...placed.row, ...placed.col].map((part) => [part, 'settings'] as const),
	...['gone', 'name', 'merges'].map((part) => [part, 'tabs'] as const),
	['namesGone', 'other'],
	['valuesLines', 'combined']
])

/**
 * @description What besides cells differs between two versions of a spreadsheet: `tab!part` for a part of a tab, by its
 * id (`added` and `gone` for a tab only one of them has; `mergesMoved` for merged cells of the same sizes, only
 * elsewhere), and `charts`, `names` (`namesGone` too, where one is no
 * longer there), `header` and what `changedLinesApart` finds for the rest.
 */
export function changedSettings(before: Spreadsheet, after: Spreadsheet): Set<string> {
	const changed = new Set<string>()
	for (const part of ['charts', 'names', 'header'] as const) if (!sameData(before[part], after[part])) changed.add(part)
	if (!sameData(before.broken, after.broken)) for (const part of changedLinesApart(before.broken, after.broken)) changed.add(part)
	const names = new Set(after.names.map(({ name }) => name.toLowerCase()))
	if (before.names.some(({ name }) => !names.has(name.toLowerCase()))) changed.add('namesGone')
	if (before.sheets === after.sheets) return changed
	const now = new Map(after.sheets.map((sheet) => [sheet.sheet, sheet]))
	for (const was of before.sheets) {
		const sheet = now.get(was.sheet)
		now.delete(was.sheet)
		if (!sheet) changed.add(`${was.sheet}!gone`)
		else if (sheet !== was) for (const part of new Set([...Object.keys(was), ...Object.keys(sheet)])) if (!sameData(was[part], sheet[part])) changed.add(`${was.sheet}!${part === 'merges' && mergeSizes(was) === mergeSizes(sheet) ? 'mergesMoved' : part}`)
	}
	for (const id of now.keys()) changed.add(`${id}!added`)
	return changed
}

/**
 * @description What differs among the lines `parseSheet` keeps apart (`Spreadsheet.broken`), which are not all ones this
 * version can't read. By what came or went, one or more of:
 * - `spareLines`: lines of a kind it knows (`knowsLine`). Two people changing something of one tab at the same moment, each
 *   a width, leave two lines for it, and the second is kept here: something besides cells changed, nothing unreadable. The
 *   same lines in another order too.
 * - `valuesLines`: lines of the values section under the sheet added (`isValuesLine`). Nobody's version writes one among the
 *   sheet's own, but Oxidian's merge of two texts does: a change of more lines than it compares one by one
 *   (`MAX_LINE_EDITS` in the notes package's `segments.ts`) goes in as one piece, from the first line it changed down into
 *   that section, and someone else's line there, changed at the same time, then stands among the sheet's: a sort of 140
 *   rows, and one value typed. Of a sheet of more than `defaultMaxCells` that is no row of a table but `D71: hers`.
 * - `broken`: any other, and such lines only taken away: somebody cleaned the note by hand, and nothing was combined.
 *
 * → KEY: each is told in a sentence of its own (`partKinds`). Told as a part this version can't read, the first two were
 *   untrue: Oxidian wrote those lines itself.
 */
function changedLinesApart(before: readonly string[], after: readonly string[]): Set<string> {
	const [was, now] = [countOf(before), countOf(after)]
	const changed = [...new Set([...before, ...after])].filter((line) => was.get(line) !== now.get(line))
	const values = changed.filter((line) => isValuesLine(line))
	const valuesAdded = values.some((line) => (now.get(line) ?? 0) > (was.get(line) ?? 0))
	const parts = new Set<string>()
	if (values.length) parts.add(valuesAdded ? 'valuesLines' : 'broken')
	for (const line of changed) if (!isValuesLine(line)) parts.add(knowsLine(line) ? 'spareLines' : 'broken')
	return parts.size ? parts : new Set(['spareLines'])
}

/** How often each line is among `lines`. */
function countOf(lines: readonly string[]): Map<string, number> {
	const count = new Map<string, number>()
	for (const line of lines) count.set(line, (count.get(line) ?? 0) + 1)
	return count
}

/** The sizes of a tab's merged cells, in one text, wherever they are. */
function mergeSizes({ merges = [] }: SheetData): string {
	const size = (merge: string) => {
		const range = parseRange(merge)
		return range ? `${range.end.row - range.start.row}x${range.end.col - range.start.col}` : merge
	}
	return merges.map(size).sort().join()
}

/** Whether two values of a line are the same data, whatever order their keys are in. */
const sameData = (a: unknown, b: unknown) => a === b || canonical(a) === canonical(b)

/**
 * @description Which kind of part changed besides cells (`BeyondCells`), or null where none did. Of several, the one
 * told: a tab first, then a part this version can't read (a field of the header or of a tab it doesn't know, a line of a
 * kind it doesn't know, or a damaged one), as each says more than that something besides cells changed.
 * → NOTE: merged cells that only moved are a setting where the lines show rows or columns of their tab moved (a row
 *   inserted above them, at rest): nobody changed them, and the steps from before wait, held back by those lines.
 * → NOTE: a known limit: where no line shows it (nothing typed on the lines that moved, or rows alike in every cell), the
 *   history ends, told only that they are in another place: whether somebody moved them or their rows can't be told.
 * @param changed - what changed (`changedSettings`)
 * @param moved - the tabs whose lines moved, by id (`judgeArrival`)
 */
export function changedBeyondCells(changed: ReadonlySet<string>, moved: { has(tab: string): boolean } = new Set<string>()): BeyondCells | null {
	const kindOf = (key: string): BeyondCells => {
		const part = partOfKey(key)
		if (part === 'mergesMoved') return moved.has(tabOfKey(key)) ? 'settings' : 'mergesMoved'
		return partKinds.get(part) ?? 'unread'
	}
	const kinds = new Set([...changed].map(kindOf))
	return (['tabs', 'unread', 'other', 'mergesMoved', 'combined', 'settings'] as const).find((kind) => kinds.has(kind)) ?? null
}

/** The part of a tab, or of the spreadsheet, that `key` of `changedSettings` names. */
const partOfKey = (key: string) => key.slice(key.lastIndexOf('!') + 1)

/** Whether something of `settings` (`changedSettings`) is placed by the lines `move` moved, or reads cells by them. */
function placedByLines(settings: ReadonlySet<string>, { sheet, by }: MoveElsewhere): boolean {
	const axis = axisOf(by instanceof Map ? [...by.values()][0] : by)
	return settings.has('charts') || settings.has('names') || placed[axis].some((part) => settings.has(`${sheet}!${part}`))
}

/*
	──────────────────────────────
	          Told
	──────────────────────────────
*/

/** What a named change of lines did to them, as `movedPastNotice` says it. */
function doneTo(op: LineOp): string {
	if (op.kind === 'move') return 'moved'
	if (op.kind === 'lines') return op.count > 0 ? 'inserted' : 'deleted'
	return op.order.includes(-1) ? 'removed' : 'reordered'
}

/**
 * @description What the person is told where an undo or redo isn't made because of rows or columns moved elsewhere since
 * the step (`movedPast`), or that may have been.
 * @param back - an undo (else a redo)
 * @param past - the change
 * @example movedPastNotice(true, { by: { kind: 'lines', sheet: 's1', axis: 'row', at: 0, count: 1 }, harms: 'values' }) // → "your undo wasn't made: rows were inserted elsewhere since that change, so its values could end up in the wrong rows."
 */
export function movedPastNotice(back: boolean, { by, harms }: MovedPast): string {
	const [line, across] = axisOf(by) === 'row' ? ['row', 'columns'] : ['column', 'rows']
	const told = {
		whole: `what one ${line} of this spreadsheet held was in another ${line} after a change made elsewhere`,
		part: `what one ${line} of this spreadsheet held in some of its ${across} was in another ${line} after a change made elsewhere`,
		doubt: `every cell of a ${line} of this spreadsheet was changed elsewhere`
	}
	const what = 'count' in by || 'order' in by ? `${line}s were ${doneTo(by)} elsewhere since that change` : told[by.kind]
	const so = harms === 'values' || harms === 'changes' ? `its ${harms} could end up in the wrong ${line}s` : `a ${harms} it brings back could read the wrong ${line}s`
	return `your ${back ? 'undo' : 'redo'} wasn't made: ${what}, so ${so}.`
}

/**
 * @description What the person is told where an undo or redo of a sort or Remove duplicates isn't made because of columns
 * filled in beside its rows since (`filledBeside`).
 * → GOTCHA: "could", never "would". Typed without the sort having arrived there, a note stands beside another row already,
 *   and the undo would put it right (review, R1): whether it had isn't known here, so the step isn't made either way.
 * @param back - an undo (else a redo)
 * @param cols - the columns
 * @param tab - the name of the tab they are on
 * @param command - what is undone or done again: a sort reorders the rows, Remove duplicates moves them
 * @example filledBesideNotice(true, [2], 'Sheet 1', { kind: 'rows', sheet: 's1', first: 1, cols: [0, 1], order: [2, 1] }) // → "your undo wasn't made: column C on “Sheet 1” was filled in since, beside the rows it would reorder, so those values could end up beside other rows."
 */
export function filledBesideNotice(back: boolean, cols: readonly number[], tab: string, command: LineOp): string {
	const names = cols.map(columnName)
	const named = names.length === 1 ? `column ${names[0]} on “${tab}” was` : `columns ${names.slice(0, -1).join(', ')} and ${names.at(-1)} on “${tab}” were`
	return `your ${back ? 'undo' : 'redo'} wasn't made: ${named} filled in since, beside the rows it would ${doneTo(command) === 'removed' ? 'move' : 'reorder'}, so those values could end up beside other rows.`
}

/**
 * @description What the person is told where an undo or redo isn't made because anything besides cells was changed
 * elsewhere since (`SheetSession.#settingsAt`).
 * @param back - an undo (else a redo)
 * @param typed - whether anything typed is among what the step changes (`StepReach.typed`): only then has it values
 * @example besidesCellsNotice(true, true) // → "your undo wasn't made: something besides the cells of this spreadsheet was changed elsewhere since, such as a column's width, so Oxidian can't be sure where its values belong."
 */
export function besidesCellsNotice(back: boolean, typed: boolean): string {
	return `your ${back ? 'undo' : 'redo'} wasn't made: something besides the cells of this spreadsheet was changed elsewhere since, such as a column's width, so Oxidian can't be sure where its ${typed ? 'values' : 'changes'} belong.`
}

/**
 * @description What the person is told as their history ends for a change beyond cells: that it has, and what changed.
 * → NOTE: `other` is a named range renamed or taken away, never lines changed alone: a range whose lines are deleted keeps
 *   its name.
 * @param what - which part changed (`changedBeyondCells`)
 * @param undone - whether everything was undone already, so that only what could be made again is lost
 * @example beyondCellsNotice('other') // → "your earlier changes can't be undone any more: this spreadsheet was changed elsewhere in more than its cells."
 */
export function beyondCellsNotice(what: Exclude<BeyondCells, 'settings'>, undone = false): string {
	const changed = 'this spreadsheet was changed elsewhere'
	const told = {
		tabs: `${changed} in its tabs' names, its tabs or its merged cells`,
		unread: `${changed} in a part this version of Oxidian can't read`,
		other: `${changed} in more than its cells`,
		mergesMoved: 'merged cells of this spreadsheet are in another place after a change made elsewhere',
		combined: 'a change that touched many cells of this spreadsheet was combined with another one'
	}
	return `${undone ? "your undone changes can't be made again" : "your earlier changes can't be undone"} any more: ${told[what]}.`
}
