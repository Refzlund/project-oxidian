import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { spreadsheetWith } from './engine/workbook-fixture'
import { opShift } from './op-replay'
import type { LineOp } from './sheet-ops'

/*
	`opShift`: what a change of rows or columns made here does to a sheet's cells, known exactly. A cell goes where the
	change takes it, or ends where it deleted it; a range stays only when the change moves or deletes none of its cells.
	The session follows its edit and its selection through it alike, so the two never part ways (0.6.1 review, 🔴1).
*/

const sheets = spreadsheetWith({ A1: 'x' }, ['Data'])
/** Where `op` takes the cell at `address` on Sheet 1, as an address, or 'ended'. */
const cellThrough = (op: LineOp, address: string) => {
	const followed = opShift(sheets, op, 's1').cell(parseRange(address)!.start)
	return 'at' in followed ? `${String.fromCharCode(65 + followed.at.col)}${followed.at.row + 1}` : 'ended'
}
/** Whether `op` leaves the Sheet 1 range `address` (A1 notation) where it is, whole. */
const stays = (op: LineOp, address: string) => opShift(sheets, op, 's1').rangeStays(parseRange(address)!)

describe('a change of rows or columns made here, cell by cell and range by range', () => {
	test('rows inserted before row 3: cells from row 3 on go down, ranges above it stay', () => {
		const op: LineOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 2, count: 1 }
		expect([cellThrough(op, 'B2'), cellThrough(op, 'B3'), stays(op, 'A1:B2'), stays(op, 'A2:B3')]).toEqual(['B2', 'B4', true, false])
	})

	test('row 3 deleted: its cells end, the ones below go up, ranges above it stay', () => {
		const op: LineOp = { kind: 'lines', sheet: 's1', axis: 'row', at: 2, count: -1 }
		expect([cellThrough(op, 'B3'), cellThrough(op, 'B4'), stays(op, 'A1:B2'), stays(op, 'B3:B3')]).toEqual(['ended', 'B3', true, false])
	})

	test('a column inserted before B: cells from B on go right, column A stays', () => {
		const op: LineOp = { kind: 'lines', sheet: 's1', axis: 'col', at: 1, count: 1 }
		expect([cellThrough(op, 'B2'), stays(op, 'A1:A9'), stays(op, 'B1:B2')]).toEqual(['C2', true, false])
	})

	test('row 2 moved down to row 4: the rows it passed move too, from the one it left to the one it reached', () => {
		const op: LineOp = { kind: 'move', sheet: 's1', axis: 'row', at: 1, count: 1, to: 3 }
		expect([cellThrough(op, 'B2'), cellThrough(op, 'B4'), stays(op, 'B1:B1'), stays(op, 'B3:B4'), stays(op, 'B5:B6')]).toEqual(['B4', 'B3', true, false, true])
	})

	test('rows 2 and 3 swapped within A:B (a sort): those cells move, column C and row 4 stay', () => {
		const op: LineOp = { kind: 'rows', sheet: 's1', first: 1, cols: [0, 1], order: [2, 1] }
		expect([cellThrough(op, 'A2'), cellThrough(op, 'C2'), stays(op, 'C1:C3'), stays(op, 'A4:B4'), stays(op, 'B2:B2')]).toEqual(['A3', 'C2', true, true, false])
	})

	test('a change on another sheet: every cell and range of this one stays', () => {
		const op: LineOp = { kind: 'lines', sheet: 's2', axis: 'row', at: 0, count: 3 }
		expect([cellThrough(op, 'B2'), stays(op, 'A1:Z99')]).toEqual(['B2', true])
	})
})
