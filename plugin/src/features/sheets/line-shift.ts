/*
	──────────────────────────────
	  Lines moved by someone else
	──────────────────────────────
	Where a cell went when another device's change arrived, so the cell being typed in and the selection
	follow it (`SheetSession.load`): someone inserted or deleted rows above it, or columns left of it. The
	change arrives as a whole spreadsheet (the note's text read again and merged, `SheetView.#takeIn`), never
	as an operation, so the shift is read off the two versions: each row (and column) gets a signature of
	what it holds, and the offset under which the lines past the first difference line up best is the shift.
	Pure.

	→ KEY: a row's signature leaves out which column each cell is in, and a column's which row; and cell
	  references in inputs are blanked. Inserting rows moves cells within every column and rewrites `=A5` to
	  `=A6`, and neither may hide the rows' own match (nor read as a column shift).
	→ KEY: a shift is taken only when it lines up more of the lines past the first difference than no shift
	  does, and at least half of those it should have moved. An edit elsewhere in the same arrival leaves a
	  real shift standing; a chance likeness between two lines doesn't make one.
	→ GOTCHA: lines alike in what they hold (empty rows, a column of the same word) can't be told apart, so
	  a cell among them may be read as staying where it moved, or the other way round. It then lands on a
	  cell holding what it held, so an edit committed there writes over nothing different.
	→ NOTE: references typed into a draft formula (`=A5+` while rows are inserted above) aren't rewritten:
	  the operation isn't known, only where the lines went.
*/

import { parseCell, type CellPosition } from './address'
import { contentOf } from './arrived-cells'
import type { Spreadsheet } from './model'
import type { Selection } from './selection'

/** Where one line went: its index now, or null when it was deleted. */
export type LineMoved = (line: number) => number | null

/** Where one cell went: its position now, or null when its row or column was deleted. */
export type CellMoved = (at: CellPosition) => CellPosition | null

/** How many of the first lines past the difference are looked up for a shift to try. */
const probeLines = 8

/** How many of each probe's likes in the new version are tried, nearest first. */
const likesTried = 4

/** Cell references (`A5`, `$B$12`), whole rows (`3:5`) and whole columns (`A:C`): what a shift rewrites. */
const references = /\$?\b[A-Za-z]{1,3}\$?\d+\b|\$?\b\d+:\$?\d+\b|\$?\b[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}\b/g

/** Nothing moved. */
const stays: LineMoved = (line) => line

/**
 * @description What each non-empty row (or column) of a sheet holds, as one comparable string per line:
 * its cells' contents (`contentOf`, references blanked), sorted, so where in the line each sits doesn't count.
 * @param spreadsheet - the version read
 * @param sheetId - the sheet whose lines are read
 * @param axis - rows or columns
 * @returns line index → signature; lines holding nothing are absent
 */
function signatures(spreadsheet: Spreadsheet, sheetId: string, axis: 'row' | 'col'): Map<number, string> {
	const byLine = new Map<number, string[]>()
	for (const cell of spreadsheet.cells) {
		if (cell.sheet !== sheetId) continue
		const at = parseCell(cell.cell)
		const content = at && contentOf(cell.input ? { ...cell, input: cell.input.replace(references, '#') } : cell)
		if (!at || content === null) continue
		const line = axis === 'row' ? at.row : at.col
		const contents = byLine.get(line)
		if (contents) contents.push(content)
		else byLine.set(line, [content])
	}
	const signed = new Map<number, string>()
	for (const [line, contents] of byLine) signed.set(line, contents.sort().join('\u0000'))
	return signed
}

/**
 * @description The offset under which the lines from `from` on line up best between two versions: positive
 * when lines were inserted, negative when deleted, 0 for none (also when no offset convincingly beats none).
 * @param was - the lines before (`signatures`)
 * @param now - the lines after
 * @param from - the first line that differs
 */
function bestShift(was: ReadonlyMap<number, string>, now: ReadonlyMap<number, string>, from: number): number {
	const linesOf = new Map<string, number[]>()
	for (const [line, signature] of now) {
		const lines = linesOf.get(signature)
		if (lines) lines.push(line)
		else linesOf.set(signature, [line])
	}

	// Offsets to try: where each of the first lines past the difference has a like now, nearest first.
	const probes = [...was.keys()].filter((line) => line >= from).sort((a, b) => a - b)
	const tried = new Set<number>()
	for (const line of probes.slice(0, probeLines)) {
		const likes = (linesOf.get(was.get(line)!) ?? []).map((like) => like - line).sort((a, b) => Math.abs(a) - Math.abs(b))
		for (const shift of likes.slice(0, likesTried)) if (shift !== 0) tried.add(shift)
	}

	const matched = (shift: number) => probes.reduce((count, line) => count + (now.get(line + shift) === was.get(line) ? 1 : 0), 0)
	let best = 0
	let bestMatched = matched(0)
	for (const shift of tried) {
		const count = matched(shift)
		if (count > bestMatched || (count === bestMatched && best !== 0 && Math.abs(shift) < Math.abs(best))) {
			best = shift
			bestMatched = count
		}
	}
	if (best === 0) return 0

	// (The lines it should have moved: all of them past the difference, less those a deletion took.)
	const moved = best > 0 ? probes.length : probes.filter((line) => line >= from - best).length
	return bestMatched * 2 >= moved ? best : 0
}

/**
 * @description Where each row (or column) of a sheet went between two versions: inserted lines above it
 * push it down, deleted ones pull it up, and a line among the deleted ones is gone (null).
 * @param before - the spreadsheet shown
 * @param after - the version arriving
 * @param sheetId - the sheet whose lines are followed
 * @param axis - rows or columns
 * @example lineShift(before, withRowInsertedAt2, 's1', 'row')(4) // → 5
 */
export function lineShift(before: Spreadsheet, after: Spreadsheet, sheetId: string, axis: 'row' | 'col'): LineMoved {
	const was = signatures(before, sheetId, axis)
	const now = signatures(after, sheetId, axis)
	let from = Number.POSITIVE_INFINITY
	for (const [line, signature] of was) if (line < from && now.get(line) !== signature) from = line
	for (const [line, signature] of now) if (line < from && was.get(line) !== signature) from = line
	if (from === Number.POSITIVE_INFINITY) return stays

	const shift = bestShift(was, now, from)
	if (shift === 0) return stays
	return (line) => {
		if (line < from) return line
		if (shift > 0) return line + shift
		// Among the deleted lines, unless what it held is now just where the deletion would have put it.
		if (line < from - shift && was.get(line) !== now.get(line + shift)) return null
		return Math.max(0, line + shift)
	}
}

/**
 * @description Where each cell of a sheet went between two versions (`lineShift` on rows and on columns).
 * @param before - the spreadsheet shown
 * @param after - the version arriving
 * @param sheetId - the sheet whose cells are followed
 */
export function cellShift(before: Spreadsheet, after: Spreadsheet, sheetId: string): CellMoved {
	const row = lineShift(before, after, sheetId, 'row')
	const col = lineShift(before, after, sheetId, 'col')
	return (at) => {
		const movedRow = row(at.row)
		const movedCol = col(at.col)
		return movedRow === null || movedCol === null ? null : { row: movedRow, col: movedCol }
	}
}

/**
 * @description A selection moved with its cells: every corner where its cell went, one deleted left where
 * it was (the grid then keeps it inside, `keepSelection`).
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
