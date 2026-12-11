import { describe, expect, test } from 'bun:test'
import { evaluateFormula } from '../../../variables/spreadsheet-functions'
import { busyError, type CellValue } from '../../model'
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

	test('an array with a pending element keeps it pending, per element', () => {
		const book = workbookWith({ A1: '=IFERROR({1, 1/0, $slow}, "x")' }, { external: { variable: () => slow, reference: () => null } })
		expect([valueOf(book, 'A1'), valueOf(book, 'B1'), valueOf(book, 'C1')]).toEqual([1, 'x', slow])
	})

	test('real errors are still caught, as in Sheets', () => {
		expect(cell('=IFERROR(1/0, 0)')).toBe(0)
		expect(cell('=IFNA(NA(), 0)')).toBe(0)
		expect(cell('=ERROR.TYPE(1/0)')).toBe(2)
		expect(cell('=ISERROR(1/0)')).toBe(true)
		expect(cell('=IFERROR($fast, 0)')).toBe(5)
	})

	test('in a note’s formula too, the pending result keeps its job', () => {
		const resolver = { variable: () => ({ error: 'Working on the answer…', job }), reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('=IFERROR($slow, 0)', resolver)).toEqual({ error: 'Working on the answer…', job })
		expect(evaluateFormula('=IFERROR(1/0, 0)', resolver)).toEqual({ value: 0 })
	})
})
