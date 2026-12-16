import { describe, expect, test } from 'bun:test'
import { formatCell, parseRange, type CellRange } from './address'
import { spreadsheetWith } from './engine/workbook-fixture'
import { inverseOp, transformPair, transformRuns } from './line-transform'
import type { Spreadsheet } from './model'
import { movedAddress, replayOp } from './op-replay'
import type { LineOp } from './sheet-ops'

/*
	Two structural changes made at the same moment (`line-transform.ts`), checked by doing them: whichever is done
	first, the other transformed after it gives the same cells, every one with its own content.
*/

/** Inserted or deleted lines. */
type Lines = Extract<LineOp, { kind: 'lines' }>

/** A grid of 12 rows by 6 columns, each cell naming where it started, and a few formulas reading other cells. */
function grid(): Spreadsheet {
	const cells: Record<string, string> = {}
	for (let row = 0; row < 12; row++) for (let col = 0; col < 6; col++) cells[formatCell({ row, col })] = `r${row}c${col}`
	Object.assign(cells, { G1: '=A3', G5: '=B9+C2', H2: '=SUM(A4:B6)' })
	return spreadsheetWith(cells)
}

/** The range references the grid's formulas start with (only `H2`'s `A4:B6`). */
const gridRanges: CellRange[] = grid().cells.flatMap((c) => (c.input?.match(/[A-Z]+\d+:[A-Z]+\d+/g) ?? []).map((text) => parseRange(text)!))

/** A seeded random number in [0, n). */
function random(seed: number) {
	let state = seed
	return (n: number) => {
		state = (state * 1103515245 + 12345) % 2147483648
		// → GOTCHA: from the HIGH bits. This generator's low bits repeat every few draws (`state % 2` alternates), so
		//   `state % n` made the same few kinds of pair over and over and left most of the cases below untried.
		return Math.floor((state / 2147483648) * n)
	}
}

/**
 * The order "Remove duplicates" gives rows `first`.. (`remove-duplicates.ts`): the first row stays, each later one
 * goes (-1) or closes up under the rows kept, and at least one goes.
 * @param length - how many rows it covers
 */
function duplicatesRemoved(first: number, length: number, pick: (n: number) => number): number[] {
	let next = first
	const order = Array.from({ length }, (_, i) => (i > 0 && pick(2) ? -1 : next++))
	if (!order.includes(-1)) order[length - 1] = -1
	return order
}

/**
 * Rows `first` to `first + length - 1` in a random order (Fisher–Yates).
 * → GOTCHA: never `sort` with a random comparator. How often the engine calls it depends on its state (what ran
 *   before in the process), so the seeded stream drifted and the 3000 pairs changed with the tests run first.
 */
function shuffled(first: number, length: number, pick: (n: number) => number): number[] {
	const rows = Array.from({ length }, (_, i) => first + i)
	for (let i = length - 1; i > 0; i--) {
		const j = pick(i + 1)
		;[rows[i], rows[j]] = [rows[j], rows[i]]
	}
	return rows
}

/** A random structural change to the grid's sheet; a third of its sorts are "Remove duplicates" (rows that go are -1). */
function randomOp(pick: (n: number) => number): LineOp {
	const axis = pick(2) ? 'row' : 'col'
	const size = axis === 'row' ? 12 : 6
	const kind = pick(4)
	if (kind === 0) return { kind: 'lines', sheet: 's1', axis, at: pick(size + 1), count: 1 + pick(3) }
	if (kind === 1) {
		const at = pick(size - 1)
		return { kind: 'lines', sheet: 's1', axis, at, count: -(1 + pick(Math.min(3, size - at))) }
	}
	if (kind === 2) {
		const count = 1 + pick(2)
		const at = pick(size - count)
		let to = pick(size - count + 1)
		if (to === at) to = (to + 1) % (size - count + 1)
		return { kind: 'move', sheet: 's1', axis, at, count, to }
	}
	const first = pick(8)
	const length = 2 + pick(3)
	// → NOTE: without the -1 entries, `shifted` keeping a deleted row deleted (`row < 0 ? row : row + by`) was never tried.
	const order = pick(3) ? shuffled(first, length, pick) : duplicatesRemoved(first, length, pick)
	const c0 = pick(4)
	return { kind: 'rows', sheet: 's1', first, cols: [c0, c0 + pick(3)], order }
}

/**
 * Cells by address, with what they hold; a formula only as a formula. (The pairs test compares formulas exactly
 * as well, with `rangeRace` naming where they may differ; the runs test leaves that to it.)
 */
const cellsOf = (s: Spreadsheet) => Object.fromEntries(s.cells.map((c) => [c.cell, c.input?.startsWith('=') ? '=' : c.input]).sort(([a], [b]) => String(a).localeCompare(String(b))))

/** Cells by address, with exactly what they hold, formulas' text included. */
const inputsOf = (s: Spreadsheet): Record<string, string | undefined> => Object.fromEntries(s.cells.map((c) => [c.cell, c.input]))

/** `start` with `ops` done one after another. */
const done = (start: Spreadsheet, ops: readonly LineOp[]) => ops.reduce(replayOp, start)

/** The grid's own cells (each naming where it started) still somewhere in `s`. */
const kept = (s: Spreadsheet) => s.cells.flatMap((c) => (/^r\d+c\d+$/.test(c.input ?? '') ? [c.input] : [])).sort()

/**
 * What both orders must keep: every cell each change, done alone, keeps. (Both orders agreeing isn't enough: a change
 * done after the other that deletes too much does so in both orders alike.)
 */
const keptByEach = (ops: readonly LineOp[]) => {
	const each = ops.map((op) => new Set(kept(replayOp(grid(), op))))
	return kept(grid()).filter((cell) => each.every((set) => set.has(cell)))
}

/**
 * What a change does to references along its axis, in the lines both changes were made from: the places it inserts
 * lines before, and the `[from, to)` spans it deletes. A move is built from an insertion where its lines land and a
 * deletion of where they were (`moveLines`); a sort's references don't follow it at all (`reorderRows`).
 */
function insertsAndDeletes(op: LineOp): { inserts: number[]; deletes: [number, number][] } {
	if (op.kind === 'rows') return { inserts: [], deletes: [] }
	if (op.kind === 'move') return { inserts: [op.to < op.at ? op.to : op.to + op.count], deletes: [[op.at, op.at + op.count]] }
	return op.count > 0 ? { inserts: [op.at], deletes: [] } : { inserts: [], deletes: [[op.at, op.at - op.count]] }
}

/** The two ways `a` and `b`, though composing exactly, can leave a range reference reading differently (`raceOver`). */
type Race = 'insert at an edge the other moved' | 'move out the rest'

/** The range H2's sum reads once `ops` are done to the grid (null: `#REF!`). */
function sumRangeAfter(ops: readonly LineOp[]): CellRange | null {
	const input = done(grid(), ops).cells.find((c) => c.input?.startsWith('=SUM('))?.input
	const text = input?.match(/^=SUM\(([A-Z]+\d+(?::[A-Z]+\d+)?)\)$/)?.[1]
	return (text && parseRange(text)) || null
}

/**
 * The way `a` and `b` race over `range` (lines both were made from) so that its formula reads differently in the two
 * orders, or null. Both orders put every cell in the same place; only a range's text differs, by the engine's range
 * rules. (Only the loser ever works out that result, and every device then reads its text, so it never splits two
 * devices.) `aAfterB` and `bAfterA` are the pair's transforms.
 *
 * - 'insert at an edge the other moved': one inserts lines inside the range (after its first line, so it grows),
 *   and done after the other, its lines land on or past an edge of the range the other left: where a deletion
 *   closed the range up (at its edge, or in a `#REF!`), or past the end a move shrank it to. Done first, the
 *   insertion grows the range; done second, it doesn't.
 * - 'move out the rest': one moves some, not all, of the range's lines and the other deletes every line it leaves.
 *   Moved first, the range shrinks to the lines left (a move takes the lines it takes out of a range) and the
 *   deletion then leaves `#REF!`; deleted first, the range is wholly the moved lines, and follows them.
 *   `=SUM(A1:B1)`, column A deleted while column B moves after C: `#REF!` one way, `B1:B1` the other.
 * → NOTE: the range the other leaves is read from the engine (`sumRangeAfter`): the class names where the rules
 *   disagree, it doesn't re-derive them.
 */
function raceOver(a: LineOp, b: LineOp, range: CellRange, aAfterB: readonly LineOp[], bAfterA: readonly LineOp[]): Race | null {
	if (a.kind === 'rows' || b.kind === 'rows' || a.axis !== b.axis) return null
	const span = (r: CellRange): [number, number] => (a.axis === 'row' ? [r.start.row, r.end.row] : [r.start.col, r.end.col])
	const [lo, hi] = span(range)
	const inside = ([from, to]: [number, number], at: number) => from < at && at <= to
	const landsOnEdge = (ins: LineOp, after: readonly LineOp[], other: LineOp) => {
		if (!insertsAndDeletes(ins).inserts.some((at) => inside([lo, hi], at))) return false
		const left = sumRangeAfter([other])
		return !left || !after.some((op) => insertsAndDeletes(op).inserts.some((at) => inside(span(left), at)))
	}
	if (landsOnEdge(a, aAfterB, b) || landsOnEdge(b, bAfterA, a)) return 'insert at an edge the other moved'
	const deletes = (op: LineOp, line: number) => insertsAndDeletes(op).deletes.some(([d0, d1]) => d0 <= line && line < d1)
	const movesOutWhatDeletesLeaves = (mover: LineOp, deleter: LineOp) => {
		if (mover.kind !== 'move') return false
		const lines = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
		const left = lines.filter((line) => line < mover.at || line >= mover.at + mover.count)
		return left.length > 0 && left.length < lines.length && left.every((line) => deletes(deleter, line))
	}
	return movesOutWhatDeletesLeaves(a, b) || movesOutWhatDeletesLeaves(b, a) ? 'move out the rest' : null
}

/**
 * Whether `a` and `b` compose exactly (`a` winning); where they do, both orders give the same cells and keep every
 * cell each keeps alone.
 */
function composes(a: LineOp, b: LineOp): boolean {
	const pair = transformPair(a, b, true)
	if (!pair) return false
	expect(cellsOf(done(grid(), [b, ...pair[0]]))).toEqual(cellsOf(done(grid(), [a, ...pair[1]])))
	expect(kept(done(grid(), [a, ...pair[1]]))).toEqual(keptByEach([a, b]))
	return true
}

/** `composes` in both argument orders: each is its own guard in `transformPair`. */
const bothWays = (a: LineOp, b: LineOp) => [composes(a, b), composes(b, a)]

describe('two structural changes at the same moment, both done', () => {
	test('for 3000 random pairs, either order gives the same cells wherever there is an exact way (and there mostly is)', () => {
		const pick = random(4242)
		let exact = 0
		const raced: Record<Race, number> = { 'insert at an edge the other moved': 0, 'move out the rest': 0 }
		for (let i = 0; i < 3000; i++) {
			const a = randomOp(pick)
			const b = randomOp(pick)
			const pair = transformPair(a, b, i % 2 === 0)
			if (!pair) continue
			exact++
			const [aAfterB, bAfterA] = pair
			const bFirst = done(grid(), [b, ...aAfterB])
			const aFirst = done(grid(), [a, ...bAfterA])
			expect([a, b, cellsOf(bFirst)]).toEqual([a, b, cellsOf(aFirst)])
			expect([a, b, kept(aFirst)]).toEqual([a, b, keptByEach([a, b])])
			const [one, other] = [inputsOf(bFirst), inputsOf(aFirst)]
			const differ = Object.keys(one).filter((cell) => one[cell] !== other[cell])
			if (!differ.length) continue
			// Formulas reading differently: only the one holding a range (H2's `SUM`), and only in a named race over it.
			expect([a, b, differ.map((cell) => [one[cell], other[cell]].every((input) => input?.startsWith('=SUM(')))]).toEqual([a, b, differ.map(() => true)])
			const race = gridRanges.map((range) => raceOver(a, b, range, aAfterB, bAfterA)).find((found) => found !== null) ?? null
			expect([a, b, race]).not.toEqual([a, b, null])
			raced[race!]++
		}
		expect(exact).toBeGreaterThan(2000)
		// → KEY: pinned, so a race widening (or a fix narrowing one) is seen rather than absorbed.
		expect(raced).toEqual({ 'insert at an edge the other moved': 13, 'move out the rest': 3 })
	})

	test('inserted rows both at one place: the winner’s come first', () => {
		const ins = (count: number): Lines => ({ kind: 'lines', sheet: 's1', axis: 'row', at: 2, count })
		expect(transformPair(ins(1), ins(2), true)).toEqual([[ins(1)], [{ ...ins(2), at: 3 }]])
		expect(transformPair(ins(1), ins(2), false)).toEqual([[{ ...ins(1), at: 4 }], [ins(2)]])
	})

	test('rows inserted inside rows deleted at the same moment stay, and the deletion goes round them', () => {
		const ins: Lines = { kind: 'lines', sheet: 's1', axis: 'row', at: 4, count: 1 }
		const del: Lines = { kind: 'lines', sheet: 's1', axis: 'row', at: 2, count: -4 }
		expect(transformPair(ins, del, false)).toEqual([[{ ...ins, at: 2 }], [{ ...del, count: -2 }, { ...del, at: 3, count: -2 }]])
	})

	test('a sort racing a sort over the same cells has no exact way', () => {
		const sort = (order: number[]): LineOp => ({ kind: 'rows', sheet: 's1', first: 0, cols: [0, 1], order })
		expect(transformPair(sort([1, 0, 2]), sort([2, 1, 0]), true)).toBeNull()
	})

	test('"Remove duplicates" after rows inserted above it: its rows move down, and the rows it deletes stay deleted', () => {
		const ins: Lines = { kind: 'lines', sheet: 's1', axis: 'row', at: 1, count: 2 }
		const dedupe: LineOp = { kind: 'rows', sheet: 's1', first: 4, cols: [0, 2], order: [4, -1, 5, -1] }
		expect(transformPair(ins, dedupe, true)).toEqual([[ins], [{ ...dedupe, first: 6, order: [6, -1, 7, -1] }]])
		expect(bothWays(ins, dedupe)).toEqual([true, true])
	})

	test('runs of changes compose as their pairs do', () => {
		const pick = random(99)
		let checked = 0
		for (let i = 0; i < 400; i++) {
			const as = [randomOp(pick), randomOp(pick)]
			const bs = [randomOp(pick)]
			// (A run is made one change after another: the second on what the first left.)
			const runs = transformRuns(as, bs, false)
			if (!runs) continue
			checked++
			expect(cellsOf(done(grid(), [...bs, ...runs[0]]))).toEqual(cellsOf(done(grid(), [...as, ...runs[1]])))
		}
		expect(checked).toBeGreaterThan(150)
	})
})

/*
	Each place `transformPair` gives up (null, and the loser's change is undone) checked on both sides: the last case
	that still composes, and the first that doesn't, in both argument orders where each is its own guard.
*/
describe('where composing stops', () => {
	/** Rows inserted or deleted (count < 0) at `at`. */
	const rows = (at: number, count: number): Lines => ({ kind: 'lines', sheet: 's1', axis: 'row', at, count })
	/** Rows 4 and 5 moved to start at 7: it moves rows [4, 9). */
	const move: LineOp = { kind: 'move', sheet: 's1', axis: 'row', at: 4, count: 2, to: 7 }
	/** Rows [4, 8) sorted in columns A to C. */
	const sort: LineOp = { kind: 'rows', sheet: 's1', first: 4, cols: [0, 2], order: [7, 5, 4, 6] }

	test('an insertion at the first line of a move or a sort composes; one line into it doesn’t', () => {
		expect([bothWays(rows(4, 2), move), bothWays(rows(5, 2), move)]).toEqual([
			[true, true],
			[false, false]
		])
		expect([bothWays(rows(4, 2), sort), bothWays(rows(5, 2), sort)]).toEqual([
			[true, true],
			[false, false]
		])
	})

	test('an insertion just after a move’s last line composes; one at its last line doesn’t', () => {
		expect([bothWays(rows(9, 1), move), bothWays(rows(8, 1), move)]).toEqual([
			[true, true],
			[false, false]
		])
	})

	test('a deletion ending where a move or a sort starts composes; one ending a line into it doesn’t', () => {
		expect([bothWays(rows(2, -2), move), bothWays(rows(3, -2), move)]).toEqual([
			[true, true],
			[false, false]
		])
		expect([bothWays(rows(2, -2), sort), bothWays(rows(3, -2), sort)]).toEqual([
			[true, true],
			[false, false]
		])
	})

	test('a deletion starting just after a move’s last line composes; one starting at it doesn’t', () => {
		expect([bothWays(rows(9, -2), move), bothWays(rows(8, -2), move)]).toEqual([
			[true, true],
			[false, false]
		])
	})

	test('two sorts compose when their rows only meet; overlapping by one row they don’t', () => {
		const top: LineOp = { kind: 'rows', sheet: 's1', first: 0, cols: [0, 2], order: [2, 0, 1] }
		const below = (first: number): LineOp => ({ kind: 'rows', sheet: 's1', first, cols: [1, 3], order: [first, -1] })
		expect([bothWays(top, below(3)), bothWays(top, below(2))]).toEqual([
			[true, true],
			[false, false]
		])
	})

	test('two sorts over the same rows compose when their columns only meet; overlapping by one column they don’t', () => {
		const left: LineOp = { kind: 'rows', sheet: 's1', first: 0, cols: [0, 1], order: [2, 0, 1] }
		const right = (c0: number): LineOp => ({ kind: 'rows', sheet: 's1', first: 1, cols: [c0, 3], order: [3, 1, 2] })
		expect([bothWays(left, right(2)), bothWays(left, right(1))]).toEqual([
			[true, true],
			[false, false]
		])
	})

	test('a sort and a column move just outside its columns compose; one through its columns doesn’t', () => {
		/** Rows [0, 4) sorted in columns C and D. */
		const sorted: LineOp = { kind: 'rows', sheet: 's1', first: 0, cols: [2, 3], order: [3, 1, 0, 2] }
		/** One column moved from `at` to `to`. */
		const col = (at: number, to: number): LineOp => ({ kind: 'move', sheet: 's1', axis: 'col', at, count: 1, to })
		// Before the sort's columns: the move's lines end at C (columns [0, 2)), or take C in (columns [0, 3)).
		expect([bothWays(sorted, col(0, 1)), bothWays(sorted, col(0, 2))]).toEqual([
			[true, true],
			[false, false]
		])
		// After them: the move's lines start at E (columns [4, 6)), or at D (columns [3, 5)).
		expect([bothWays(sorted, col(4, 5)), bothWays(sorted, col(3, 4))]).toEqual([
			[true, true],
			[false, false]
		])
	})
})

describe('a structural change undone', () => {
	test('every cell it kept goes back where it was; one in a line it created goes nowhere', () => {
		const pick = random(7)
		for (let i = 0; i < 500; i++) {
			const op = randomOp(pick)
			const start = grid()
			const after = replayOp(start, op)
			const back = inverseOp(op)
			for (const cell of after.cells.filter((c) => /^r\d+c\d+$/.test(c.input ?? ''))) {
				expect([op, cell.input, movedAddress(after, 's1', cell.cell, back)]).toEqual([op, cell.input, start.cells.find((c) => c.input === cell.input)!.cell])
			}
			if (op.kind === 'lines' && op.count > 0) {
				const created = op.axis === 'row' ? formatCell({ row: op.at, col: 0 }) : formatCell({ row: 0, col: op.at })
				expect(movedAddress(after, 's1', created, back)).toBeNull()
			}
		}
	})
})
