import { describe, expect, test } from 'bun:test'
import { formatCell } from './address'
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

/** A random structural change to the grid's sheet. */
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
	const order = Array.from({ length }, (_, i) => first + i).sort(() => pick(3) - 1)
	const c0 = pick(4)
	return { kind: 'rows', sheet: 's1', first, cols: [c0, c0 + pick(3)], order }
}

/**
 * Cells by address, with what they hold; a formula only as a formula. (A range reference whose lines one change
 * deletes while the other inserts inside them reads differently in the two orders, by the engine's range rules:
 * `=SUM(A4:B6)` becomes `#REF!` or the inserted column alone. Only the loser ever works out the result, and
 * every device then reads its text, so that never splits two devices.)
 */
const cellsOf = (s: Spreadsheet) => Object.fromEntries(s.cells.map((c) => [c.cell, c.input?.startsWith('=') ? '=' : c.input]).sort(([a], [b]) => String(a).localeCompare(String(b))))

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

describe('two structural changes at the same moment, both done', () => {
	test('for 3000 random pairs, either order gives the same cells wherever there is an exact way (and there mostly is)', () => {
		const pick = random(4242)
		let exact = 0
		for (let i = 0; i < 3000; i++) {
			const a = randomOp(pick)
			const b = randomOp(pick)
			const pair = transformPair(a, b, i % 2 === 0)
			if (!pair) continue
			exact++
			const [aAfterB, bAfterA] = pair
			expect([a, b, cellsOf(done(grid(), [b, ...aAfterB]))]).toEqual([a, b, cellsOf(done(grid(), [a, ...bAfterA]))])
			expect([a, b, kept(done(grid(), [a, ...bAfterA]))]).toEqual([a, b, keptByEach([a, b])])
		}
		expect(exact).toBeGreaterThan(2000)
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
