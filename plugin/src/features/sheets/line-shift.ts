/*
	──────────────────────────────
	  Lines moved by someone else
	──────────────────────────────
	Where a cell went when another device's change arrived, so the cell being typed in and the selection
	follow their record (`SheetSession.load`): someone inserted, deleted, moved or sorted rows (or columns).
	The change arrives as a whole spreadsheet (the note's text read again and merged, `SheetView.#takeIn`),
	never as an operation, so it is read off the two versions: each line gets a signature of what it holds,
	and the two sequences of signatures are ALIGNED (a longest common subsequence, `matchLines`). Lines the
	alignment pairs stay paired, so a move or a sort elsewhere never shifts a line that didn't move.

	→ KEY: a line the alignment leaves out is followed only on evidence: its signature found once before and
	  once after (moved, as by a sort or a dragged row); or its neighbours paired with the same number of lines
	  between them (changed where it stood). Otherwise it stays where it was only if the line there now is
	  unchanged or empty, else it is lost (null): the caller then writes nothing, rather than onto another record.
	→ KEY: columns are aligned first, on what each holds in any row order (a sort doesn't move columns); rows
	  then on each cell's column as that alignment maps it, so a column inserted doesn't change every row, and
	  rows holding the same values in different columns differ.
	→ GOTCHA: what a signature can't tell apart. A column's ignores row order, so two columns holding the same
	  values in a different order look alike. References in formulas are blanked (`=A5` and `=A6` alike), as an
	  insertion rewrites them. Among lines alike the alignment pairs them in order, and a moved one isn't
	  followed (its signature isn't found once): it stays only where its line is unchanged or empty. Empty lines
	  are all alike, so a cell in an empty row may stay put while rows above it were inserted: it then writes
	  into an empty row.
	→ NOTE: references typed into a draft formula (`=A5+` while rows are inserted above) aren't rewritten:
	  the operation isn't known, only where the lines went.
*/

import { matchLines } from '@oxidian/content'
import { parseCell, type CellPosition } from './address'
import { contentOf } from './arrived-cells'
import type { CellData, Spreadsheet } from './model'
import type { Selection } from './selection'

/** Where one line went: its index now, or null when it is lost (deleted, or no telling where it went). */
export type LineMoved = (line: number) => number | null

/** Where one cell went: its position now, or null when its row or column is lost. */
export type CellMoved = (at: CellPosition) => CellPosition | null

/**
 * How far the alignment may search (`matchLines`' cap): past this many lines added or taken away between the two
 * versions (a changed or moved line counts twice) it gives up, and only lines found once are followed, the rest
 * staying where their line is unchanged or empty. Bounds time and memory on a big sheet.
 */
const maxEdits = 400

/** Cell references (`A5`, `$B$12`), whole rows (`3:5`) and whole columns (`A:C`): what a shift rewrites. */
const references = /\$?\b[A-Za-z]{1,3}\$?\d+\b|\$?\b\d+:\$?\d+\b|\$?\b[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}\b/g

/** One cell of a sheet, placed, with what it holds as a comparable string. */
interface PlacedCell {
	row: number
	col: number
	/** What it holds (`contentOf`, references in formulas blanked). */
	content: string
}

/**
 * @description What a cell holds, comparable across versions, or null for a cell holding nothing. The common
 * cell, an input and nothing else, is read straight off its input (the canonical JSON of `contentOf` is most of
 * the cost of a big sheet).
 */
function contentKey(cell: CellData): string | null {
	const input = cell.input && (cell.input.includes('=') || cell.input.includes('{{')) ? cell.input.replace(references, '#') : cell.input
	let keys = 0
	for (const _ in cell) keys++
	// (The very string `contentOf` gives such a cell, so a cell read either way compares equal.)
	if (keys === 3 && input !== undefined) return input === '' ? null : `{"input":${JSON.stringify(input)}}`
	return contentOf(input === cell.input ? cell : { ...cell, input })
}

/** The cells of one sheet holding something, placed. */
function placedCells(spreadsheet: Spreadsheet, sheetId: string): PlacedCell[] {
	const placed: PlacedCell[] = []
	for (const cell of spreadsheet.cells) {
		if (cell.sheet !== sheetId) continue
		const at = parseCell(cell.cell)
		const content = at && contentKey(cell)
		if (at && content !== null) placed.push({ row: at.row, col: at.col, content })
	}
	return placed
}

/**
 * @description One signature per line, `length` of them (empty lines `''`): the contents of the line's cells,
 * each with its place along the line as `placeOf` names it (or none), in that order.
 * @param placeOf - the name of a cell's place along the line; absent, the signature ignores places (sorted contents)
 */
function signatures(cells: readonly PlacedCell[], axis: 'row' | 'col', length: number, placeOf?: (cell: PlacedCell) => string): string[] {
	const byLine: string[][] = Array.from({ length }, () => [])
	for (const cell of cells) byLine[axis === 'row' ? cell.row : cell.col].push(placeOf ? `${placeOf(cell)}\u0001${cell.content}` : cell.content)
	return byLine.map((parts) => (parts.length ? parts.sort().join('\u0000') : ''))
}

/**
 * @description Where each line went, from the two sequences of signatures (see the section notes).
 * @param was - before, one signature per line
 * @param now - after, as many lines
 */
function aligned(was: readonly string[], now: readonly string[]): LineMoved {
	if (was.every((signature, i) => signature === now[i])) return (line) => line
	const matched = matchLines(was, now, maxEdits)
	const once = (lines: readonly string[]) => {
		const index = new Map<string, number>()
		lines.forEach((signature, i) => signature && index.set(signature, index.has(signature) ? -1 : i))
		return index
	}
	let onceBefore: Map<string, number> | null = null
	let onceAfter: Map<string, number> | null = null

	return (line) => {
		if (line >= was.length) return line
		const paired = matched?.[line] ?? -1
		if (paired >= 0) return paired

		// Moved (a sort, a dragged row): its signature once before and once after.
		const signature = was[line]
		if (signature) {
			onceBefore ??= once(was)
			onceAfter ??= once(now)
			const to = onceAfter.get(signature)
			if (onceBefore.get(signature) === line && to !== undefined && to >= 0) return to
		}

		// Changed where it stood: paired neighbours with as many lines between them before as after.
		if (matched) {
			let above = line - 1
			while (above >= 0 && matched[above] < 0) above--
			let below = line + 1
			while (below < was.length && matched[below] < 0) below++
			const from = above < 0 ? -1 : matched[above]
			const to = below >= was.length ? now.length : matched[below]
			if (below - above === to - from) return from + (line - above)
		}

		return now[line] === signature || now[line] === '' ? line : null
	}
}

/**
 * @description Where each cell of a sheet went between two versions: columns aligned on what they hold, then
 * rows on their cells placed by that alignment (see the section notes). Worked out once; asking is cheap.
 * @param before - the spreadsheet shown
 * @param after - the version arriving
 * @param sheetId - the sheet whose cells are followed
 * @example cellShift(before, withRowInsertedAt2, 's1')({ row: 4, col: 1 }) // → { row: 5, col: 1 }
 */
export function cellShift(before: Spreadsheet, after: Spreadsheet, sheetId: string): CellMoved {
	const was = placedCells(before, sheetId)
	const now = placedCells(after, sheetId)
	// (Lines past the cells in use stay where they are: empty lines are all alike, see the section notes.)
	let rows = 0
	let cols = 0
	for (const cell of [...was, ...now]) {
		rows = Math.max(rows, cell.row + 1)
		cols = Math.max(cols, cell.col + 1)
	}

	const colMoved = aligned(signatures(was, 'col', cols), signatures(now, 'col', cols))
	// (Each column after named by the one it was before, so a column inserted or moved changes no row.)
	const colBefore = new Map<number, number>()
	for (let col = 0; col < cols; col++) {
		const to = colMoved(col)
		if (to !== null) colBefore.set(to, col)
	}
	const rowMoved = aligned(
		signatures(was, 'row', rows, (cell) => String(cell.col)),
		signatures(now, 'row', rows, (cell) => String(colBefore.get(cell.col) ?? `?${cell.col}`))
	)

	return (at) => {
		const row = rowMoved(at.row)
		const col = colMoved(at.col)
		return row === null || col === null ? null : { row, col }
	}
}

/**
 * @description A selection moved with its cells: every corner where its cell went, one lost left where it
 * was (the grid then keeps it inside, `keepSelection`).
 * @param selection - the selection on the sheet the shift was read for
 * @param moved - where its cells went (`cellShift`)
 * @returns `selection` itself when nothing in it moved
 */
export function followedSelection(selection: Selection, moved: CellMoved): Selection {
	let changed = false
	const follow = (at: CellPosition): CellPosition => {
		const to = moved(at)
		if (!to || (to.row === at.row && to.col === at.col)) return at
		changed = true
		return to
	}
	const ranges = selection.ranges.map((range) => ({ start: follow(range.start), end: follow(range.end) }))
	const active = follow(selection.active)
	const focus = follow(selection.focus)
	return changed ? { ...selection, ranges, active, focus } : selection
}
