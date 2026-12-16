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
	  sheet are read relative to its cell (`relativeFormula`), so a row moved with its formulas is the same row.
	  References to other sheets are read TWO ways, as the operations treat them two ways: as written (inserting,
	  deleting or moving lines leaves `=Data!B4` alone) and relative (a sort shifts it with its row). Whether a
	  line's content moved is asked under both, and either says so; a row is followed only on its content as
	  written, the relative reading finding it at the same index or nowhere. `{{…}}` is kept as written either way.
	→ KEY: rule v5, for the cell (r, c). A row's signature is its cells' inputs by column, leaving out column c;
	  a column's, by row, leaving out row r. "Unchanged" compares the same index before and after. The counts are
	  the last filled row and column, leaving out row r and column c (others typing beside this cell change none).
	  COLUMNS first: a column whose signature is found exactly once before and once after goes there (a column
	      inserted, deleted or moved); one unchanged stays; an empty one (but for this cell) goes the same distance
	      as its nearest filled columns, onto an empty column. Rows are compared with each column named by where
	      it came from; one at an index another column left is new, so a row that gained or lost a cell changed,
	      except for the one column found nowhere when there is one filled column fewer and the others were seen
	      to shift (a column deleted): rows are compared leaving it out.
	  REORDERED: the arrival shows rows reordered when a changed row holds, but for at most one cell, what another
	      changed row held, nearer that than what it held itself (under either reading), or a formula newly reads
	      #REF!. Then only the EXACT rule below may keep the draft: a tolerated cell only ever leads to END.
	  STAY, rows not reordered, on row r, in column c's place, when the row count is equal, row r (or column c),
	      holding something besides this cell, isn't left holding nothing (deleted as the last line), and: (1) row
	      r is unchanged; or (2) one cell of row r changed, its nearest filled rows above and below are unchanged,
	      what row r held is nowhere new, and no nearest filled row is a whole twin of row r (someone typed in
	      another cell of it; a twin next door edited and sorted past it would read the same). Column c's place is
	      where it was found; or (3), when it wasn't found, column c itself if it changed where it stands and row r
	      is unchanged (an empty row r: its nearest filled rows unchanged too, leaving out column c, as an empty
	      row is unchanged by anything): the column count equal, what column c held nowhere new, column c and its
	      nearest filled columns each unchanged or changed where they stand, no other column having come to or gone
	      from their index (a paste, a clear, a replace across columns), and neither a whole twin of column c.
	  EXACT, otherwise: row r's content as written found once before (at r) and once after, read relative found at
	      the same index or nowhere (unchanged where it stands under both readings, it stays though alike others
	      read relative); an empty row r goes the same distance as its nearest filled rows, each found so. Its
	      column: column c's place, or column c itself when no column moved and the count is the same, and some
	      other row found so holds there exactly what it held in column c, a value no other column holds there,
	      none holding something else instead.
	  END in every other case.
	→ KEY: a range a draft is to fill (Ctrl+Enter) is kept only when every row and column of it STAYs as a line,
	  rows reordered, only when every row of it is found EXACTLY where it was.
	→ GOTCHA: the accepted blind spots, indistinguishable from legitimate cases in two snapshots:
	  - after a structural change, an exact twin of this row (identical inputs in every other column) taking its
	    index, or, this record deleted, standing elsewhere (a move, as far as two snapshots tell); and the same for
	    its column: a copy of it inserted beside it (which of the two was the original, two snapshots can't tell);
	  - this record replaced in place by a different one, gone from the sheet, while both its neighbours stay put;
	  - the same for its column: deleted, another put at its index, the columns beside it where they were. That
	    reads exactly as a paste or a clear over the whole column, which must write.
	→ GOTCHA: the price of the twin guard: a draft in a row with a whole twin next door ends when another cell of
	  that row is edited, as the note then reads exactly as if the twin had been edited and sorted past it.
	→ NOTE: references typed into a draft formula (`=A5+` while rows are inserted above) aren't rewritten.
*/

import { parseCell, type CellPosition, type CellRange } from './address'
import { relativeFormula } from './engine/refs'
import type { Spreadsheet } from './model'
import type { Selection } from './selection'

/** Where the cell being typed in is now for certain, or that there's no telling (END). */
export type CellFollowed = { at: CellPosition } | { ended: true }

/** What one arrival did to a sheet's cells, as rule v5 judges it. */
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

/**
 * @description One sheet's cells holding an input, by row and by column.
 * @param otherSheets - references to other sheets read relative too (`relativeFormula`): as a sort moves them
 */
function gridOf(spreadsheet: Spreadsheet, sheetId: string, otherSheets: boolean): Grid {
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
		const input = relativeFormula(cell.input, at.row, at.col, otherSheets)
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

/** Changed rows beyond this many count as a sign of reordering outright (comparing every pair would cost too much). */
const maxChangedRows = 64

/**
 * @description Whether an arrival shows any sign of rows reordered: a row's content (under either reading) found
 * at another index that didn't hold it, exactly, or but for one cell where that row is nearer it than what the
 * row there held itself (both rows changed); or a formula newly turning into `#REF!` (a moved formula losing what
 * it read). Signs only ever restrict what the draft may do.
 * @param was - the rows before, as written; `now` after; `wasAll`/`nowAll` the same read relative
 * @param refs - whether some cell newly reads `#REF!`
 * → NOTE: a formula a move breaks into `#REF!` also leaves its row's content, but for that cell, at its new index,
 *   which the test of content elsewhere sees; `refs` is a backstop no measured arrival has needed alone.
 */
function rowsReordered(was: Grid, now: Grid, wasAll: Grid, nowAll: Grid, refs: boolean): boolean {
	if (refs) return true
	for (const [before, after] of was === wasAll ? [[was, now]] : [[was, now], [wasAll, nowAll]]) {
		const sigsWas = signatures(before.rows, -1)
		const sigsNow = signatures(after.rows, -1)
		// (Content found exactly elsewhere is the nearest case of the test below: no separate pass for it.)
		const changed = [...new Set([...sigsWas.keys(), ...sigsNow.keys()])].filter((index) => sigsWas.get(index) !== sigsNow.get(index))
		if (changed.length > maxChangedRows) return true
		for (const from of changed) {
			if (!sigsWas.has(from)) continue
			for (const to of changed) {
				if (to === from || !sigsNow.has(to)) continue
				// (Nearer what row `from` held than what row `to` itself held: content moved, not a cell edited.)
				const fromThere = placesChanged(before.rows.get(from), -1, after.rows.get(to), -1, String).length
				if (fromThere <= 1 && fromThere < placesChanged(before.rows.get(to), -1, after.rows.get(to), -1, String).length) return true
			}
		}
	}
	return false
}

/** Whether some cell of the sheet reads `#REF!` now where the cell at its place didn't before. */
function newlyBroken(before: Spreadsheet, after: Spreadsheet, sheetId: string): boolean {
	const was = new Map(before.cells.filter((cell) => cell.sheet === sheetId).map((cell) => [cell.cell, cell.input ?? '']))
	return after.cells.some((cell) => cell.sheet === sheetId && !!cell.input?.includes('#REF!') && !was.get(cell.cell)?.includes('#REF!'))
}

/** A line kind's signatures before and after, as written and with other sheets' references relative too. */
interface LineReadings {
	was: Map<number, string>
	now: Map<number, string>
	/** The same with references to other sheets read relative (equal to the above when there are none). */
	all: { was: Map<number, string>; now: Map<number, string> }
}

/**
 * @description Where row `r` is for certain, on an EXACT, UNIQUE match (`exactFollower`), or END: at its own index
 * (STAY) or another (FOLLOW). An empty row r stays empty, or goes the same distance as its nearest filled rows,
 * each followed so.
 * @param rowsWas - the rows' signatures before, as written; `rowsNow` after; `…All` read relative
 * @param filledRows - the rows filled before, row r left out
 */
function exactly(r: number, column: number, rowsWas: Map<number, string>, rowsNow: Map<number, string>, rowsWasAll: Map<number, string>, rowsNowAll: Map<number, string>, filledRows: ReadonlySet<number>): CellFollowed {
	const followed = exactFollower(rowsWas, rowsNow, rowsWasAll, rowsNowAll)
	if (rowsWas.has(r)) {
		const there = followed(r)
		return there === undefined ? { ended: true } : { at: { row: there, col: column } }
	}
	const offsets = neighbours(filledRows, r).map((n) => {
		const there = followed(n)
		return there === undefined ? Number.NaN : there - n
	})
	if (!offsets.length || offsets.some((offset) => Number.isNaN(offset) || offset !== offsets[0])) return { ended: true }
	const there = r + offsets[0]
	return there < 0 || rowsNow.has(there) ? { ended: true } : { at: { row: there, col: column } }
}

/**
 * @description Where each row went for certain: its content as written found once before (at its own index) and
 * once after; read relative, found there too, or nowhere (a reference to another sheet a move kept as written),
 * never elsewhere and never alike another row. The relative reading alone never moves a draft.
 * → NOTE: requiring a match under both readings would end every draft in a row with a reference to another
 *   sheet that an insertion above shifts (it keeps `=Data!B4` as written, so read relative it changed).
 * @returns the row's index after, or undefined: no telling
 */
function exactFollower(rowsWas: Map<number, string>, rowsNow: Map<number, string>, rowsWasAll: Map<number, string>, rowsNowAll: Map<number, string>): (i: number) => number | undefined {
	const [onceWas, onceNow] = [onlyIndexes(rowsWas), onlyIndexes(rowsNow)]
	const relative = rowsWasAll !== rowsWas
	const [onceWasAll, onceNowAll] = relative ? [onlyIndexes(rowsWasAll), onlyIndexes(rowsNowAll)] : [onceWas, onceNow]
	return (i: number): number | undefined => {
		const sig = rowsWas.get(i)
		const there = sig === undefined ? undefined : onceNow.get(sig)
		if (sig === undefined || onceWas.get(sig) !== i || there === undefined || there < 0) return undefined
		if (!relative) return there
		const sigAll = rowsWasAll.get(i)!
		// (Unchanged where it stands under both readings: it stays, though alike others read relative, as a twin sorted
		// into its place would read exactly as it does: the accepted twin.)
		if (there === i && rowsNowAll.get(i) === sigAll) return there
		const thereAll = onceNowAll.get(sigAll)
		if (thereAll === undefined) return there
		return onceWasAll.get(sigAll) === i && thereAll === there ? there : undefined
	}
}

/**
 * @description What one arrival did to a sheet's cells, by rule v5 (see the section notes). Worked out per cell
 * asked about; building costs one pass over each version's cells.
 * @param before - the spreadsheet shown
 * @param after - the version arriving
 * @param sheetId - the sheet whose cells are judged
 * @example cellShift(before, withRowInsertedAbove, 's1').cell({ row: 4, col: 1 }) // → { at: { row: 5, col: 1 } } if its row is unique
 */
export function cellShift(before: Spreadsheet, after: Spreadsheet, sheetId: string): SheetShift {
	const was = gridOf(before, sheetId, false)
	const now = gridOf(after, sheetId, false)
	// (The second reading, built only when some formula refers to another sheet: else it equals the first.)
	const refersOut = (spreadsheet: Spreadsheet) => spreadsheet.cells.some((cell) => cell.sheet === sheetId && cell.input?.startsWith('=') && cell.input.includes('!'))
	const both = refersOut(before) || refersOut(after)
	const wasAll = both ? gridOf(before, sheetId, true) : was
	const nowAll = both ? gridOf(after, sheetId, true) : now
	// (Any sign of rows reordered, worked out once: then the draft only STAYs or FOLLOWs on an exact match.)
	let reorderedRows: boolean | undefined
	const reordered = () => (reorderedRows ??= rowsReordered(was, now, wasAll, nowAll, newlyBroken(before, after, sheetId)))

	/** Where each column went, judged leaving out row `r`. */
	const columnsFor = (r: number) => {
		const colsWas = signatures(was.cols, r)
		const colsNow = signatures(now.cols, r)
		// (Columns are read as written only: no operation moves a column while shifting its other-sheet references.)
		const colMoved = (j: number) => contentMoved(colsWas, colsNow, j)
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
		return { colsWas, colsNow, colMoved, moved, target, taken, placeOf, nameNow, nameWas }
	}

	/** The judgement for one cell. */
	const judge = ({ row: r, col: c }: CellPosition): CellFollowed => {
		const columns = columnsFor(r)
		const place = columns.placeOf(c)
		const skipNow = place ?? c
		const rowsWas = signatures(was.rows, c, columns.nameWas)
		const rowsNow = signatures(now.rows, skipNow, columns.nameNow)
		const rowsWasAll = both ? signatures(wasAll.rows, c, columns.nameWas) : rowsWas
		const rowsNowAll = both ? signatures(nowAll.rows, skipNow, columns.nameNow) : rowsNow
		/** Whether a row's old content turned up somewhere it wasn't, under either reading. */
		const rowMoved = (i: number) => contentMoved(rowsWas, rowsNow, i) || contentMoved(rowsWasAll, rowsNowAll, i)
		const sameRows = lastFilled(was.rows, r, c) === lastFilled(now.rows, r, skipNow)
		const rowKept = (i: number) => (rowsWas.get(i) ?? '') === (rowsNow.get(i) ?? '')
		const rowSame = rowKept(r)
		const filledRows = new Set([...rowsWas.keys()].filter((i) => i !== r))

		// Column c's place: found, or (3) changed where it stands.
		const { colsWas, colsNow } = columns
		const inPlace = (j: number) => !columns.taken(j) && (colsWas.get(j) === colsNow.get(j) || (columns.target(j) === undefined && !columns.colMoved(j)))
		// (Not beside a whole twin of column c, as written or read relative: the twin edited and swapped with it reads
		// cell for cell as column c edited in place.)
		const sameColumn = (grid: Grid, j: number) => !placesChanged(grid.cols.get(j), -1, grid.cols.get(c), -1, String).length
		const columnTwinNextDoor = neighbours(colsWas.keys(), c).some((j) => sameColumn(was, j) || sameColumn(wasAll, j))
		const changedInPlace = place === undefined && lastFilled(was.cols, c, r) === lastFilled(now.cols, c, r) && inPlace(c) && !columns.colMoved(c) && neighbours(colsWas.keys(), c).every(inPlace) && !columnTwinNextDoor
		// (Its row, holding something besides this cell, now holding nothing: deleted, or moved away. Its column the
		// same, and this cell's own input gone with it: a column cleared around it, which must write, leaves that.)
		const ownGone = !!was.rows.get(r)?.has(c) && !now.rows.get(r)?.has(skipNow)
		const columnEmptied = colsWas.has(c) && !colsNow.has(skipNow) && ownGone
		const emptied = (rowsWas.has(r) && !rowsNow.has(r)) || columnEmptied
		// (Any sign of rows reordered: only the exact match below, never a STAY that tolerates a changed cell.)
		if (!reordered()) {
			// Row r: (1) unchanged, or (2) changed where it stands, its column found; (3) unchanged, its column changed
			// in place. (Never both changed: rows moving change every column "in place", so one axis must vouch for the other.)
			// ((2) is one cell of the row edited, between unchanged neighbours: a record moved in, its formulas rewritten
			// past recognising, differs in more. Letting a neighbour edited in one cell vouch here too was measured to
			// let a record deleted and another put in its place, a neighbour's running total turned #REF!, read as kept.)
			const oneCellEdited = placesChanged(was.rows.get(r), c, now.rows.get(r), skipNow, columns.nameNow).length <= 1
			// (And what row r held, this cell included, alike neither nearest filled row under either reading: a twin next
			// to it, edited and sorted past it, reads cell for cell as an edit to row r itself. Only a whole twin next door
			// can swap places with it unseen: any other row between, or a cell of this column, would be seen to move.)
			const same = (grid: Grid, i: number) => !placesChanged(grid.rows.get(i), -1, grid.rows.get(r), -1, String).length
			const twinNextDoor = neighbours(filledRows, r).some((i) => same(was, i) || same(wasAll, i))
			const rowInPlace = rowSame || (oneCellEdited && neighbours(filledRows, r).every(rowKept) && !rowMoved(r) && !twinNextDoor)
			if (sameRows && !emptied && place !== undefined && rowInPlace) return { at: { row: r, col: place } }
			// (An empty row r is unchanged by anything, rows sorted included: its nearest filled rows vouch instead, each
			// unchanged or with one cell of it edited (a paste over two columns) in a column still holding another cell of
			// its own where it was, if it held any: a column replaced whole beside column c says nothing for row r.)
			const rowEdited = (i: number) => {
				const changed = placesChanged(was.rows.get(i), c, now.rows.get(i), skipNow, columns.nameNow)
				const j = Number(changed[0])
				return changed.length === 1 && !rowMoved(i) && !columns.taken(j) && keepsACell(was.cols.get(j), now.cols.get(j), [r, i])
			}
			const rowVouches = rowsWas.has(r) ? rowSame : rowSame && neighbours(filledRows, r).every((i) => rowKept(i) || rowEdited(i))
			if (sameRows && !emptied && changedInPlace && rowVouches) return { at: { row: r, col: c } }
		}

		// STAY or FOLLOW on an exact match (rows reordered, or counts changed below it):
		// Column c's place: found, or column c itself when no column moved and the count is the same.
		const column = place ?? (!columns.moved && lastFilled(was.cols, c, r) === lastFilled(now.cols, c, r) ? c : undefined)
		if (column === undefined || columnEmptied) return { ended: true }
		const kept = exactly(r, column, rowsWas, rowsNow, rowsWasAll, rowsNowAll, filledRows)
		if (!('at' in kept)) return kept
		// (Its column: some other row followed for certain holds, there, exactly what it held in column c, and none
		// holds something else instead (a cell cleared there, as a clear across the column does, proves nothing
		// either way); unless column c held nothing else and the column there holds nothing else either.)
		const followed = exactFollower(rowsWas, rowsNow, rowsWasAll, rowsNowAll)
		const ownCells = [...(was.cols.get(c) ?? [])].filter(([row]) => row !== r)
		let shown = false
		for (const [row, input] of ownCells) {
			const there = followed(row)
			const held = there === undefined ? undefined : now.cols.get(column)?.get(there)
			if (held === undefined) continue
			if (held !== input) return { ended: true }
			// (Evidence only where no other column holds the same there: a header two columns share proves nothing.)
			if (![...now.cols].some(([j, cells]) => j !== column && cells.get(there!) === input)) shown = true
		}
		const emptyBoth = !ownCells.length && [...(now.cols.get(column) ?? [])].every(([row]) => row === kept.at.row)
		return shown || emptyBoth ? kept : { ended: true }
	}

	// (Judged once per cell and per arrival: a selection's corners and ranges ask again.)
	const judged = new Map<string, CellFollowed>()
	/** Whole-line signatures for `rangeStays`, built on first use. */
	let whole: { rows: LineReadings; cols: LineReadings } | undefined
	const lines = (wasLines: Map<number, Map<number, string>>, nowLines: Map<number, Map<number, string>>, wasAllLines: Map<number, Map<number, string>>, nowAllLines: Map<number, Map<number, string>>): LineReadings => {
		const asWritten = { was: signatures(wasLines, -1), now: signatures(nowLines, -1) }
		return { ...asWritten, all: both ? { was: signatures(wasAllLines, -1), now: signatures(nowAllLines, -1) } : asWritten }
	}
	return {
		cell: (at) => {
			const key = `${at.row},${at.col}`
			let followed = judged.get(key)
			if (!followed) judged.set(key, (followed = judge(at)))
			return followed
		},
		rangeStays: (range) => {
			if (range.end.row - range.start.row >= maxRangeLines || range.end.col - range.start.col >= maxRangeLines) return false
			whole ??= { rows: lines(was.rows, now.rows, wasAll.rows, nowAll.rows), cols: lines(was.cols, now.cols, wasAll.cols, nowAll.cols) }
			const lastRow = (sigs: Map<number, string>) => Math.max(-1, ...sigs.keys())
			if (lastRow(whole.rows.was) !== lastRow(whole.rows.now) || lastRow(whole.cols.was) !== lastRow(whole.cols.now)) return false
			// (A line stays unchanged, or with one cell of it edited between unchanged neighbours, and its old content
			// nowhere new under either reading: a record sorted or dragged away leaves its content elsewhere.)
			const stays = ({ was: wasSigs, now: nowSigs, all }: LineReadings, wasLines: Map<number, Map<number, string>>, nowLines: Map<number, Map<number, string>>, line: number) => {
				if (contentMoved(wasSigs, nowSigs, line) || contentMoved(all.was, all.now, line)) return false
				const kept = (i: number) => (wasSigs.get(i) ?? '') === (nowSigs.get(i) ?? '')
				if (kept(line)) return true
				const oneCell = placesChanged(wasLines.get(line), -1, nowLines.get(line), -1, String).length <= 1
				const near = neighbours([...wasSigs.keys()].filter((i) => i !== line), line)
				// (Not beside a twin of it, as written or read relative: a twin edited and moved past it reads as it edited.)
				const twin = near.some((i) => wasSigs.get(i) === wasSigs.get(line) || all.was.get(i) === all.was.get(line))
				return oneCell && !twin && near.every(kept)
			}
			// (Rows reordered: each row of the range found exactly where it was, under both readings, or not at all.)
			const rows = whole.rows
			const exactRow = (row: number) => {
				const filled = new Set([...rows.was.keys()].filter((i) => i !== row))
				const kept = exactly(row, 0, rows.was, rows.now, rows.all.was, rows.all.now, filled)
				return 'at' in kept && kept.at.row === row
			}
			const rowStays = (row: number) => (reordered() ? exactRow(row) : stays(rows, was.rows, now.rows, row))
			for (let row = range.start.row; row <= range.end.row; row++) if (!rowStays(row)) return false
			for (let col = range.start.col; col <= range.end.col; col++) if (!stays(whole.cols, was.cols, now.cols, col)) return false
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
