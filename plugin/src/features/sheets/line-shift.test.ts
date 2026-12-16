import { describe, expect, test } from 'bun:test'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellShift, lineShift } from './line-shift'
import type { Spreadsheet } from './model'
import { deleteLines, insertLines } from './structure'

/** `count` rows of column A all holding `word`, from A1. */
const sameWord = (word: string, count: number): Spreadsheet => spreadsheetWith(Object.fromEntries(Array.from({ length: count }, (_, i) => [`A${i + 1}`, word])))

describe('where lines went when another version arrived', () => {
	test('rows alike in content: an insertion still moves the rows below it, and not those above', () => {
		const before = sameWord('x', 10)
		const moved = lineShift(before, insertLines(before, 's1', 'row', 5, 2), 's1', 'row')
		expect([moved(3), moved(7)]).toEqual([3, 9])
	})

	test('rows alike in content, one changed: no offset beats none, so nothing moves', () => {
		const before = sameWord('x', 10)
		const after = { ...before, cells: before.cells.map((cell) => (cell.cell === 'A3' ? { ...cell, input: 'y' } : cell)) }
		expect(lineShift(before, after, 's1', 'row')(6)).toBe(6)
	})

	test('a row deleted is not read as a column moving, though a column now looks like its neighbour did', () => {
		// (After the deletion column B holds x and z, as column C did before: as many columns line up moved as not.)
		const before = spreadsheetWith({ B1: 'x', B2: 'y', B3: 'z', C1: 'x', C3: 'z' })
		const moved = cellShift(before, deleteLines(before, 's1', 'row', 1, 1), 's1')
		expect(moved({ row: 2, col: 2 })).toEqual({ row: 1, col: 2 })
	})

	test('one line lining up by chance, among many that do not, is no shift', () => {
		const before = spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c', A4: 'd', A5: 'e', A6: 'f' })
		// (Everything from row 2 on rewritten, and one of the new rows happens to hold what row 3 held.)
		const after = spreadsheetWith({ A1: 'a', A2: 'p', A3: 'q', A4: 'r', A5: 'c', A6: 's' })
		expect(lineShift(before, after, 's1', 'row')(4)).toBe(4)
	})
})
