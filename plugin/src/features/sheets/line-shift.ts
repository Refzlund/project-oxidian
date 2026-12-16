/*
	──────────────────────────────
	  Lines moved by someone else
	──────────────────────────────
	Where a cell went when another device's change arrived, so the cell being typed in and the selection
	follow their record (`SheetSession.load`): someone inserted, deleted, moved or sorted rows (or columns),
	possibly several of these in one arrival (an offline device's session arrives as one update). The change
	arrives as a whole spreadsheet (the note's text read again and merged, `SheetView.#takeIn`), never as an
	operation, so it is read off the two versions: each line holding something gets a signature of what it
	holds, and the lines are PAIRED: rows by a longest common subsequence of their signatures (`matchLines`),
	columns by sharing most of their contents. Paired lines stay paired, so a move or a sort elsewhere never
	shifts a line that didn't move, and the empty stretches between filled lines cost nothing.

	→ KEY: a filled line left unpaired goes, in this order: where its signature is, when that is found exactly
	  once before and once after (moved, as by a sort or a dragged row); onto the line at the same distance from
	  a paired neighbour (or from the top edge), only if that line is new (its signature is in no line before)
	  and shares a cell with it, or the lines between the neighbours were all rewritten where they stood; onto
	  the one new line sharing a cell with it that no other unpaired line shares (moved AND edited); where it
	  was, if the line there is unchanged or empty; else nowhere (null), and the caller writes nothing.
	→ KEY: an empty line goes the same distance from its nearest paired filled line (above first, so the row
	  under a list follows the list), onto a line that is empty now; else it stays if its own line is still empty.
	→ KEY: columns are paired first, on what they hold in any row order (a sort doesn't move columns, and a
	  row inserted or edited changes every column only a little; a tie goes to the column staying where it is);
	  rows then on each cell's column as that pairing maps it, so a column inserted doesn't change every row,
	  and rows holding the same values in different columns differ.
	→ GOTCHA: this is a best guess, never a guarantee: references in formulas are blanked (`=A5` and `=A6`
	  look alike), lines alike are paired in order, and a record rewritten in full can't be told from another.
	  The session checks the cell's record again before writing (`edit-record.ts`): a wrong guess loses a draft
	  (with a notice) rather than writing it where its row and column no longer hold what they held.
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
 * How far the rows' pairing may search (`matchLines`' cap): past this many filled rows added or taken away between
 * the two versions (a changed or moved line counts twice; empty lines count nothing) it gives up, and lines are
 * followed only by a signature found once, or kept where their line is unchanged or empty. Bounds time and memory.
 */
const maxEdits = 400

/** Cell references (`A5`, `$B$12`), whole rows (`3:5`) and whole columns (`A:C`): what a shift rewrites. */
const references = /\$?\b[A-Za-z]{1,3}\$?\d+\b|\$?\b\d+:\$?\d+\b|\$?\b[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}\b/g

/** One cell of a sheet, placed, with what it holds as a comparable string. */
interface PlacedCell {
	row: number
	col: number
	/** What it holds (`cellContent`). */
	content: string
}

/** The filled lines of one sheet along one axis, in order. */
interface Lines {
	/** Each filled line's index, ascending. */
	at: number[]
	/** Each one's signature: its parts, sorted and joined. */
	signature: string[]
	/** Each one's cells as compared: content, with its place along the line where places count. */
	parts: string[][]
	/** Line index → its position in `at`. */
	index: Map<number, number>
}

/**
 * @description What a cell holds, comparable across versions (references in formulas blanked, as inserting
 * lines rewrites them), or null for a cell holding nothing. The common cell, an input and nothing else, is read
 * straight off its input (the canonical JSON of `contentOf` is most of the cost of a big sheet).
 */
export function cellContent(cell: CellData): string | null {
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
		const content = at && cellContent(cell)
		if (at && content !== null) placed.push({ row: at.row, col: at.col, content })
	}
	return placed
}

/**
 * @description The filled lines along one axis, each with its signature: its cells' contents, each with its
 * place along the line as `placeOf` names it (or none: then the order along the line doesn't count).
 * Only filled lines are built, so a cell far down costs nothing for the empty stretch above it.
 */
function linesOf(cells: readonly PlacedCell[], axis: 'row' | 'col', placeOf?: (cell: PlacedCell) => string): Lines {
	const byLine = new Map<number, string[]>()
	for (const cell of cells) {
		const line = axis === 'row' ? cell.row : cell.col
		const part = placeOf ? `${placeOf(cell)}\u0001${cell.content}` : cell.content
		const parts = byLine.get(line)
		if (parts) parts.push(part)
		else byLine.set(line, [part])
	}
	const at = [...byLine.keys()].sort((a, b) => a - b)
	const parts = at.map((line) => byLine.get(line)!.sort())
	return { at, parts, signature: parts.map((p) => p.join('\u0000')), index: new Map(at.map((line, i) => [line, i])) }
}

/** How many of `at` (ascending) lie before `line`: its position, if it is filled. */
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
 * @description Pairs filled lines by a longest common subsequence of their signatures (rows: their order is
 * the sheet's). Null past `maxEdits`.
 * @returns for each line before (by position), its pair's position after, or -1
 */
function pairedInOrder(was: Lines, now: Lines): Int32Array | null {
	return matchLines(was.signature, now.signature, maxEdits)
}

/**
 * @description Pairs filled columns by what they share: each with the column after holding most of the same
 * contents (each counted once), when that is more than half of each and neither has a better match. Unlike an
 * exact signature, it survives rows inserted, deleted or edited (each changes every column a little), and
 * columns moved.
 * @returns for each column before (by position), its pair's position after, or -1
 */
function pairedByContent(was: Lines, now: Lines): Int32Array {
	const counted = (parts: readonly string[]) => {
		const counts = new Map<string, number>()
		for (const part of parts) counts.set(part, (counts.get(part) ?? 0) + 1)
		return counts
	}
	const holding = new Map<string, { at: number; count: number }[]>()
	now.parts.forEach((parts, j) => {
		for (const [part, count] of counted(parts)) {
			const list = holding.get(part)
			if (list) list.push({ at: j, count })
			else holding.set(part, [{ at: j, count }])
		}
	})
	const shared = was.parts.map((parts) => {
		const overlap = new Map<number, number>()
		for (const [part, count] of counted(parts)) for (const there of holding.get(part) ?? []) overlap.set(there.at, (overlap.get(there.at) ?? 0) + Math.min(count, there.count))
		return overlap
	})
	/** The best scoring position, or -1; a tie goes to the one at `stays` (the same column index), else to none. */
	const best = (scores: Iterable<[number, number]>, stays: (at: number) => boolean) => {
		let top = -1
		let topScore = 0
		let tied = false
		for (const [at, score] of scores) {
			if (score > topScore) [top, topScore, tied] = [at, score, false]
			else if (score === topScore && !stays(top)) [top, tied] = stays(at) ? [at, false] : [top, true]
		}
		return tied ? -1 : top
	}
	const bestBefore = new Map<number, number>()
	for (let j = 0; j < now.at.length; j++) {
		const scores = shared.flatMap((overlap, i): [number, number][] => (overlap.has(j) ? [[i, overlap.get(j)!]] : []))
		bestBefore.set(j, best(scores, (i) => was.at[i] === now.at[j]))
	}

	const paired = new Int32Array(was.at.length).fill(-1)
	shared.forEach((overlap, i) => {
		const j = best(overlap, (j) => now.at[j] === was.at[i])
		const score = overlap.get(j) ?? 0
		if (j >= 0 && bestBefore.get(j) === i && score * 2 > was.parts[i].length && score * 2 > now.parts[j].length) paired[i] = j
	})
	return paired
}

/**
 * @description Where each line went, from the two versions' filled lines and how they were paired (see the
 * section notes for the order of the rules).
 * @param was - before
 * @param now - after
 * @param paired - for each filled line before, its pair after (`pairedInOrder`, `pairedByContent`); null when
 *   no pairing could be made (then only lines found once are followed)
 */
function resolved(was: Lines, now: Lines, paired: Int32Array | null): LineMoved {
	const seenBefore = new Set(was.signature)
	const pairedNow = new Set(paired ?? [])
	const once = (lines: Lines) => {
		const where = new Map<string, number>()
		lines.signature.forEach((signature, i) => where.set(signature, where.has(signature) ? -1 : lines.at[i]))
		return where
	}
	let onceBefore: Map<string, number> | null = null
	let onceAfter: Map<string, number> | null = null
	const isEmptyNow = (line: number) => !now.index.has(line)
	const pairOf = (position: number) => paired?.[position] ?? -1

	/**
	 * The paired filled lines nearest a line, above and below (`skip`, its own position, left out): their
	 * positions before and after. Above, the top edge stands in for a missing one (it never moves); below, nothing.
	 */
	const anchors = (position: number, skip: number) => {
		let above = position - 1
		while (above >= 0 && (above === skip || pairOf(above) < 0)) above--
		let below = position
		while (below < was.at.length && (below === skip || pairOf(below) < 0)) below++
		return {
			above,
			below,
			floor: above >= 0 ? now.at[pairOf(above)] : -1,
			floorBefore: above >= 0 ? was.at[above] : -1,
			ceiling: below < was.at.length ? now.at[pairOf(below)] : Number.POSITIVE_INFINITY
		}
	}

	/** The lines at the same distance from the anchor above, then below, between the two anchors now. */
	const candidates = (line: number, position: number, skip: number): number[] => {
		const { below, floor, floorBefore, ceiling } = anchors(position, skip)
		const fits = (target: number) => target > floor && target < ceiling
		const found = [floor + (line - floorBefore)].filter(fits)
		if (below < was.at.length && fits(ceiling - (was.at[below] - line))) found.push(ceiling - (was.at[below] - line))
		return found
	}

	/**
	 * Whether the lines between a line's anchors were rewritten where they stood: filled at the very same
	 * distances from the anchor above before and after, each one now new (no signature it had before, no pair).
	 */
	const rewrittenInPlace = (position: number): boolean => {
		const { above, below, floor, floorBefore } = anchors(position + 1, position)
		const start = above >= 0 ? pairOf(above) + 1 : 0
		const end = below < was.at.length ? pairOf(below) : now.at.length
		if (end - start !== below - above - 1) return false
		for (let k = 0; k < end - start; k++) {
			const j = start + k
			if (now.at[j] - floor !== was.at[above + 1 + k] - floorBefore) return false
			if (seenBefore.has(now.signature[j]) || pairedNow.has(j)) return false
		}
		return true
	}

	/** Whether line `j` after is new: unpaired, and holding nothing a line held before. */
	const isNew = (j: number) => !pairedNow.has(j) && !seenBefore.has(now.signature[j])
	const shares = (a: readonly string[], b: ReadonlySet<string>) => a.some((part) => b.has(part))

	/**
	 * The line a left-out line went to when it was both moved and edited: the only new line sharing a cell with
	 * it, provided no other left-out line shares a cell with that one. Null when there's no single such line.
	 */
	const editedElsewhere = (position: number): number | null => {
		const parts = new Set(was.parts[position])
		const found = now.parts.flatMap((there, j) => (isNew(j) && shares(there, parts) ? [j] : []))
		if (found.length !== 1) return null
		const theirs = new Set(now.parts[found[0]])
		const rivals = was.parts.some((other, i) => i !== position && pairOf(i) < 0 && shares(other, theirs))
		return rivals ? null : now.at[found[0]]
	}

	return (line) => {
		const position = positionOf(was.at, line)
		const filled = was.at[position] === line

		if (!filled) {
			// (An empty line: the same distance from its paired neighbours, onto a line empty now; or where it was.)
			const target = candidates(line, position, -1).find(isEmptyNow)
			if (target !== undefined) return target
			return isEmptyNow(line) ? line : null
		}

		const pair = pairOf(position)
		if (pair >= 0) return now.at[pair]

		// Moved (a sort, a dragged row): its signature once before and once after.
		const signature = was.signature[position]
		onceBefore ??= once(was)
		onceAfter ??= once(now)
		const to = onceAfter.get(signature)
		if (onceBefore.get(signature) === line && to !== undefined && to >= 0) return to

		// Changed where it stood: onto a line new in this version, sharing a cell with it or rewritten in place.
		const parts = new Set(was.parts[position])
		for (const target of candidates(line, position + 1, position)) {
			const there = now.index.get(target)
			if (there === undefined || seenBefore.has(now.signature[there]) || pairedNow.has(there)) continue
			if (now.parts[there].some((part) => parts.has(part)) || rewrittenInPlace(position)) return target
		}

		// Moved and edited: the one new line sharing a cell with it, which shares one with no other line left out.
		const kin = editedElsewhere(position)
		if (kin !== null) return kin

		const here = now.index.get(line)
		return here === undefined || now.signature[here] === signature ? line : null
	}
}

/**
 * @description Where each cell of a sheet went between two versions: columns paired on what they hold, then
 * rows on their cells placed by that pairing (see the section notes). Worked out once; asking is cheap.
 * @param before - the spreadsheet shown
 * @param after - the version arriving
 * @param sheetId - the sheet whose cells are followed
 * @example cellShift(before, withRowInsertedAt2, 's1')({ row: 4, col: 1 }) // → { row: 5, col: 1 }
 */
export function cellShift(before: Spreadsheet, after: Spreadsheet, sheetId: string): CellMoved {
	const was = placedCells(before, sheetId)
	const now = placedCells(after, sheetId)
	const wasCols = linesOf(was, 'col')
	const nowCols = linesOf(now, 'col')
	const colMoved = same(wasCols, nowCols) ? stays : resolved(wasCols, nowCols, pairedByContent(wasCols, nowCols))
	// (Each column after named by the one it was before, so a column inserted or moved changes no row.)
	const colBefore = new Map<number, number>()
	for (const col of wasCols.at) {
		const to = colMoved(col)
		if (to !== null) colBefore.set(to, col)
	}
	const wasRows = linesOf(was, 'row', (cell) => String(cell.col))
	const nowRows = linesOf(now, 'row', (cell) => String(colBefore.get(cell.col) ?? `?${cell.col}`))
	const rowMoved = same(wasRows, nowRows) ? stays : resolved(wasRows, nowRows, pairedInOrder(wasRows, nowRows))

	return (at) => {
		const row = rowMoved(at.row)
		const col = colMoved(at.col)
		return row === null || col === null ? null : { row, col }
	}
}

/** Nothing moved. */
const stays: LineMoved = (line) => line

/** Whether two versions' filled lines are the very same: nothing to work out. */
function same(was: Lines, now: Lines): boolean {
	return was.at.length === now.at.length && was.at.every((line, i) => line === now.at[i] && was.signature[i] === now.signature[i])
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
