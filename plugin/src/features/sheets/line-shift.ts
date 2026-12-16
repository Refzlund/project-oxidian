/*
	──────────────────────────────
	  Lines moved by someone else
	──────────────────────────────
	Where a cell went when another device's change arrived, so the cell being typed in and the selection
	follow it (`SheetSession.load`), once per arrival, chained across arrivals. The change arrives as a whole
	spreadsheet (the note's text read again and merged, `SheetView.#takeIn`), never as an operation, so it is
	read off the two versions, one axis at a time, from each line's signature: the INPUTS of its cells only
	(style, number formats and comments never decide anything), references in formulas blanked as inserting
	lines rewrites them. Only lines holding something are built; the empty stretches between cost nothing.

	→ KEY: the invariant. A draft is written only at a cell this is CERTAIN is its own; in every other case the
	  edit ends, a notice shows what was typed, and nothing is written. Losing a draft visibly is acceptable;
	  writing it onto another record never is. The policy, per axis:
	  (a) Nothing moved: the alignment of the lines' signatures (`matchLines`) pairs every paired line to its
	      own index, and each line it leaves unpaired before is unpaired at the same index after, edited in place
	      (its old content in no other unpaired line after, and the other way round: else lines were swapped).
	      A line emptied, or filled where none was, is no edit in place (an insertion fills one at the end).
	      The cell stays where it is, whatever happened to the contents of its line.
	  (b) Something moved, was inserted or deleted: a line follows only when its signature is non-empty and found
	      exactly once before and exactly once after (unchanged, and no other line like it). It goes there.
	  (c) Anything else ends it: its line changed in an arrival that moved lines, its signature isn't unique, or
	      there was no telling at all (every line changed, or the alignment's cap). An EMPTY line, though, follows
	      when its nearest filled lines above and below (those present) both followed by one same offset onto a
	      line empty now: the new record typed under a list follows the list.
	→ KEY: how each axis is read. Rows first, on what each holds in any column order (a column inserted or
	  moved changes no row). Columns then on their cells in rows paired by that, placed by the rows' old
	  indices (a row inserted, deleted or sorted changes no column). Rows once more on their cells placed by
	  column, as the columns were followed: two rows holding the same values in swapped columns differ.
	→ KEY: a range follows only as a whole: every row and every column of it by one same offset (`rangeShift`).
	→ NOTE: references typed into a draft formula (`=A5+` while rows are inserted above) aren't rewritten:
	  the operation isn't known, only where the lines went.
*/

import { matchLines } from '@oxidian/content'
import { parseCell, type CellPosition, type CellRange } from './address'
import type { Spreadsheet } from './model'
import type { Selection } from './selection'

/** Which axis made a cell's place uncertain. */
export type LostAxis = 'rows' | 'columns'

/** Where one cell went for certain, or which axis made that uncertain. */
export type CellFollowed = { at: CellPosition } | { lost: LostAxis }

/** What one arrival did to a sheet's cells: where each went, for certain, and whether anything moved. */
export interface SheetShift {
	/** Where a cell went (see the section notes). */
	cell(at: CellPosition): CellFollowed
	/** Whether nothing moved on either axis (case (a) on both): every cell stays put. */
	readonly still: boolean
}

/**
 * How far the alignment may search (`matchLines`' cap): past this many filled lines added or taken away between
 * the two versions (an edited or moved line counts twice; empty lines count nothing) there is no telling, and
 * case (c) applies to the whole axis. Bounds time and memory on a big sheet.
 */
const maxEdits = 400

/** Ranges longer than this along an axis aren't followed line by line: they collapse (`rangeShift`). */
const maxRangeLines = 10_000

/** Cell references (`A5`, `$B$12`), whole rows (`3:5`) and whole columns (`A:C`): what a shift rewrites. */
const references = /\$?\b[A-Za-z]{1,3}\$?\d+\b|\$?\b\d+:\$?\d+\b|\$?\b[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}\b/g

/** One cell holding an input, placed, with that input as compared. */
interface PlacedInput {
	row: number
	col: number
	/** The input, references in formulas blanked. */
	input: string
}

/** The filled lines of one axis, in order, with their signatures. */
interface Lines {
	/** Each filled line's index, ascending. */
	at: number[]
	/** Each one's signature. */
	signature: string[]
	/** Line index → its position in `at`. */
	index: Map<number, number>
}

/** How one axis moved, for certain. */
interface AxisShift {
	/** Case (a): nothing moved. */
	still: boolean
	/** Where a line went for certain (cases (a) and (b), and an empty line's offset), else null (case (c)). */
	follow(line: number): number | null
}

/** The cells of one sheet holding an input, placed. Inputs only: a styled empty cell holds nothing here. */
function placedInputs(spreadsheet: Spreadsheet, sheetId: string): PlacedInput[] {
	const placed: PlacedInput[] = []
	for (const cell of spreadsheet.cells) {
		if (cell.sheet !== sheetId || !cell.input) continue
		const at = parseCell(cell.cell)
		if (!at) continue
		const input = cell.input.includes('=') || cell.input.includes('{{') ? cell.input.replace(references, '#') : cell.input
		placed.push({ row: at.row, col: at.col, input })
	}
	return placed
}

/**
 * @description The filled lines along one axis: each line's cells' inputs, each with its place along the line
 * as `placeOf` names it (or none: then their order along the line doesn't count), sorted and joined.
 * @param lineOf - the line a cell is on, or null to leave the cell out
 */
function linesOf(cells: readonly PlacedInput[], lineOf: (cell: PlacedInput) => number | null, placeOf?: (cell: PlacedInput) => number | null): Lines {
	const byLine = new Map<number, string[]>()
	for (const cell of cells) {
		const line = lineOf(cell)
		const place = placeOf ? placeOf(cell) : undefined
		if (line === null || place === null) continue
		const part = place === undefined ? cell.input : `${place}\u0001${cell.input}`
		const parts = byLine.get(line)
		if (parts) parts.push(part)
		else byLine.set(line, [part])
	}
	const at = [...byLine.keys()].sort((a, b) => a - b)
	return { at, signature: at.map((line) => byLine.get(line)!.sort().join('\u0000')), index: new Map(at.map((line, i) => [line, i])) }
}

/**
 * @description The pairing of two versions' lines: for each line before (by position), its pair's position
 * after, or -1; null past the cap. Each line with its very own content at its very own index is paired with
 * itself first: when that explains the arrival (case (a), `keepsIndexes`), it IS the pairing, so lines alike
 * (`open|ann|4` twice) are never paired across each other, which would read an edit as a move. Otherwise the
 * longest common subsequence (`matchLines`).
 */
function pairing(was: Lines, now: Lines): Int32Array | null {
	const identity = new Int32Array(was.at.length).fill(-1)
	let kept = 0
	for (let i = 0; i < was.at.length; i++) {
		const j = now.index.get(was.at[i])
		if (j !== undefined && now.signature[j] === was.signature[i]) {
			identity[i] = j
			kept++
		}
	}
	if ((kept > 0 || !was.at.length) && keepsIndexes({ was, now, paired: identity })) return identity
	return matchLines(was.signature, now.signature, maxEdits)
}

/** Each paired line's index after, by its index before. */
function pairedIndexes(was: Lines, now: Lines, paired: Int32Array): Map<number, number> {
	const map = new Map<number, number>()
	paired.forEach((j, i) => j >= 0 && map.set(was.at[i], now.at[j]))
	return map
}

/** Two versions' lines and how they were paired (null past the cap). */
interface Aligned {
	was: Lines
	now: Lines
	paired: Int32Array | null
}

/**
 * @description Case (a) for one alignment: every pair keeps its index, and the lines left unpaired are the same
 * indices on both sides, each truly edited in place: what it held before is in no other unpaired line after,
 * and what it holds after was in no unpaired line before. (Two rows swapped around unchanged ones pair with
 * nothing either, but each one's content is still there, at the other.) A line emptied, or filled where none
 * was, is not "in place".
 */
function keepsIndexes({ was, now, paired }: Aligned): boolean {
	if (!paired) return false
	const unpairedNow = new Map(now.at.map((line, j) => [line, j]))
	for (let i = 0; i < was.at.length; i++) {
		const j = paired[i]
		if (j < 0) continue
		if (now.at[j] !== was.at[i]) return false
		unpairedNow.delete(now.at[j])
	}
	const unpairedBefore = was.at.flatMap((line, i) => (paired[i] < 0 ? [i] : []))
	// (A line filled where none was is no edit in place either: an insertion pushes the last line into one.)
	if (unpairedBefore.length !== unpairedNow.size) return false
	const leftBefore = new Set(unpairedBefore.map((i) => was.signature[i]))
	const leftAfter = new Set([...unpairedNow.values()].map((j) => now.signature[j]))
	return unpairedBefore.every((i) => unpairedNow.has(was.at[i]) && !leftAfter.has(was.signature[i]) && !leftBefore.has(now.signature[unpairedNow.get(was.at[i])!]))
}

/** How many of `at` (ascending) lie before `line`. */
function positionOf(at: readonly number[], line: number): number {
	let low = 0
	let high = at.length
	while (low < high) {
		const middle = (low + high) >> 1
		if (at[middle] < line) low = middle + 1
		else high = middle
	}
	return low
}

/**
 * @description How one axis moved, by the policy (see the section notes).
 * @param was - the axis's filled lines before, as followed by signature (case (b))
 * @param now - after
 * @param alignments - the alignments that must all keep their indexes for case (a); one past the cap means no telling
 * @param evidence - whether anything at all was paired (else no telling: case (c) for the whole axis)
 */
function axisShift(was: Lines, now: Lines, alignments: readonly Aligned[], evidence: boolean): AxisShift {
	const certain = evidence && alignments.every(({ paired }) => paired !== null)
	const still = certain && alignments.every(keepsIndexes)
	if (still) return { still, follow: (line) => line }
	if (!certain) return { still, follow: () => null }

	const once = (lines: Lines) => {
		const where = new Map<string, number>()
		lines.signature.forEach((signature, i) => where.set(signature, where.has(signature) ? -1 : lines.at[i]))
		return where
	}
	const onceBefore = once(was)
	const onceAfter = once(now)
	const nowFilled = new Set(now.at)
	/** Case (b): a filled line found once before and once after, unchanged. */
	const filledFollow = (line: number, signature: string) => {
		const to = onceAfter.get(signature)
		return onceBefore.get(signature) === line && to !== undefined && to >= 0 ? to : null
	}

	return {
		still,
		follow: (line) => {
			const position = positionOf(was.at, line)
			if (was.at[position] === line) return filledFollow(line, was.signature[position])
			// An empty line: its nearest filled neighbours (those present) followed by one same offset, onto an empty line.
			const offsets: number[] = []
			if (position > 0) offsets.push((filledFollow(was.at[position - 1], was.signature[position - 1]) ?? Number.NaN) - was.at[position - 1])
			if (position < was.at.length) offsets.push((filledFollow(was.at[position], was.signature[position]) ?? Number.NaN) - was.at[position])
			if (!offsets.length || offsets.some((offset) => Number.isNaN(offset) || offset !== offsets[0])) return null
			const to = line + offsets[0]
			return to >= 0 && !nowFilled.has(to) ? to : null
		}
	}
}

/**
 * @description What one arrival did to the cells of a sheet, by the policy in the section notes. Worked out
 * once; asking is cheap.
 * @param before - the spreadsheet shown
 * @param after - the version arriving
 * @param sheetId - the sheet whose cells are followed
 * @example cellShift(before, withRowInsertedAt2, 's1').cell({ row: 4, col: 1 }) // → { at: { row: 5, col: 1 } } if B5's row is unique
 */
export function cellShift(before: Spreadsheet, after: Spreadsheet, sheetId: string): SheetShift {
	const was = placedInputs(before, sheetId)
	const now = placedInputs(after, sheetId)

	// Rows on what they hold in any column order.
	const rowsWas = linesOf(was, (cell) => cell.row)
	const rowsNow = linesOf(now, (cell) => cell.row)
	const rowPairs = pairing(rowsWas, rowsNow)
	const rowMap = rowPairs && pairedIndexes(rowsWas, rowsNow, rowPairs)
	const rowBack = new Map([...(rowMap ?? [])].map(([from, to]) => [to, from]))

	// Columns on their cells in paired rows, placed by the rows' old indices.
	const colsWas = linesOf(was, (cell) => cell.col, (cell) => (rowMap?.has(cell.row) ? cell.row : null))
	const colsNow = linesOf(now, (cell) => cell.col, (cell) => rowBack.get(cell.row) ?? null)
	const colPairs = pairing(colsWas, colsNow)
	const colMap = colPairs && pairedIndexes(colsWas, colsNow, colPairs)

	const hasRows = rowsWas.at.length > 0
	const cols = axisShift(colsWas, colsNow, [{ was: colsWas, now: colsNow, paired: colPairs }], !hasRows || (colMap?.size ?? 0) > 0 || colsWas.at.length === 0)

	// Rows again on their cells placed by column, each column after named by the one it was for certain (cells
	// in columns not followed left out): two rows holding the same values in swapped columns differ.
	const followedCol = new Map<number, number | null>()
	for (const cell of was) if (!followedCol.has(cell.col)) followedCol.set(cell.col, cols.follow(cell.col))
	const named = new Map<number, number>()
	for (const [col, to] of followedCol) if (to !== null) named.set(to, col)
	const placedWas = linesOf(was, (cell) => cell.row, (cell) => (followedCol.get(cell.col) === null ? null : cell.col))
	const placedNow = linesOf(now, (cell) => cell.row, (cell) => (cols.still ? cell.col : (named.get(cell.col) ?? null)))
	const rowAlignments = [
		{ was: rowsWas, now: rowsNow, paired: rowPairs },
		{ was: placedWas, now: placedNow, paired: pairing(placedWas, placedNow) }
	]
	const rows = axisShift(rowsWas, rowsNow, rowAlignments, !hasRows || (rowMap?.size ?? 0) > 0)

	return {
		still: rows.still && cols.still,
		cell: (at) => {
			const row = rows.follow(at.row)
			if (row === null) return { lost: 'rows' }
			const col = cols.follow(at.col)
			if (col === null) return { lost: 'columns' }
			return { at: { row, col } }
		}
	}
}

/**
 * @description A range followed as a whole: every row and every column of it by one same offset, each for
 * certain; else the axis that stopped it (the caller collapses it). Past `maxRangeLines` along a moved axis, too.
 * @param range - the range before
 * @param shift - the arrival's shift (`cellShift`)
 */
export function rangeShift(range: CellRange, shift: SheetShift): { range: CellRange } | { lost: LostAxis } {
	if (shift.still) return { range }
	const offsetAlong = (from: number, to: number, place: (line: number) => CellPosition, axis: 'row' | 'col'): number | LostAxis => {
		const lost: LostAxis = axis === 'row' ? 'rows' : 'columns'
		if (to - from >= maxRangeLines) return lost
		let offset: number | null = null
		for (let line = from; line <= to; line++) {
			const followed = shift.cell(place(line))
			if (!('at' in followed)) return followed.lost
			const moved = followed.at[axis] - line
			if (offset !== null && moved !== offset) return lost
			offset = moved
		}
		return offset ?? 0
	}
	const rowOffset = offsetAlong(range.start.row, range.end.row, (row) => ({ row, col: range.start.col }), 'row')
	if (typeof rowOffset === 'string') return { lost: rowOffset }
	const colOffset = offsetAlong(range.start.col, range.end.col, (col) => ({ row: range.start.row, col }), 'col')
	if (typeof colOffset === 'string') return { lost: colOffset }
	return {
		range: {
			start: { row: range.start.row + rowOffset, col: range.start.col + colOffset },
			end: { row: range.end.row + rowOffset, col: range.end.col + colOffset }
		}
	}
}

/**
 * @description A selection after an arrival: every range followed as a whole (`rangeShift`); else collapsed to
 * its active cell, followed if that is certain, else left where it was (the grid keeps it inside, `keepSelection`).
 * @param selection - the selection on the sheet the shift was read for
 * @param shift - the arrival's shift (`cellShift`)
 * @returns the selection (`selection` itself when nothing moved), and the axis that collapsed it, if one did
 */
export function followedSelection(selection: Selection, shift: SheetShift): { selection: Selection; lost: LostAxis | null } {
	if (shift.still) return { selection, lost: null }
	const ranges: CellRange[] = []
	let lost: LostAxis | null = null
	for (const range of selection.ranges) {
		const followed = rangeShift(range, shift)
		if ('lost' in followed) {
			lost = followed.lost
			break
		}
		ranges.push(followed.range)
	}
	const follow = (at: CellPosition) => {
		const followed = shift.cell(at)
		return 'at' in followed ? followed.at : at
	}
	const active = follow(selection.active)
	if (lost) return { selection: { ranges: [{ start: active, end: active }], active, focus: active }, lost }
	const same = ranges.every((range, i) => range.start.row === selection.ranges[i].start.row && range.start.col === selection.ranges[i].start.col)
	if (same) return { selection, lost: null }
	return { selection: { ...selection, ranges, active, focus: follow(selection.focus) }, lost: null }
}
