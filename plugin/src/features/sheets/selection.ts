/*
	──────────────────────────────
	   Selection and navigation
	──────────────────────────────
	Which cells are selected, and how the keys move that selection, exactly as Google Sheets does.
	Pure: the grid asks these functions what the next selection is and draws it.

	→ KEY: the last range is the current one. The active cell (where typing goes) is inside it, and
	  `focus` is the corner Shift+arrows move; the range always spans both, grown to whole merges.
	→ NOTE: Ctrl/Cmd+arrow follows Sheets: from a filled cell with a filled neighbour, to the last
	  filled cell of that run; otherwise to the next filled cell, or the edge of the grid.
	→ GOTCHA: rows and columns that are hidden are stepped over, never landed on.
*/

import { inRange, rangeOf, type CellPosition, type CellRange } from './address'

/** What is selected on one sheet. */
export interface Selection {
	/** The selected ranges, never empty; the last one holds the active cell. */
	ranges: CellRange[]
	/** The active cell: where typing goes. A merge's top-left cell when it is in one. */
	active: CellPosition
	/** The corner of the last range opposite the active cell, which Shift+arrows move. */
	focus: CellPosition
	/** The column a run of Tabs started in, so the next Enter goes back to it (as in Sheets). */
	tabStart?: number
}

/** What navigation needs to know about a sheet. */
export interface GridInfo {
	/** How many rows and columns the grid shows; moving stops at their end. */
	rows: number
	cols: number
	/** Whether a cell shows nothing (no input and no spilled value). */
	isEmpty(row: number, col: number): boolean
	isRowHidden(row: number): boolean
	isColHidden(col: number): boolean
	/** The merged range a cell belongs to, or null. */
	mergeAt(row: number, col: number): CellRange | null
	/** The area holding values (from A1), for End and Ctrl+End; null when the sheet is empty. */
	used: CellRange | null
	/** Rows in one screen, for Page Up and Page Down. */
	pageRows: number
}

/** A direction of travel. */
export type Direction = 'up' | 'down' | 'left' | 'right'

/** How far one key moves. */
const steps: Record<Direction, { dRow: number; dCol: number }> = {
	up: { dRow: -1, dCol: 0 },
	down: { dRow: 1, dCol: 0 },
	left: { dRow: 0, dCol: -1 },
	right: { dRow: 0, dCol: 1 }
}

/** A selection of one cell (or the merge it is in). */
export function selectCell(at: CellPosition, grid: GridInfo): Selection {
	const merge = grid.mergeAt(at.row, at.col)
	const active = merge ? { ...merge.start } : { row: at.row, col: at.col }
	return { ranges: [merge ?? rangeOf(active, active)], active, focus: { ...active } }
}

/** Shift+click or a drag: the current range now runs from the active cell to `to`. */
export function extendTo(selection: Selection, to: CellPosition, grid: GridInfo): Selection {
	const focus = clamp(to, grid)
	const range = growToMerges(rangeOf(selection.active, focus), grid)
	return { ranges: [...selection.ranges.slice(0, -1), range], active: selection.active, focus }
}

/** Ctrl/Cmd+click: one more range, holding the new active cell. */
export function addCell(selection: Selection, at: CellPosition, grid: GridInfo): Selection {
	const single = selectCell(at, grid)
	return { ...single, ranges: [...selection.ranges, ...single.ranges] }
}

/** An arrow key without Shift: one cell further (or to the edge of the data, with `toEdge`). */
export function move(selection: Selection, direction: Direction, grid: GridInfo, toEdge = false): Selection {
	const from = edgeOfMerge(selection.active, direction, grid)
	const to = toEdge ? jumpToEdge(from, direction, grid) : stepFrom(from, direction, grid)
	return selectCell(to, grid)
}

/** Shift+arrow: the moving corner goes one cell further (or to the edge of the data), the active cell stays. */
export function extend(selection: Selection, direction: Direction, grid: GridInfo, toEdge = false): Selection {
	const range = currentRange(selection)
	const { active, focus } = selection
	// Growing, the range's own edge is the start: a range a merge made taller keeps growing past it.
	const from = { ...focus }
	if (direction === 'down' && focus.row >= active.row) from.row = range.end.row
	if (direction === 'up' && focus.row <= active.row) from.row = range.start.row
	if (direction === 'right' && focus.col >= active.col) from.col = range.end.col
	if (direction === 'left' && focus.col <= active.col) from.col = range.start.col
	const to = toEdge ? jumpToEdge(from, direction, grid) : stepFrom(from, direction, grid)
	return extendTo(selection, to, grid)
}

/** Home (to the first column), Ctrl/Cmd+Home (to A1), End (to the last column with data) and Ctrl/Cmd+End (to the last cell with data). */
export function home(selection: Selection, grid: GridInfo, wholeSheet: boolean, extendIt = false): Selection {
	const to = { row: wholeSheet ? firstVisible(0, grid.rows, grid.isRowHidden) : selection.active.row, col: firstVisible(0, grid.cols, grid.isColHidden) }
	return extendIt ? extendTo(selection, to, grid) : selectCell(to, grid)
}

/** End and Ctrl/Cmd+End; see `home`. */
export function end(selection: Selection, grid: GridInfo, wholeSheet: boolean, extendIt = false): Selection {
	const used = grid.used
	const to = {
		row: wholeSheet ? (used?.end.row ?? 0) : selection.active.row,
		col: used?.end.col ?? 0
	}
	return extendIt ? extendTo(selection, to, grid) : selectCell(to, grid)
}

/** Page Up / Page Down: a screen of rows up or down, the column kept. */
export function page(selection: Selection, down: boolean, grid: GridInfo, extendIt = false): Selection {
	const from = extendIt ? selection.focus : selection.active
	let row = from.row
	for (let moved = 0; moved < grid.pageRows; moved++) {
		const next = nextVisible(row, down ? 1 : -1, grid.rows, grid.isRowHidden)
		if (next === row) break
		row = next
	}
	const to = { row, col: from.col }
	return extendIt ? extendTo(selection, to, grid) : selectCell(to, grid)
}

/** The key that moves the active cell after typing, or inside a selection. */
export type CommitKey = 'tab' | 'shift-tab' | 'enter' | 'shift-enter'

/**
 * Tab, Shift+Tab, Enter and Shift+Enter. Inside a selection of several cells, the active cell moves
 * through it (row by row for Tab, column by column for Enter, wrapping round) and the selection stays.
 * Otherwise Tab moves right and Enter down; Enter after a run of Tabs goes back to the column the run
 * started in, one row down, as in Sheets.
 */
export function advance(selection: Selection, key: CommitKey, grid: GridInfo): Selection {
	const range = selection.ranges[selection.ranges.length - 1]
	const several = selection.ranges.length > 1 || range.start.row !== range.end.row || range.start.col !== range.end.col
	if (several && !isOneMerge(range, grid)) return { ...selection, active: cycle(selection, key, grid), tabStart: undefined }

	if (key === 'tab' || key === 'shift-tab') {
		const next = move(selection, key === 'tab' ? 'right' : 'left', grid)
		return { ...next, tabStart: selection.tabStart ?? selection.active.col }
	}
	const down = key === 'enter'
	const start = down && selection.tabStart !== undefined ? { row: selection.active.row, col: selection.tabStart } : selection.active
	return move({ ...selection, active: start }, down ? 'down' : 'up', grid)
}

/** Shift+Space: whole rows of the current range. */
export function selectRows(selection: Selection, grid: GridInfo): Selection {
	const range = selection.ranges[selection.ranges.length - 1]
	const rows = { start: { row: range.start.row, col: 0 }, end: { row: range.end.row, col: grid.cols - 1 } }
	return { ranges: [...selection.ranges.slice(0, -1), rows], active: selection.active, focus: { row: selection.focus.row, col: grid.cols - 1 } }
}

/** Ctrl/Cmd+Space: whole columns of the current range. */
export function selectColumns(selection: Selection, grid: GridInfo): Selection {
	const range = selection.ranges[selection.ranges.length - 1]
	const cols = { start: { row: 0, col: range.start.col }, end: { row: grid.rows - 1, col: range.end.col } }
	return { ranges: [...selection.ranges.slice(0, -1), cols], active: selection.active, focus: { row: grid.rows - 1, col: selection.focus.col } }
}

/** Ctrl/Cmd+A, or the corner button: every cell of the grid, the active cell kept. */
export function selectAll(selection: Selection, grid: GridInfo): Selection {
	return {
		ranges: [{ start: { row: 0, col: 0 }, end: { row: grid.rows - 1, col: grid.cols - 1 } }],
		active: selection.active,
		focus: { row: grid.rows - 1, col: grid.cols - 1 }
	}
}

/** A whole row or column (from its header), extended from the active one with Shift, added with Ctrl/Cmd. */
export function selectLines(selection: Selection, axis: 'row' | 'col', from: number, to: number, grid: GridInfo, add = false): Selection {
	const low = Math.min(from, to)
	const high = Math.max(from, to)
	const range: CellRange =
		axis === 'row'
			? { start: { row: low, col: 0 }, end: { row: high, col: grid.cols - 1 } }
			: { start: { row: 0, col: low }, end: { row: grid.rows - 1, col: high } }
	const active = axis === 'row' ? { row: from, col: firstVisible(0, grid.cols, grid.isColHidden) } : { row: firstVisible(0, grid.rows, grid.isRowHidden), col: from }
	const focus = axis === 'row' ? { row: to, col: grid.cols - 1 } : { row: grid.rows - 1, col: to }
	return { ranges: add ? [...selection.ranges, range] : [range], active, focus }
}

/** Whether a cell is selected. */
export function isSelected(selection: Selection, at: CellPosition): boolean {
	return selection.ranges.some((range) => inRange(range, at))
}

/** The current range (the last one). */
export const currentRange = (selection: Selection) => selection.ranges[selection.ranges.length - 1]

/** Whether the selection is one cell (or one merge). */
export function isSingleCell(selection: Selection, grid: GridInfo): boolean {
	if (selection.ranges.length !== 1) return false
	const range = selection.ranges[0]
	return (range.start.row === range.end.row && range.start.col === range.end.col) || isOneMerge(range, grid)
}

/** A range grown until every merge it touches is wholly inside it. */
export function growToMerges(range: CellRange, grid: GridInfo): CellRange {
	let current = range
	// Each pass may take in a merge that reaches further; a few passes settle any real sheet.
	for (let pass = 0; pass < 8; pass++) {
		let grown = current
		for (let row = current.start.row; row <= current.end.row; row++) {
			for (const col of [current.start.col, current.end.col]) grown = withMerge(grown, grid.mergeAt(row, col))
		}
		for (let col = current.start.col; col <= current.end.col; col++) {
			for (const row of [current.start.row, current.end.row]) grown = withMerge(grown, grid.mergeAt(row, col))
		}
		if (sameRange(grown, current)) return current
		current = grown
	}
	return current
}

/**
 * @description The selection kept on the same cells after the sheet changed under it (another device's
 * change): each range cut to the grid (rows or columns removed at its end), grown to whole merges (cells
 * merged since), and the active cell and focus kept inside the grid and on a merge's top-left cell.
 * @returns `selection` itself when it still fits, so nothing that follows it is told of a change
 */
export function keepSelection(selection: Selection, grid: GridInfo): Selection {
	const ranges = selection.ranges.map((range) => growToMerges(rangeOf(clamp(range.start, grid), clamp(range.end, grid)), grid))
	const inside = clamp(selection.active, grid)
	const merge = grid.mergeAt(inside.row, inside.col)
	const active = merge ? merge.start : inside
	const focus = clamp(selection.focus, grid)
	const same =
		ranges.every((range, i) => sameRange(range, selection.ranges[i])) &&
		active.row === selection.active.row &&
		active.col === selection.active.col &&
		focus.row === selection.focus.row &&
		focus.col === selection.focus.col
	if (same) return selection
	return { ...selection, ranges, active: { ...active }, focus }
}

/** Keeps a position inside the grid. */
export function clamp(at: CellPosition, grid: GridInfo): CellPosition {
	return { row: Math.max(0, Math.min(grid.rows - 1, at.row)), col: Math.max(0, Math.min(grid.cols - 1, at.col)) }
}

/** Whether a range is exactly one merge. */
function isOneMerge(range: CellRange, grid: GridInfo): boolean {
	const merge = grid.mergeAt(range.start.row, range.start.col)
	return !!merge && sameRange(merge, range)
}

/** Two ranges cover the same cells. */
function sameRange(a: CellRange, b: CellRange): boolean {
	return a.start.row === b.start.row && a.start.col === b.start.col && a.end.row === b.end.row && a.end.col === b.end.col
}

/** A range grown to hold a merge (or the same range without one). */
function withMerge(range: CellRange, merge: CellRange | null): CellRange {
	if (!merge) return range
	return rangeOf(
		{ row: Math.min(range.start.row, merge.start.row), col: Math.min(range.start.col, merge.start.col) },
		{ row: Math.max(range.end.row, merge.end.row), col: Math.max(range.end.col, merge.end.col) }
	)
}

/** Moving out of a merge starts from its far side in that direction. */
function edgeOfMerge(at: CellPosition, direction: Direction, grid: GridInfo): CellPosition {
	const merge = grid.mergeAt(at.row, at.col)
	if (!merge) return at
	if (direction === 'down') return { row: merge.end.row, col: at.col }
	if (direction === 'right') return { row: at.row, col: merge.end.col }
	return at
}

/** One visible cell further, or the same cell at the grid's edge. */
function stepFrom(at: CellPosition, direction: Direction, grid: GridInfo): CellPosition {
	const { dRow, dCol } = steps[direction]
	if (dRow) return { row: nextVisible(at.row, dRow, grid.rows, grid.isRowHidden), col: at.col }
	return { row: at.row, col: nextVisible(at.col, dCol, grid.cols, grid.isColHidden) }
}

/** Ctrl/Cmd+arrow: the end of a run of filled cells, the next filled cell, or the grid's edge. */
function jumpToEdge(at: CellPosition, direction: Direction, grid: GridInfo): CellPosition {
	let current = at
	let next = stepFrom(current, direction, grid)
	if (next.row === current.row && next.col === current.col) return current
	const filled = (p: CellPosition) => !grid.isEmpty(p.row, p.col)

	if (filled(current) && filled(next)) {
		while (filled(next)) {
			current = next
			next = stepFrom(current, direction, grid)
			if (next.row === current.row && next.col === current.col) return current
		}
		return current
	}
	current = next
	while (!filled(current)) {
		next = stepFrom(current, direction, grid)
		if (next.row === current.row && next.col === current.col) return current
		current = next
	}
	return current
}

/** The next index in a direction that isn't hidden; `from` itself at the edge. */
function nextVisible(from: number, delta: number, count: number, hidden: (i: number) => boolean): number {
	for (let i = from + delta; i >= 0 && i < count; i += delta) if (!hidden(i)) return i
	return from
}

/** The first index that isn't hidden (0 when all are). */
function firstVisible(from: number, count: number, hidden: (i: number) => boolean): number {
	for (let i = from; i < count; i++) if (!hidden(i)) return i
	return 0
}

/** The active cell's next place inside the current range: Tab goes along rows, Enter down columns, wrapping round. */
function cycle(selection: Selection, key: CommitKey, grid: GridInfo): CellPosition {
	const range = currentRange(selection)
	const byRow = key === 'tab' || key === 'shift-tab'
	const forward = key === 'tab' || key === 'enter'
	const width = range.end.col - range.start.col + 1
	const height = range.end.row - range.start.row + 1
	const total = width * height
	const indexOf = (p: CellPosition) => (byRow ? (p.row - range.start.row) * width + (p.col - range.start.col) : (p.col - range.start.col) * height + (p.row - range.start.row))
	const at = (i: number): CellPosition =>
		byRow ? { row: range.start.row + Math.floor(i / width), col: range.start.col + (i % width) } : { row: range.start.row + (i % height), col: range.start.col + Math.floor(i / height) }

	let index = indexOf(selection.active)
	// Past hidden cells and cells a merge covers (but not its own top-left cell).
	for (let tries = 0; tries < Math.min(total, 100_000); tries++) {
		index = (index + (forward ? 1 : total - 1)) % total
		const p = at(index)
		if (grid.isRowHidden(p.row) || grid.isColHidden(p.col)) continue
		const merge = grid.mergeAt(p.row, p.col)
		if (merge && (merge.start.row !== p.row || merge.start.col !== p.col)) continue
		return p
	}
	return selection.active
}
