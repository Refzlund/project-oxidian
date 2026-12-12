import { describe, expect, test } from 'bun:test'
import { evaluateFormula } from '../../../variables/spreadsheet-functions'
import { interval, solutions } from '../../../math/value'
import { busyError, busyIn, type CellValue } from '../../model'
import { valueOf, workbookWith } from '../workbook-fixture'

/*
	An answer still being worked out (`#BUSY!`, `math/jobs.ts`) passes through the functions that look
	at errors: caught, it would show the fallback until the answer arrived, then flip to the answer.
	`$slow` stands for such an answer, read from outside the sheet.
*/

const job = { key: 'mathjs.evaluate["slow"]', state: 'working' as const }
const slow = busyError(job, 'Working on the answer…')

/** A formula's value in a cell, with `$slow` pending and `$fast` 5. */
function cell(formula: string): CellValue {
	const book = workbookWith({ A1: formula }, { external: { variable: (name) => (name === 'slow' ? slow : name === 'fast' ? 5 : undefined), reference: () => null } })
	return valueOf(book, 'A1')
}

describe('a pending answer is not caught', () => {
	test.each(['=IFERROR($slow, 0)', '=IFNA($slow, 0)', '=ERROR.TYPE($slow)', '=ISERROR($slow)', '=ISERR($slow)', '=ISNA($slow)', '=ISNUMBER($slow)', '=TYPE($slow)'])(
		'%s stays pending, with its job',
		(formula) => {
			expect(cell(formula)).toEqual(slow)
		}
	)

	test('an array with a pending element keeps it pending, per element: the others are answered meanwhile', () => {
		const external = { external: { variable: () => slow, reference: () => null } }
		const row = (formula: string) => {
			const book = workbookWith({ A1: formula }, external)
			return [valueOf(book, 'A1'), valueOf(book, 'B1'), valueOf(book, 'C1')]
		}
		expect(row('=IFERROR({1, 1/0, $slow}, "x")')).toEqual([1, 'x', slow])
		expect(row('=ISERROR({1, 1/0, $slow})')).toEqual([false, true, slow])
		expect(row('=ERROR.TYPE({1/0, NA(), $slow})')).toEqual([2, 7, slow])
	})

	test('real errors are still caught, as in Sheets', () => {
		expect(cell('=IFERROR(1/0, 0)')).toBe(0)
		expect(cell('=IFNA(NA(), 0)')).toBe(0)
		expect(cell('=ERROR.TYPE(1/0)')).toBe(2)
		expect(cell('=ISERROR(1/0)')).toBe(true)
		expect(cell('=IFERROR($fast, 0)')).toBe(5)
	})

	test('a note’s formula reading a pending value is pending, even where COUNT drops it', () => {
		const resolver = { variable: () => ({ error: 'Working on the answer…', job }), reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('=COUNT($slow, 5)', resolver)).toEqual({ error: 'Working on the answer…', job })
	})

	test('in a note’s formula too, the pending result keeps its job', () => {
		const resolver = { variable: () => ({ error: 'Working on the answer…', job }), reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('=IFERROR($slow, 0)', resolver)).toEqual({ error: 'Working on the answer…', job })
		expect(evaluateFormula('=IFERROR(1/0, 0)', resolver)).toEqual({ value: 0 })
	})
})

describe('a value holding a pending answer anywhere is pending as a whole', () => {
	test('found in a matrix, a list of solutions and an interval’s end; not in plain values or other errors', () => {
		expect(busyIn([[1, 2], [3, slow]])).toBe(slow)
		expect(busyIn(solutions([1, slow]))).toBe(slow)
		expect(busyIn(interval(0, slow, false, true))).toBe(slow)
		expect(busyIn([[1, { error: '#DIV/0!' }]])).toBeNull()
		expect(busyIn(solutions([1, 2]))).toBeNull()
	})

	test('a note’s formula whose array holds one answers pending, never a value holding #BUSY! (saving would write it)', () => {
		const resolver = { variable: () => ({ error: 'Working on the answer…', job }), reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('={1, $slow}', resolver)).toEqual({ error: 'Working on the answer…', job })
		expect(evaluateFormula('={1, 1/0}', resolver)).toEqual({ value: [[1, { error: '#DIV/0!', message: expect.any(String) }]] })
	})
})
