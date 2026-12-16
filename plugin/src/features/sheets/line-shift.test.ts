import { describe, expect, test } from 'bun:test'
import type { CellPosition } from './address'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellShift, followedSelection, rangeShift } from './line-shift'
import type { Spreadsheet } from './model'
import { deleteLines, insertLines, moveLines } from './structure'

/** Rows of cells from A1 as a spreadsheet. */
const table = (rows: readonly (readonly string[])[]) => spreadsheetWith(Object.fromEntries(rows.flatMap((cells, r) => cells.map((input, c) => [`${String.fromCharCode(65 + c)}${r + 1}`, input]))))
/** Where a cell went, as a position, or the axis that lost it. */
const shifted = (before: Spreadsheet, after: Spreadsheet, at: CellPosition) => {
	const followed = cellShift(before, after, 's1').cell(at)
	return 'at' in followed ? followed.at : followed.lost
}
const withCell = (spreadsheet: Spreadsheet, cell: string, change: Record<string, unknown>) => ({ ...spreadsheet, cells: spreadsheet.cells.map((c) => (c.cell === cell ? { ...c, ...change } : c)) })

describe('where a cell went, for certain, when another version arrived', () => {
	const people = table([['ann', '30'], ['bob', '40'], ['cat', '50']])

	test('(a) nothing moved: formatting and edits, even of its own row, leave it where it is', () => {
		const styled = withCell(withCell(people, 'A2', { style: { bold: true } }), 'B1', { format: { kind: 'number', decimals: 2 } })
		expect(shifted(people, styled, { row: 1, col: 1 })).toEqual({ row: 1, col: 1 })
		expect(shifted(people, withCell(people, 'A2', { input: 'robert' }), { row: 1, col: 1 })).toEqual({ row: 1, col: 1 })
	})

	test('(b) rows inserted, deleted or moved: a row found once before and once after is followed', () => {
		expect(shifted(people, insertLines(people, 's1', 'row', 0, 1), { row: 1, col: 1 })).toEqual({ row: 2, col: 1 })
		expect(shifted(people, deleteLines(people, 's1', 'row', 0, 1), { row: 2, col: 1 })).toEqual({ row: 1, col: 1 })
		expect(shifted(people, moveLines(people, 's1', 'row', 0, 1, 2), { row: 0, col: 1 })).toEqual({ row: 2, col: 1 })
	})

	test('(b) a column inserted: the column is followed, and no row moves', () => {
		expect(shifted(people, insertLines(people, 's1', 'col', 0, 1), { row: 1, col: 1 })).toEqual({ row: 1, col: 2 })
	})

	test('(c) its own row deleted, changed while rows moved, or not unique: lost', () => {
		expect(shifted(people, deleteLines(people, 's1', 'row', 1, 1), { row: 1, col: 1 })).toBe('rows')
		expect(shifted(people, withCell(insertLines(people, 's1', 'row', 0, 1), 'A3', { input: 'robert' }), { row: 1, col: 1 })).toBe('rows')
		const twins = table([['x', '1'], ['x', '1'], ['y', '2']])
		expect(shifted(twins, insertLines(twins, 's1', 'row', 0, 1), { row: 1, col: 1 })).toBe('rows')
	})

	test('of two rows alike, one deleted: no telling which, so neither follows', () => {
		const twins = table([['x', '1'], ['x', '1'], ['y', '2']])
		expect(shifted(twins, deleteLines(twins, 's1', 'row', 0, 1), { row: 1, col: 1 })).toBe('rows')
	})

	test('rows alike, one inserted above and the last edited: the insertion pushed a line into an empty row, so no "nothing moved"', () => {
		const rows = table([['open', 'ann', '2'], ['done', 'bob', '3'], ['done', 'bob', '2'], ['done', 'bob', '2']])
		const after = table([['open', 'ann', '2'], ['done', 'bob', '3'], ['done', 'bob', '3'], ['done', 'bob', '2'], ['done', 'v1', '2']])
		expect(shifted(rows, after, { row: 2, col: 2 })).toBe('rows')
	})

	test('a row moved into an empty row and edited there: its old row emptied is no edit in place', () => {
		const before = table([['a', '1'], ['b', '2'], ['c', '3']])
		const after = { ...before, cells: [...before.cells.filter((cell) => !cell.cell.endsWith('2')), { sheet: 's1', cell: 'A5', input: 'b' }, { sheet: 's1', cell: 'B5', input: '20' }] }
		expect(shifted(before, after, { row: 1, col: 1 })).toBe('rows')
	})

	test('an empty row its neighbours moved past, now filled by someone else: lost, not written over', () => {
		const gappy = { ...table([['a'], ['b'], ['c']]), cells: table([['a'], ['b'], ['c']]).cells.map((cell) => (cell.cell === 'A2' ? { ...cell, cell: 'A4' } : cell)) }
		// (a, an empty row, c, b; then a row inserted on top and the empty row typed in.)
		const after = { ...insertLines(gappy, 's1', 'row', 0, 1), cells: [...insertLines(gappy, 's1', 'row', 0, 1).cells, { sheet: 's1', cell: 'A3', input: 'theirs' }] }
		expect(shifted(gappy, after, { row: 1, col: 0 })).toBe('rows')
	})

	test('rows holding the same values in swapped columns are different rows: swapping them is no "nothing moved"', () => {
		const crossed = table([['x', 'y'], ['y', 'x'], ['z', 'w']])
		const swapped = moveLines(crossed, 's1', 'row', 0, 1, 1)
		expect(typeof shifted(crossed, swapped, { row: 0, col: 0 })).toBe('string')
	})

	test('rows swapping values between columns, beside a column alike in every row: no "nothing moved"', () => {
		const ledger = table([['x', 'y', 'Food'], ['y', 'x', 'Food'], ['z', 'w', 'Food']])
		expect(typeof shifted(ledger, moveLines(ledger, 's1', 'row', 0, 1, 1), { row: 0, col: 0 })).toBe('string')
	})

	test('rows sorted and a filled column deleted in one arrival (every row changed): no telling, lost', () => {
		const rows = table([['c', '3', 'x'], ['a', '1', 'y'], ['b', '2', 'z']])
		const sorted = table([['a', '1'], ['b', '2'], ['c', '3']])
		expect(shifted(rows, sorted, { row: 0, col: 1 })).toBe('rows')
	})

	test('an empty row under a list follows the list by the offset its neighbours moved; between unequal ones, lost', () => {
		const list = table([['Name'], ['ann'], ['bob']])
		expect(shifted(list, insertLines(list, 's1', 'row', 1, 1), { row: 3, col: 0 })).toEqual({ row: 4, col: 0 })
		const gap = table([['a'], ['b'], [''], ['c']].map((row) => row.filter(Boolean)))
		const withGap = { ...gap, cells: gap.cells.filter((cell) => cell.input) }
		expect(shifted(withGap, moveLines(withGap, 's1', 'row', 3, 1, 0), { row: 2, col: 0 })).toBe('rows')
	})

	test('every single-row move in a 10-row list: each row follows to its own record or is lost, never elsewhere', () => {
		const before = table(Array.from({ length: 10 }, (_, i) => [`item ${i}`]))
		const wrong: string[] = []
		let followed = 0
		for (let from = 0; from < 10; from++) {
			for (let to = 0; to < 10; to++) {
				if (to === from) continue
				const after = moveLines(before, 's1', 'row', from, 1, to)
				for (let row = 0; row < 10; row++) {
					const at = shifted(before, after, { row, col: 0 })
					if (typeof at === 'string') continue
					followed++
					const holds = after.cells.find((cell) => cell.cell === `A${at.row + 1}`)?.input
					if (holds !== `item ${row}`) wrong.push(`${from}→${to}: row ${row} to ${at.row}`)
				}
			}
		}
		// (Unique rows: every one is followed.)
		expect([wrong, followed]).toEqual([[], 900])
	})

	test('a range follows only as a whole', () => {
		const list = table(Array.from({ length: 10 }, (_, i) => [`p${i + 1}`]))
		const shift = cellShift(list, insertLines(list, 's1', 'row', 0, 1), 's1')
		expect(rangeShift({ start: { row: 1, col: 1 }, end: { row: 2, col: 1 } }, shift)).toEqual({ range: { start: { row: 2, col: 1 }, end: { row: 3, col: 1 } } })
		const dragged = cellShift(list, moveLines(list, 's1', 'row', 2, 1, 9), 's1')
		expect(rangeShift({ start: { row: 1, col: 1 }, end: { row: 2, col: 1 } }, dragged)).toEqual({ lost: 'rows' })
	})

	test('a selection that can\'t follow as a whole collapses to its active cell, followed', () => {
		const list = table(Array.from({ length: 10 }, (_, i) => [`p${i + 1}`]))
		const selection = { ranges: [{ start: { row: 1, col: 1 }, end: { row: 2, col: 1 } }], active: { row: 1, col: 1 }, focus: { row: 2, col: 1 } }
		const dragged = followedSelection(selection, cellShift(list, moveLines(list, 's1', 'row', 2, 1, 9), 's1'))
		expect(dragged).toEqual({ selection: { ranges: [{ start: { row: 1, col: 1 }, end: { row: 1, col: 1 } }], active: { row: 1, col: 1 }, focus: { row: 1, col: 1 } }, lost: 'rows' })
	})

	test('a cell far down costs nothing for the empty rows above it', () => {
		const before = spreadsheetWith({ A1: 'x', B2: 'y', A1048576: 'far' })
		const after = withCell(before, 'B2', { input: 'z' })
		const started = performance.now()
		for (let i = 0; i < 20; i++) cellShift(before, after, 's1').cell({ row: 1048575, col: 0 })
		expect((performance.now() - started) / 20).toBeLessThan(5)
	})
})
