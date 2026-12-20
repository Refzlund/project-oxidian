import { describe, expect, test } from 'bun:test'
import { parseRange } from './address'
import { arrivedCells, typedCells, typedChanged, withArrivedCells } from './arrived-cells'
import { setEmphasis } from './emphasis'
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

describe('what was typed in a cell that arrived (typedChanged, typedCells)', () => {
	test('emphasis written into the input is a look, never typing: bold, italic, strikethrough, highlight, on or off, in any form', () => {
		for (const [before, after] of [
			['=B2*10', '**=B2*10**'],
			['**=B2*10**', '=B2*10'],
			['=B2*10', '*=B2*10*'],
			['=B2*10', '_=B2*10_'],
			['=B2*10', '~~**=B2*10**~~'],
			['7', '==7=='],
			['**7**', '__7__'],
			[undefined, ''],
			['', undefined]
		] as const)
			expect([before, after, typedChanged(before, after)]).toEqual([before, after, false])
	})

	test('a formula or value changed inside its emphasis, or put in or taken out, was typed', () => {
		for (const [before, after] of [
			['=B2*10', '=B3*10'],
			['**=B2*10**', '**=B3*10**'],
			['**=B2*10**', '*=B3*10*'],
			[undefined, '**d**'],
			['**d**', undefined],
			['*', '**']
		] as const)
			expect([before, after, typedChanged(before, after)]).toEqual([before, after, true])
	})

	test('the cells whose input arrived typed: Ctrl+B on a formula (setEmphasis) and a style alone are not', () => {
		const before = spreadsheetWith({ A1: '=B1*10', A2: '=B2*10', A3: 'c', A4: '=B4' })
		const bolded = setEmphasis(before, 's1', [parseRange('A1')!], 'bold', true)
		expect(bolded.cells.find((cell) => cell.cell === 'A1')?.input).toBe('**=B1*10**')
		const styled = withCells(bolded, bolded.cells.map((cell) => (cell.cell === 'A3' ? { ...cell, style: { italic: true } } : cell)))
		const after = withCells(styled, styled.cells.map((cell) => (cell.cell === 'A2' ? { ...cell, input: '=B3*10' } : cell)).filter((cell) => cell.cell !== 'A4'))
		expect([...typedCells(before, arrivedCells(before, after)!)]).toEqual(['s1!A2', 's1!A4'])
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
