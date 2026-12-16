/*
	──────────────────────────────
	  Lines moved by someone else
	──────────────────────────────
	Whether the cell being typed in is still its own cell after another device's change arrived
	(`SheetSession.load`), judged once per arrival, previous version against next, chained across arrivals from
	wherever the last one left it. The change arrives as a whole spreadsheet (the note's text read again and
	merged, `SheetView.#takeIn`), never as an operation, so it is judged from positions and inputs alone.

	→ KEY: the invariant. A draft is written only at a cell this is CERTAIN is its own; in every other case the
	  edit ends, a notice shows what was typed, and nothing is written. Losing a draft visibly is acceptable;
	  writing it onto another record never is.
	→ KEY: inputs only (style, number formats and comments never decide). A formula's references to its own
	  sheet are read relative to its cell (`relativeFormula`), so a row moved with its formulas is the same row;
	  references to other sheets and `{{…}}` are kept as written, as they don't move with this sheet's lines.
	→ KEY: rule v4, for the cell (r, c). A row's signature is its cells' inputs by column, leaving out column c;
	  a column's, by row, leaving out row r. "Unchanged" compares the same index before and after. The counts are
	  the last filled row and column, leaving out row r and column c (others typing beside this cell change none).
	  COLUMNS first: a column whose signature is found exactly once before and once after goes there (a column
	      inserted, deleted or moved); one unchanged stays; an empty one (but for this cell) goes the same distance
	      as its nearest filled columns, onto an empty column. Rows are compared with each column named by where
	      it came from; one at an index another column left is new, so a row that gained or lost a cell changed,
	      except for the one column found nowhere when there is one filled column fewer and the others were seen
	      to shift (a column deleted): rows are compared leaving it out.
	  STAY on row r, in column c's place, when the row count is equal and: (1) row r is unchanged; or (2) one cell
	      of row r changed, its nearest filled rows above and below are unchanged, and what row r held is nowhere
	      new (someone typed in another cell of it). Column c's place is where it was found; or (3), when it wasn't
	      found, column c itself if it changed where it stands and row r is unchanged (an empty row r: its
	      nearest filled rows unchanged too, leaving out column c, as an empty row is unchanged by anything): the
	      column count equal, what column c held nowhere new, and column c and its nearest filled columns each
	      unchanged or changed where they stand, no other column having come to or gone from their index (a
	      paste, a clear, a replace across columns).
	  FOLLOW, when STAY fails: to the row whose signature (leaving out column c) was row r's, found exactly once
	      before and once after, in column c's place (or column c itself when no column visibly moved: rows moving
	      change every column), that column still holding what it held but for at most one cell; an empty row r
	      goes the same distance as its nearest filled rows, onto an empty row.
	  END in every other case.
	→ KEY: a range a draft is to fill (Ctrl+Enter) is kept only when every row and column of it STAYs as a line.
	→ GOTCHA: the accepted blind spots, indistinguishable from legitimate cases in two snapshots:
	  - after a structural change, an exact twin of this row (identical inputs in every other column) taking its
	    index, or, this record deleted, standing elsewhere (a move, as far as two snapshots tell); and the same for
	    its column: a copy of it inserted beside it (which of the two was the original, two snapshots can't tell);
	  - this record replaced in place by a different one, gone from the sheet, while both its neighbours stay put;
	  - the same for its column: deleted, another put at its index, the columns beside it where they were. That
	    reads exactly as a paste or a clear over the whole column, which must write.
	→ NOTE: references typed into a draft formula (`=A5+` while rows are inserted above) aren't rewritten.
*/

import { parseCell, type CellPosition, type CellRange } from './address'
import { relativeFormula } from './engine/refs'
import type { Spreadsheet } from './model'
import type { Selection } from './selection'

/** Where the cell being typed in is now for certain, or that there's no telling (END). */
export type CellFollowed = { at: CellPosition } | { ended: true }

/** What one arrival did to a sheet's cells, as rule v4 judges it. */
export interface SheetShift {
	/** STAY, FOLLOW or END for the cell being typed in (see the section notes). */
	cell(at: CellPosition): CellFollowed
	/** Whether every row and column of a range STAYs, as lines (a range a draft is to fill is kept only then). */
	rangeStays(range: CellRange): boolean
}

/** Ranges longer than this along an axis aren't checked line by line: they don't stay. */
const maxRangeLines = 10_000

/** One sheet's inputs by position, built from its occupied cells only (a cell far down costs nothing more). */
interface Grid {
	/** Row index → column → input (relative references). */
	rows: Map<number, Map<number, string>>
	/** Column index → row → input. */
	cols: Map<number, Map<number, string>>
}

/** One sheet's cells holding an input, by row and by column. */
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
		const input = relativeFormula(cell.input, at.row, at.col)
		put(rows, at.row, at.col, input)
		put(cols, at.col, at.row, input)
	}
	return { rows, cols }
}

/**
 * A line's signature: its cells' inputs by place, each place named by `name` (null: left out), leaving out
 * place `skip`; '' for a line holding nothing.
 */
function signature(line: Map<number, string> | undefined, skip: number, name: (place: number) => string | null = String): string {
	if (!line) return ''
	const parts: string[] = []
	for (const [place, input] of line) {
		if (place === skip) continue
		const named = name(place)
		if (named !== null) parts.push(`${named}\u0001${input}`)
	}
	return parts.sort().join('\u0000')
}

/** The filled lines' signatures (empty ones left out), by index. */
function signatures(lines: Map<number, Map<number, string>>, skip: number, name?: (place: number) => string | null): Map<number, string> {
	const signed = new Map<number, string>()
	for (const [line, cells] of lines) {
		const sig = signature(cells, skip, name)
		if (sig) signed.set(line, sig)
	}
	return signed
}

/** For each signature, its one index, or -1 when several lines hold it. */
function onlyIndexes(signed: Map<number, string>): Map<string, number> {
	const where = new Map<string, number>()
	for (const [line, sig] of signed) where.set(sig, where.has(sig) ? -1 : line)
	return where
}

/** The nearest filled indices before and after `line`, those there are (`line` itself left out). */
function neighbours(filled: Iterable<number>, line: number): number[] {
	let above: number | undefined
	let below: number | undefined
	for (const index of filled) {
		if (index < line && (above === undefined || index > above)) above = index
		if (index > line && (below === undefined || index < below)) below = index
	}
	return [above, below].filter((found): found is number => found !== undefined)
}

/** Whether a line holds what it held, in any order, but for at most one input added or taken away. */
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
 * @description The places of a line that differ between versions (an input changed, added or taken away), by
 * name: the places after named by where they came from (`name`), leaving out the edited cell's place on each side.
 */
function placesChanged(was: Map<number, string> | undefined, wasSkip: number, now: Map<number, string> | undefined, nowSkip: number, name: (place: number) => string): string[] {
	const before = new Map<string, string>()
	for (const [place, input] of was ?? []) if (place !== wasSkip) before.set(String(place), input)
	const changed: string[] = []
	for (const [place, input] of now ?? []) {
		if (place === nowSkip) continue
		const key = name(place)
		if (before.get(key) !== input) changed.push(key)
		before.delete(key)
	}
	return [...changed, ...before.keys()]
}

/**
 * @description Whether a line still holds one of the inputs it held at the same place, or held none (nothing
 * there to have been replaced), leaving out places `skip`.
 */
function keepsACell(was: Map<number, string> | undefined, now: Map<number, string> | undefined, skip: readonly number[]): boolean {
	let held = false
	for (const [place, input] of was ?? []) {
		if (skip.includes(place)) continue
		if (now?.get(place) === input) return true
		held = true
	}
	return !held
}

/** The last index holding something, leaving out `skipLine`, and cells at place `skipPlace`. */
function lastFilled(lines: Map<number, Map<number, string>>, skipLine: number, skipPlace: number): number {
	let last = -1
	for (const [line, cells] of lines) if (line !== skipLine && line > last && [...cells.keys()].some((place) => place !== skipPlace)) last = line
	return last
}

/**
 * @description Whether a line's old content turned up somewhere it wasn't: evidence the line moved.
 * @param was - the lines' signatures before; `now`, after
 */
function contentMoved(was: Map<number, string>, now: Map<number, string>, line: number): boolean {
	const sig = was.get(line)
	if (!sig) return false
	for (const [index, other] of now) if (other === sig && was.get(index) !== sig) return true
	return false
}

/**
 * @description What one arrival did to a sheet's cells, by rule v4 (see the section notes). Worked out per cell
 * asked about; building costs one pass over each version's cells.
 * @param before - the spreadsheet shown
 * @param after - the version arriving
 * @param sheetId - the sheet whose cells are judged
 * @example cellShift(before, withRowInsertedAbove, 's1').cell({ row: 4, col: 1 }) // → { at: { row: 5, col: 1 } } if its row is unique
 */
export function cellShift(before: Spreadsheet, after: Spreadsheet, sheetId: string): SheetShift {
	const was = gridOf(before, sheetId)
	const now = gridOf(after, sheetId)

	/** Where each column went, judged leaving out row `r`. */
	const columnsFor = (r: number) => {
		const colsWas = signatures(was.cols, r)
		const colsNow = signatures(now.cols, r)
		const onceWas = onlyIndexes(colsWas)
		const onceNow = onlyIndexes(colsNow)
		const to = new Map<number, number>()
		for (const [col, sig] of colsWas) {
			const there = onceNow.get(sig)
			if (onceWas.get(sig) === col && there !== undefined && there >= 0) to.set(col, there)
		}
		const found = new Set(to.values())
		// (Unchanged where it stands, though alike another: stays, unless another column was found there.)
		for (const [col, sig] of colsWas) if (!to.has(col) && colsNow.get(col) === sig && !found.has(col)) to.set(col, col)
		const moved = [...to].some(([from, there]) => from !== there)
		/** Where a filled column went for certain, else undefined. */
		const target = (col: number) => to.get(col)
		/** Where column `c` (perhaps empty but for row r) went, else undefined. */
		const placeOf = (c: number): number | undefined => {
			if (to.has(c)) return to.get(c)
			if (colsWas.has(c)) return undefined
			// Empty: the same distance as its nearest filled columns, onto a column empty now.
			const offsets = neighbours(colsWas.keys(), c).map((n) => (to.has(n) ? to.get(n)! - n : Number.NaN))
			if (offsets.some((offset) => Number.isNaN(offset) || offset !== offsets[0])) return undefined
			const there = c + (offsets[0] ?? 0)
			return there < 0 || colsNow.has(there) ? undefined : there
		}
		const back = new Map([...to].map(([from, there]) => [there, from]))
		/** Whether index `col` after holds a column that came from another index, or was left by one that went. */
		const taken = (col: number) => (back.has(col) && back.get(col) !== col) || (to.has(col) && to.get(col) !== col && !back.has(col))
		/** A column after named by the one it was; one at an index another column left, as new. */
		const nameNow = (col: number) => (back.has(col) ? String(back.get(col)) : to.has(col) && to.get(col) !== col ? `?${col}` : String(col))
		// (One column, and only one, found nowhere, one filled column fewer and the rest seen to shift: deleted, as
		// far as rows go, every other column vouching for them. A column changed by rows moving isn't one fewer.)
		const lost = [...colsWas.keys()].filter((col) => !to.has(col))
		const deleted = lost.length === 1 && moved && colsNow.size === colsWas.size - 1 ? lost[0] : undefined
		/** A column before named as itself; the one deleted, left out. */
		const nameWas = (col: number) => (col === deleted ? null : String(col))
		return { colsWas, colsNow, moved, target, taken, placeOf, nameNow, nameWas }
	}

	/** The judgement for one cell. */
	const judge = ({ row: r, col: c }: CellPosition): CellFollowed => {
		const columns = columnsFor(r)
		const place = columns.placeOf(c)
		const skipNow = place ?? c
		const rowsWas = signatures(was.rows, c, columns.nameWas)
		const rowsNow = signatures(now.rows, skipNow, columns.nameNow)
		const sameRows = lastFilled(was.rows, r, c) === lastFilled(now.rows, r, skipNow)
		const rowKept = (i: number) => (rowsWas.get(i) ?? '') === (rowsNow.get(i) ?? '')
		const rowSame = rowKept(r)
		const filledRows = new Set([...rowsWas.keys()].filter((i) => i !== r))

		// Column c's place: found, or (3) changed where it stands.
		const { colsWas, colsNow } = columns
		const inPlace = (j: number) => !columns.taken(j) && (colsWas.get(j) === colsNow.get(j) || (columns.target(j) === undefined && !contentMoved(colsWas, colsNow, j)))
		const changedInPlace = place === undefined && lastFilled(was.cols, c, r) === lastFilled(now.cols, c, r) && inPlace(c) && !contentMoved(colsWas, colsNow, c) && neighbours(colsWas.keys(), c).every(inPlace)
		// Row r: (1) unchanged, or (2) changed where it stands, its column found; (3) unchanged, its column changed in place.
		// (Never both changed: rows moving change every column "in place", so one axis must vouch for the other.)
		// ((2) is one cell of the row edited: a record moved in, its formulas rewritten past recognising, differs in more.)
		const oneCellEdited = placesChanged(was.rows.get(r), c, now.rows.get(r), skipNow, columns.nameNow).length <= 1
		const rowInPlace = rowSame || (oneCellEdited && neighbours(filledRows, r).every(rowKept) && !contentMoved(rowsWas, rowsNow, r))
		if (sameRows && place !== undefined && rowInPlace) return { at: { row: r, col: place } }
		// (An empty row r is unchanged by anything, rows sorted included: its nearest filled rows vouch instead, each
		// unchanged or one cell of it edited (a paste over two columns), in a column still holding another cell of
		// its own where it was, if it held any: a column replaced whole beside column c says nothing for row r.)
		const rowEdited = (i: number) => {
			const changed = placesChanged(was.rows.get(i), c, now.rows.get(i), skipNow, columns.nameNow)
			const j = Number(changed[0])
			return changed.length === 1 && !contentMoved(rowsWas, rowsNow, i) && !columns.taken(j) && keepsACell(was.cols.get(j), now.cols.get(j), [r, i])
		}
		const rowVouches = rowsWas.has(r) ? rowSame : rowSame && neighbours(filledRows, r).every((i) => rowKept(i) || rowEdited(i))
		if (sameRows && changedInPlace && rowVouches) return { at: { row: r, col: c } }

		// FOLLOW its row: in column c's place, or (rows moving change every column, so none is found anywhere)
		// column c itself when no column visibly moved, checked below to still hold what it held.
		const column = place ?? (columns.moved ? undefined : c)
		if (column === undefined) return { ended: true }
		const sig = rowsWas.get(r)
		if (sig) {
			const onceWas = onlyIndexes(rowsWas)
			const there = onlyIndexes(rowsNow).get(sig)
			if (onceWas.get(sig) !== r || there === undefined || there < 0) return { ended: true }
			return nearlySame(was.cols.get(c), r, now.cols.get(column), there) ? { at: { row: there, col: column } } : { ended: true }
		}
		// An empty row: the same distance as its nearest filled rows (each followed for certain), onto an empty row.
		const onceWas = onlyIndexes(rowsWas)
		const onceNow = onlyIndexes(rowsNow)
		const offsets = neighbours(filledRows, r).map((n) => {
			const nSig = rowsWas.get(n)!
			const nThere = onceNow.get(nSig)
			return onceWas.get(nSig) === n && nThere !== undefined && nThere >= 0 ? nThere - n : Number.NaN
		})
		if (offsets.some((offset) => Number.isNaN(offset) || offset !== offsets[0])) return { ended: true }
		const there = r + (offsets[0] ?? 0)
		if (there < 0 || rowsNow.has(there) || !nearlySame(was.cols.get(c), r, now.cols.get(column), there)) return { ended: true }
		return { at: { row: there, col: column } }
	}

	return {
		cell: judge,
		rangeStays: (range) => {
			if (range.end.row - range.start.row >= maxRangeLines || range.end.col - range.start.col >= maxRangeLines) return false
			const rowsWas = signatures(was.rows, -1)
			const rowsNow = signatures(now.rows, -1)
			const colsWas = signatures(was.cols, -1)
			const colsNow = signatures(now.cols, -1)
			const lastRow = (sigs: Map<number, string>) => Math.max(-1, ...sigs.keys())
			if (lastRow(rowsWas) !== lastRow(rowsNow) || lastRow(colsWas) !== lastRow(colsNow)) return false
			const stays = (wasSigs: Map<number, string>, nowSigs: Map<number, string>, line: number) => {
				const kept = (i: number) => (wasSigs.get(i) ?? '') === (nowSigs.get(i) ?? '')
				if (kept(line)) return !contentMoved(wasSigs, nowSigs, line)
				return neighbours([...wasSigs.keys()].filter((i) => i !== line), line).every(kept) && !contentMoved(wasSigs, nowSigs, line)
			}
			for (let row = range.start.row; row <= range.end.row; row++) if (!stays(rowsWas, rowsNow, row)) return false
			for (let col = range.start.col; col <= range.end.col; col++) if (!stays(colsWas, colsNow, col)) return false
			return true
		}
	}
}

/**
 * @description A selection after an arrival. With a draft open (`strict`), a multi-cell selection is kept only
 * when every range STAYs as a whole (`rangeStays`), else it collapses to its active cell. Without one, nothing can
 * be overwritten through it, so it follows best effort: every corner where its cell went (one with no telling,
 * where it was); a range whose corners didn't go by one same offset collapses to its active cell.
 * @param selection - the selection on the sheet the shift was judged for
 * @param shift - the arrival's shift (`cellShift`)
 * @param strict - a draft is open: its Ctrl+Enter range must STAY
 * @returns the selection (`selection` itself when it stays), and whether a multi-cell one had to collapse
 */
export function followedSelection(selection: Selection, shift: SheetShift, strict: boolean): { selection: Selection; collapsed: boolean } {
	const first = selection.ranges[0]
	const single = selection.ranges.length === 1 && first.start.row === first.end.row && first.start.col === first.end.col
	if (strict && !single && selection.ranges.every((range) => shift.rangeStays(range))) return { selection, collapsed: false }
	const follow = (at: CellPosition) => {
		const followed = shift.cell(at)
		return 'at' in followed ? followed.at : at
	}
	const active = follow(selection.active)
	const moved = (from: CellPosition, to: CellPosition) => ({ row: to.row - from.row, col: to.col - from.col })
	const offset = moved(selection.active, active)
	if (!strict && !single) {
		const corners = selection.ranges.flatMap((range) => [range.start, range.end])
		const together = corners.every((corner) => {
			const to = moved(corner, follow(corner))
			return to.row === offset.row && to.col === offset.col
		})
		if (together) {
			if (!offset.row && !offset.col) return { selection, collapsed: false }
			const shifted = (at: CellPosition) => ({ row: at.row + offset.row, col: at.col + offset.col })
			return { selection: { ...selection, ranges: selection.ranges.map((range) => ({ start: shifted(range.start), end: shifted(range.end) })), active, focus: shifted(selection.focus) }, collapsed: false }
		}
	}
	if (single && !offset.row && !offset.col) return { selection, collapsed: false }
	return { selection: { ranges: [{ start: active, end: active }], active, focus: active }, collapsed: !single }
}
