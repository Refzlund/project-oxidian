import { describe, expect, test } from 'bun:test'
import { formatDate, formatParts, formatProblem } from './date-format'

/** 12 December 2026 (a Saturday), 09:05:07 local time. */
const now = new Date(2026, 11, 12, 9, 5, 7)

describe('formatDate', () => {
	test('numbers, padded or not', () => {
		expect(formatDate(now, 'YYYY-MM-DD HH:mm:ss')).toBe('2026-12-12 09:05:07')
		expect(formatDate(new Date(2026, 0, 3, 7, 4, 2), 'YY M D H m s')).toBe('26 1 3 7 4 2')
	})

	test('names in the language asked for', () => {
		expect(formatDate(now, 'dddd D MMMM', 'en')).toBe('Saturday 12 December')
		expect(formatDate(now, 'ddd D MMM', 'en')).toBe('Sat 12 Dec')
	})

	test('twelve-hour clocks', () => {
		expect(formatDate(now, 'h:mm a')).toBe('9:05 am')
		expect(formatDate(new Date(2026, 11, 12, 0, 30), 'hh:mm A')).toBe('12:30 AM')
		expect(formatDate(new Date(2026, 11, 12, 13, 0), 'h A')).toBe('1 PM')
	})

	test('[text] is kept as written, and the day of the year as its token', () => {
		expect(formatDate(now, '[Day] D [of] M')).toBe('Day 12 of 12')
		expect(formatDate(now, 'DDDD')).toBe('DDDD')
	})
})

test('formatParts cuts a format into tokens and the text between them', () => {
	expect(formatParts('[Den] D. MMMM')).toEqual([{ text: 'Den ' }, { token: 'D' }, { text: '. ' }, { token: 'MMMM' }])
	expect(formatParts('')).toEqual([])
})

describe('formatProblem', () => {
	test.each(['DD-MM-YYYY', 'D. MMMM YYYY', 'dddd [the] D', 'YYYY-MM-DDTHH:mm:ss', 'h:mm a', 'YYYY/MM/DD', '[day]', '—'])('%s reads whole', (format) => {
		expect(formatProblem(format)).toBeNull()
	})

	test.each([
		['dd-mm-yyyy', '"DD-MM-YYYY"'],
		['dd/mm/yy hh:mm', '"DD/MM/YY hh:mm"'],
		['dddd d mmmm', '"dddd D MMMM"'],
		['D MMMM kl. HH:mm', '[kl]'],
		['DDDD', '[DDDD]']
	])('%s says what to write', (format, advice) => {
		expect(formatProblem(format)).toContain(advice)
	})
})
