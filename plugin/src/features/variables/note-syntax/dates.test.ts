/*
	Dates in note maths ([[Unit conversions]], time and dates): an ISO date inside a calculation, durations
	added to dates, and the date functions answering dates everywhere, formulas too (rule 20).
*/

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { setSystemTime } from 'bun:test'
import { dateValue } from '../../math/value'
import { evaluateNote } from '../evaluate'
import { evaluate, formatValue, parseStrict, type Result } from '../expression'
import { findQuery } from '../query'
import { scan } from '../scan'
import { evaluateFormula } from '../spreadsheet-functions'

/** A result as a note shows it, or `error: …`. */
const shown = (result: Result): string => ('value' in result ? formatValue(result.value) : `error: ${result.error}`)

/** One expression's value as shown. */
function value(text: string): string {
	const node = parseStrict(text)
	if (!node) return 'not maths'
	return shown(evaluate(node, { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) }))
}

beforeAll(() => setSystemTime(new Date('2026-12-12T12:00:00Z')))
afterAll(() => setSystemTime())

describe('dates in calculations', () => {
	test('a date minus a date is days; plus a duration, a date', () => {
		expect(value('2026-12-24 - 2026-12-01')).toBe('23')
		expect(value('2026-12-08 + 3 weeks')).toBe('2026-12-29')
		expect(value('2026-12-08 + 10')).toBe('2026-12-18')
		expect(value('2026-12-08 - 36 h')).toBe('2026-12-06 12:00')
		expect(value('3 days + 2026-12-08')).toBe('2026-12-11')
	})

	test('the task note: 2026-12-24 - TODAY() is the days until it, not 1990 minus a serial', () => {
		expect(value('2026-12-24 - TODAY()')).toBe('12')
		expect(value('TODAY()')).toBe('2026-12-12')
		expect(value('TODAY() + 7')).toBe('2026-12-19')
		expect(value('DATE(2026, 12, 24)')).toBe('2026-12-24')
		expect(value('DAY(TODAY())')).toBe('12')
	})

	test('`=` formulas answer a date too, which calculates as its serial (rule 20)', () => {
		const resolver = { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('=TODAY()', resolver)).toEqual({ value: dateValue(46368, 'date') })
		expect(evaluateFormula('=2026-12-24 - TODAY()', resolver)).toEqual({ value: 12 })
	})

	test('a date alone is still text, and a date that does not exist is no date', () => {
		expect(findQuery('2026-12-08 =')).toBeNull()
		const found = scan('**$d = 2026-12-24**')
		const evaluation = evaluateNote(found, { external: () => ({ error: 'none' }), isThisNote: () => false })
		expect(evaluation.assignments[0].result).toEqual({ value: '2026-12-24' })
		expect(parseStrict('2026-13-45 - 1')).toEqual(expect.objectContaining({ type: 'binary' }))
		expect(value('2026-13-45 - 1')).toBe(String(2026 - 13 - 45 - 1))
	})
})

describe('TODAY and NOW with a format', () => {
	test('are the date as text, in a calculation, an assignment and between braces', () => {
		expect(value('TODAY("DD-MM-YYYY")')).toBe('12-12-2026')
		expect(value('TODAY("dd-mm-yyyy")')).toContain('"DD-MM-YYYY"')
		const resolver = { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('=TODAY("D/M YYYY")', resolver)).toEqual({ value: '12/12 2026' })
	})
})
