import { describe, expect, test } from 'bun:test'
import { arrivedCells, withArrivedCells } from './arrived-cells'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { CellData, Spreadsheet } from './model'

/*
	What keeps undo working past another device's change: which cells it changed (`arrivedCells`), and an
	undo step with those cells brought up to date (`withArrivedCells`).
*/

/** `spreadsheet` with its cells replaced. */
const withCells = (spreadsheet: Spreadsheet, cells: CellData[]): Spreadsheet => ({ ...spreadsheet, cells })

describe('the cells another device changed (arrivedCells)', () => {
	test('changed, added and emptied cells, each with its new line (null: gone)', () => {
		const before = spreadsheetWith({ A1: '1', A2: '2', A3: '3' })
		const after = spreadsheetWith({ A1: '1', A2: 'two', A4: '4' })
		expect(arrivedCells(before, after)).toEqual(
			new Map<string, CellData | null>([
				['s1!A2', { sheet: 's1', cell: 'A2', input: 'two' }],
				['s1!A4', { sheet: 's1', cell: 'A4', input: '4' }],
				['s1!A3', null]
			])
		)
	})

	test('the same cell built in another key order, or one that says nothing, is no change', () => {
		const before = withCells(spreadsheetWith({}), [{ sheet: 's1', cell: 'A1', input: '1', style: { bold: true, italic: true } }, { sheet: 's1', cell: 'B1', input: '' }])
		const after = withCells(spreadsheetWith({}), [{ style: { italic: true, bold: true }, input: '1', cell: 'A1', sheet: 's1' }])
		expect(arrivedCells(before, after)?.size).toBe(0)
	})

	test('anything besides cells changed: null', () => {
		const before = spreadsheetWith({ A1: '1' })
		expect(arrivedCells(before, { ...before, sheets: [{ ...before.sheets[0], name: 'Renamed' }] })).toBeNull()
		expect(arrivedCells(before, { ...before, names: [{ name: 'Total', range: "'Sheet 1'!A1" }] })).toBeNull()
	})
})

describe('an undo step brought up to date (withArrivedCells)', () => {
	test("their cells replace the step's, in place; gone cells are dropped; the rest is the step's own", () => {
		const step = spreadsheetWith({ A1: 'old', A2: 'mine', A3: 'x' })
		const arrived = new Map<string, CellData | null>([
			['s1!A1', { sheet: 's1', cell: 'A1', input: 'theirs' }],
			['s1!A3', null],
			['s1!B9', { sheet: 's1', cell: 'B9', input: 'new' }]
		])
		expect(withArrivedCells(step, arrived, step).cells).toEqual([
			{ sheet: 's1', cell: 'A1', input: 'theirs' },
			{ sheet: 's1', cell: 'A2', input: 'mine' },
			{ sheet: 's1', cell: 'B9', input: 'new' }
		])
		expect(withArrivedCells(step, new Map(), step)).toBe(step)
	})

	test('cells typed elsewhere on a tab added after the step bring that tab back with them', () => {
		const step = spreadsheetWith({ A1: '1' })
		const current = spreadsheetWith({ A1: '1', 'Added!A1': 'theirs' }, ['Added'])
		const arrived = new Map<string, CellData | null>([['s2!A1', { sheet: 's2', cell: 'A1', input: 'theirs' }]])
		const back = withArrivedCells(step, arrived, current)
		expect(back.sheets.map((s) => s.name)).toEqual(['Sheet 1', 'Added'])
		expect(back.cells).toContainEqual({ sheet: 's2', cell: 'A1', input: 'theirs' })
	})
})
