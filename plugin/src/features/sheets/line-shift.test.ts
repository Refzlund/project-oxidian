import { describe, expect, test } from 'bun:test'
import { spreadsheetWith } from './engine/workbook-fixture'
import { cellShift } from './line-shift'
import type { Spreadsheet } from './model'
import { deleteLines, insertLines, moveLines } from './structure'

/** Where row `row` (column A) went from `before` to `after`, or null when lost. */
const rowOf = (before: Spreadsheet, after: Spreadsheet, row: number) => cellShift(before, after, 's1')({ row, col: 0 })?.row ?? null

/** `count` rows of column A all holding `word`, from A1. */
const sameWord = (word: string, count: number): Spreadsheet => spreadsheetWith(Object.fromEntries(Array.from({ length: count }, (_, i) => [`A${i + 1}`, word])))

describe('where cells went when another version arrived', () => {
	test('every single-row move in a 10-row list: rows not moved stay, the moved one is followed', () => {
		const before = spreadsheetWith(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `item ${i}`])))
		const wrong: string[] = []
		for (let from = 0; from < 10; from++) {
			for (let to = 0; to < 10; to++) {
				if (to === from) continue
				const after = moveLines(before, 's1', 'row', from, 1, to)
				for (let row = 0; row < 10; row++) {
					const now = rowOf(before, after, row)
					const holds = now === null ? null : after.cells.find((cell) => cell.cell === `A${now + 1}`)?.input
					if (holds !== `item ${row}`) wrong.push(`${from}→${to}: row ${row} to ${now} (${holds})`)
				}
			}
		}
		expect(wrong).toEqual([])
	})

	test('rows alike in content: an insertion still moves the rows below it, and not those above', () => {
		const before = sameWord('x', 10)
		const after = insertLines(before, 's1', 'row', 5, 2)
		expect([rowOf(before, after, 3), rowOf(before, after, 7)]).toEqual([3, 9])
	})

	test('a row deleted is not read as a column moving, though a column now looks like its neighbour did', () => {
		// (After the deletion column B holds x and z, as column C did before: as many columns line up moved as not.)
		const before = spreadsheetWith({ B1: 'x', B2: 'y', B3: 'z', C1: 'x', C3: 'z' })
		const moved = cellShift(before, deleteLines(before, 's1', 'row', 1, 1), 's1')
		expect(moved({ row: 2, col: 2 })).toEqual({ row: 1, col: 2 })
	})

	test('a column inserted moves no row; the same values in other columns are another record', () => {
		const before = spreadsheetWith({ A1: 'x', B1: 'y', A2: 'y', B2: 'x', A3: 'z' })
		const inserted = insertLines(before, 's1', 'col', 0, 1)
		expect(cellShift(before, inserted, 's1')({ row: 1, col: 1 })).toEqual({ row: 1, col: 2 })
		// (Rows 1 and 2 hold x and y each, in swapped columns: swapping them is followed, not read as nothing.)
		const swapped = moveLines(before, 's1', 'row', 1, 1, 0)
		expect([rowOf(before, swapped, 0), rowOf(before, swapped, 1)]).toEqual([1, 0])
	})

	test('a column and a row inserted in one arrival: the cell follows both', () => {
		const before = spreadsheetWith(Object.fromEntries(['a', 'b', 'c', 'd', 'e'].flatMap((name, i) => [[`A${i + 1}`, name], [`B${i + 1}`, String(i)]])))
		const after = insertLines(insertLines(before, 's1', 'col', 0, 1), 's1', 'row', 1, 1)
		expect(cellShift(before, after, 's1')({ row: 3, col: 1 })).toEqual({ row: 4, col: 2 })
	})

	test("a row whose place another record took, with no telling where it went, is lost", () => {
		const before = spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c', A4: 'd', A5: 'e', A6: 'f' })
		// (Everything from row 2 on rewritten, and one of the new rows happens to hold what row 3 held.)
		const after = spreadsheetWith({ A1: 'a', A2: 'p', A3: 'q', A4: 'r', A5: 'c', A6: 's' })
		expect([rowOf(before, after, 0), rowOf(before, after, 2), rowOf(before, after, 4)]).toEqual([0, 4, null])
	})

	test('a row changed where it stood, between rows that moved nowhere, stays', () => {
		const before = spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c' })
		const after = spreadsheetWith({ A1: 'a', A2: 'B', A3: 'c' })
		expect(rowOf(before, after, 1)).toBe(1)
	})
})
