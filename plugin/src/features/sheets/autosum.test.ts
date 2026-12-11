import { describe, expect, test } from 'bun:test'
import { formatRange, parseCell } from './address'
import { autoSumText, columnFormulas, sumRangeGuess, type ValueReader } from './autosum'
import type { CellValue } from './model'

/** A sheet's values by A1 address. */
function sheet(values: Record<string, CellValue>): ValueReader {
	const byKey = new Map(Object.entries(values).map(([address, value]) => {
		const at = parseCell(address)!
		return [`${at.row},${at.col}`, value]
	}))
	return (row, col) => byKey.get(`${row},${col}`) ?? null
}

/** AutoSum's guess at an address, written A1 (or null). */
function guess(values: Record<string, CellValue>, at: string): string | null {
	const range = sumRangeGuess(sheet(values), parseCell(at)!)
	return range && formatRange(range)
}

describe('AutoSum guesses (mutant: the left side tried first, or a text not ending the run)', () => {
	test('the numbers right above, up to a header text or a blank', () => {
		expect(guess({ B1: 'Amount', B2: 1, B3: 2, B4: 3 }, 'B5')).toBe('B2:B4')
		expect(guess({ B1: 5, B3: 2, B4: 3 }, 'B5')).toBe('B3:B4')
	})

	test('above wins over the left; with nothing above, the numbers to the left', () => {
		expect(guess({ A3: 7, B1: 1, B2: 2 }, 'B3')).toBe('B1:B2')
		expect(guess({ A3: 7, B2: 'x', C1: 9 }, 'C3')).toBeNull()
		expect(guess({ A3: 1, B3: 2, C1: 'Total' }, 'C3')).toBe('A3:B3')
	})

	test('nothing to guess: `=SUM()` with the caret inside', () => {
		expect(guess({ B1: 'text' }, 'B2')).toBeNull()
		expect(autoSumText(null)).toEqual({ text: '=SUM()', caret: 5, picked: null })
	})

	test('the text picks the range, so the next click replaces it', () => {
		expect(autoSumText({ start: { row: 1, col: 1 }, end: { row: 3, col: 1 } })).toEqual({ text: '=SUM(B2:B4)', caret: 10, picked: { start: 5, end: 10 } })
	})
})

describe('formulas offered under `=` (mutant: offered under a single number, or the wrong results)', () => {
	test('SUM, AVERAGE and COUNT of the column of numbers above, with their results', () => {
		expect(columnFormulas(sheet({ C1: 'Price', C2: 2, C3: 4, C4: 9 }), parseCell('C5')!)).toEqual([
			{ name: 'SUM', text: '=SUM(C2:C4)', value: 15 },
			{ name: 'AVERAGE', text: '=AVERAGE(C2:C4)', value: 5 },
			{ name: 'COUNT', text: '=COUNT(C2:C4)', value: 3 }
		])
	})

	test('none under one number, text, or a blank', () => {
		expect(columnFormulas(sheet({ C1: 'Price', C2: 2 }), parseCell('C3')!)).toEqual([])
		expect(columnFormulas(sheet({ C1: 'a', C2: 'b' }), parseCell('C3')!)).toEqual([])
		expect(columnFormulas(sheet({ C1: 1, C2: 2 }), parseCell('C4')!)).toEqual([])
	})
})
