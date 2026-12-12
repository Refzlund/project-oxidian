/*
	Questions about dates and units in words (`questions.ts`, `spoken-dates.ts`): what each asks and
	answers on a fixed day, and the text that stays no question.
*/

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { setSystemTime } from 'bun:test'
import { evaluate, formatValue, parseStrict } from '../expression'
import { findQuery } from '../query'
import { evaluateFormula } from '../spreadsheet-functions'
import { spokenDate } from './spoken-dates'

/** What a note text shows, `error …`, or `not maths`. */
function shown(text: string): string {
	const node = parseStrict(text)
	if (!node) return 'not maths'
	const result = evaluate(node, { variable: () => ({ value: 2 }), reference: () => ({ error: 'none' }) })
	return 'error' in result ? `error ${result.error}` : formatValue(result.value)
}

// Saturday 12 December 2026, at noon on the device's clock.
beforeAll(() => setSystemTime(new Date(2026, 11, 12, 12)))
afterAll(() => setSystemTime())

describe('questions about dates', () => {
	test.each([
		['days until Oct 14', '306 d'],
		['How many days left till Friday?', '6 d'],
		['days until christmas', '13 d'],
		['days until tomorrow', '1 d'],
		['number of days before 2026-12-24', '12 d'],
		['days since Sep 1', '102 d'],
		['how many days has it been since christmas', '352 d'],
		['weeks until christmas', '1.9 wk'],
		['days between Oct 1 and christmas', '280 d'],
		['days between christmas and Oct 1', '280 d'],
		['what day is christmas', 'Friday'],
		['what day of the week does Oct 14 2027 fall on', 'Thursday'],
		['when is thanksgiving', '2027-11-25'],
		['when is easter', '2027-03-28'],
		['what date is next Monday', '2026-12-14'],
		['date in 10 days', '2026-12-22'],
		["what's the date in 3 weeks", '2027-01-02']
	])('%s: %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('a date without a year is the next one, or the last one when asked about the past', () => {
		const today = { year: 2026, month: 12, day: 12 }
		expect(spokenDate('Oct 14', today)).toEqual({ year: 2027, month: 10, day: 14 })
		expect(spokenDate('Oct 14', today, true)).toEqual({ year: 2026, month: 10, day: 14 })
		// Within the last 30 days counts as this year's: the question is about a day just gone.
		expect(spokenDate('Dec 1', today)).toEqual({ year: 2026, month: 12, day: 1 })
		expect(spokenDate('14th of October 2025', today)).toEqual({ year: 2025, month: 10, day: 14 })
		expect(spokenDate('Feb 30', today)).toBeNull()
		// Day/month with a slash is left out: 12/08 is August in most of Europe and December in the US.
		expect(spokenDate('12/08', today)).toBeNull()
	})
})

describe('questions about units', () => {
	test.each([
		['how many cups in a gallon', '16 cup'],
		['feet per mile', '5280 ft'],
		['days in a week', '7 d'],
		['what is 5 km in mi', '3.10685596119 mi'],
		['convert 5 km to mi', '3.10685596119 mi']
	])('%s: %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})
})

describe('what stays no question', () => {
	test('a date or a unit the readers don’t know, or anything after the question, is no maths', () => {
		for (const text of ['days until blah', 'cups in a banana', 'days to go: 5 + 3', 'what is 2 + 2', 'days until christmas + 1', '2 + days until christmas', 'days until 12/08'])
			expect(shown(text)).toBe('not maths')
	})

	test('in a line, a question is the calculation where it starts the line or nothing shorter is one', () => {
		expect(findQuery('days to go: 5 + 3 =')?.expression).toBe('5 + 3')
		expect(findQuery('what is 2 + 2 =')?.expression).toBe('2 + 2')
		expect(findQuery('- days until christmas =')?.expression).toBe('days until christmas')
		expect(findQuery('I wonder how many days until christmas =')?.expression).toBe('how many days until christmas')
		expect(findQuery('Rent due: days until $due =')?.expression).toBe('$due')
	})

	test('`=` formulas read no question', () => {
		expect(evaluateFormula('=days until christmas', { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) })).toHaveProperty('error')
	})
})
