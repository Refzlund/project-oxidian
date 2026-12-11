/*
	Recalculation must stay quick on big sheets: a change only touches what depends on it.
	The bounds are generous (several times what a laptop needs) so the test doesn't flake on a
	busy machine; a regression to whole-sheet recalculation still fails it by an order of magnitude.
*/

import { expect, test } from 'bun:test'
import { Workbook } from './workbook'
import { spreadsheetWith } from './workbook-fixture'

test('10,000 formula cells load, and one input that 1,000 of them read recalculates in well under 100 ms', () => {
	const cells: Record<string, string> = { A1: '1', F1: '=SUM(B:B)' }
	for (let row = 1; row <= 1_000; row++) cells[`B${row}`] = `=$A$1*ROW()`
	for (let row = 1; row <= 9_000; row++) {
		cells[`C${row}`] = `=D${row}*2+$A$2`
		cells[`D${row}`] = String(row)
	}
	const spreadsheet = spreadsheetWith(cells)

	const loadStart = performance.now()
	const book = new Workbook(spreadsheet)
	const loadMs = performance.now() - loadStart
	expect(book.value('s1', 999, 1)).toBe(1_000)
	expect(book.value('s1', 8_999, 2)).toBe(18_000)

	const changeStart = performance.now()
	const changed = book.setInput('s1', 'A1', '2')
	const changeMs = performance.now() - changeStart

	expect(book.value('s1', 999, 1)).toBe(2_000)
	expect(book.value('s1', 0, 5)).toBe(1_001_000)
	// A1, the 1,000 cells of column B, and F1: nothing in C or D is recalculated or reported.
	expect(changed.size).toBe(1_002)
	expect(changeMs).toBeLessThan(100)
	expect(loadMs).toBeLessThan(3_000)
})
