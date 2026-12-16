import { describe, expect, test } from 'bun:test'
import type { CellPosition } from './address'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellShift, followedSelection } from './line-shift'
import type { Spreadsheet } from './model'
import { deleteLines, insertLines, moveLines } from './structure'

/** Rows of cells from A1 as a spreadsheet. */
const table = (rows: readonly (readonly string[])[]) => spreadsheetWith(Object.fromEntries(rows.flatMap((cells, r) => cells.map((input, c) => [`${String.fromCharCode(65 + c)}${r + 1}`, input]))))
/** Rule v5 for one cell: where it is now, or 'ended'. */
const judged = (before: Spreadsheet, after: Spreadsheet, at: CellPosition) => {
	const followed = cellShift(before, after, 's1').cell(at)
	return 'at' in followed ? followed.at : 'ended'
}
const withCell = (spreadsheet: Spreadsheet, cell: string, change: Record<string, unknown>) => ({ ...spreadsheet, cells: spreadsheet.cells.map((c) => (c.cell === cell ? { ...c, ...change } : c)) })

describe('rule v5: stay, follow or end, by position', () => {
	const people = table([['ann', '30', 'oslo'], ['bob', '40', 'rome'], ['cat', '50', 'nice']])

	test('STAY (2): its own row edited, neighbours unchanged; not when a neighbour changed too', () => {
		expect(judged(people, withCell(people, 'A2', { input: 'robert' }), { row: 1, col: 1 })).toEqual({ row: 1, col: 1 })
		const both = withCell(withCell(people, 'A2', { input: 'robert' }), 'A1', { input: 'anna' })
		expect(judged(people, both, { row: 1, col: 1 })).toBe('ended')
	})

	test('STAY (3): its own column edited elsewhere, neighbouring columns unchanged', () => {
		expect(judged(people, withCell(people, 'B3', { input: '55' }), { row: 1, col: 1 })).toEqual({ row: 1, col: 1 })
	})

	test('formatting decides nothing', () => {
		expect(judged(people, withCell(people, 'A2', { style: { bold: true } }), { row: 1, col: 1 })).toEqual({ row: 1, col: 1 })
	})

	test('FOLLOW: rows, by a unique row; columns, by a unique column; a remote edit of its own cell doesn\'t matter', () => {
		expect(judged(people, withCell(insertLines(people, 's1', 'row', 0, 1), 'B3', { input: '41' }), { row: 1, col: 1 })).toEqual({ row: 2, col: 1 })
		expect(judged(people, deleteLines(people, 's1', 'col', 0, 1), { row: 1, col: 1 })).toEqual({ row: 1, col: 0 })
	})

	test('END: a row not unique, or a row and a column moving at once', () => {
		const twins = table([['x', '1'], ['x', '1'], ['y', '2']])
		expect(judged(twins, insertLines(twins, 's1', 'row', 0, 1), { row: 1, col: 1 })).toBe('ended')
		expect(judged(people, insertLines(insertLines(people, 's1', 'row', 0, 1), 's1', 'col', 0, 1), { row: 1, col: 1 })).toBe('ended')
	})

	test('a range stays only when all its rows and columns stay; else the selection collapses to its active cell', () => {
		const list = table(Array.from({ length: 10 }, (_, i) => [`p${i + 1}`]))
		const selection = { ranges: [{ start: { row: 1, col: 1 }, end: { row: 2, col: 1 } }], active: { row: 1, col: 1 }, focus: { row: 2, col: 1 } }
		expect(followedSelection(selection, cellShift(list, withCell(list, 'A9', { input: 'x' }), 's1'), true)).toEqual({ selection, collapsed: false })
		const dragged = followedSelection(selection, cellShift(list, moveLines(list, 's1', 'row', 2, 1, 9), 's1'), true)
		expect(dragged).toEqual({ selection: { ranges: [{ start: { row: 1, col: 1 }, end: { row: 1, col: 1 } }], active: { row: 1, col: 1 }, focus: { row: 1, col: 1 } }, collapsed: true })
	})

	test('a cell far down costs nothing for the empty rows above it', () => {
		const before = spreadsheetWith({ A1: 'x', B2: 'y', A1048576: 'far' })
		const after = withCell(before, 'B2', { input: 'z' })
		const started = performance.now()
		for (let i = 0; i < 20; i++) cellShift(before, after, 's1').cell({ row: 1048575, col: 0 })
		expect((performance.now() - started) / 20).toBeLessThan(5)
	})
})
