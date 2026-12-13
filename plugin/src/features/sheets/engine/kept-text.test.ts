import { describe, expect, test } from 'bun:test'
import { sheetValuesSection } from '../note-values'
import { spreadsheetWith } from './workbook-fixture'
import { Workbook } from './workbook'

/*
	Which cells carry a PDF's words (`Workbook.readsPlainText`), on sheets as long as real ones get:
	worked out once per calculation, without recursion, so a long chain neither overflows the stack (which made
	every save of such a sheet throw) nor takes time growing with its square.
*/

/** A chain of `rows` cells in column A, each reading the one below (`up`) or above, from `first` at its far end. */
function chain(rows: number, direction: 'down' | 'up', first: string): Record<string, string> {
	const cells: Record<string, string> = {}
	for (let row = 1; row <= rows; row++) {
		const start = direction === 'down' ? row === 1 : row === rows
		cells[`A${row}`] = start ? first : `=A${direction === 'down' ? row - 1 : row + 1}`
	}
	return cells
}

describe('a long chain of formulas', () => {
	for (const direction of ['down', 'up'] as const) {
		test(`50,000 rows reading ${direction}: no overflow, and the answer is right at either end`, () => {
			const end = direction === 'down' ? 49_999 : 0
			const start = direction === 'down' ? 0 : 49_999
			// (The far end holds a PDF's words: a quote cell, marked `plain`.)
			const quoted = spreadsheetWith(chain(50_000, direction, "'words"))
			quoted.cells.find((cell) => cell.cell === `A${start + 1}`)!.plain = true
			const words = new Workbook(quoted)
			expect([words.readsPlainText('s1', end, 0), words.readsPlainText('s1', start, 0)]).toEqual([true, true])
			const numbers = new Workbook(spreadsheetWith(chain(50_000, direction, '1')))
			expect(numbers.readsPlainText('s1', end, 0)).toBe(false)
		}, 60_000)
	}

	test('a ledger’s values section (a 5,000-row running balance read by a text cell) is quick', () => {
		const cells: Record<string, string> = { C1: '="Balance "&B5000', A1: '1', B1: '=A1' }
		for (let row = 2; row <= 5000; row++) {
			cells[`A${row}`] = String(row)
			cells[`B${row}`] = `=B${row - 1}+A${row}`
		}
		const sheet = spreadsheetWith(cells)
		const workbook = new Workbook(sheet)
		const started = performance.now()
		const section = sheetValuesSection(sheet, workbook)
		const took = performance.now() - started
		expect(section).toContain('Balance 12502500')
		// (Walked again from every cell, it took seconds: 7.8 s for 5,000 rows.)
		expect(took).toBeLessThan(1500)
	}, 60_000)

	test('an upward chain of 5,000 rows, every cell listed: its values section is quick too', () => {
		const sheet = spreadsheetWith(chain(5000, 'up', '1'))
		const workbook = new Workbook(sheet)
		const started = performance.now()
		sheetValuesSection(sheet, workbook)
		expect(performance.now() - started).toBeLessThan(1500)
	}, 60_000)
})
