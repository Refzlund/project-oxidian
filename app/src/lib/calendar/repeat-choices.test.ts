import { describe, expect, test } from 'bun:test'
import { parseRule } from '@oxidian/calendar'
import { customFrom, customRule, nthWeekdayOf, repeatChoices } from './repeat-choices'

describe('the Repeat list', () => {
	test('offers the choices from the start day, each one text the engine reads back', () => {
		// 2026-12-09 is the 2nd Wednesday of December.
		const choices = repeatChoices('2026-12-09')
		expect(choices.map((c) => c.label)).toEqual([
			'Don’t repeat',
			'Every day',
			'Every week on Wednesday',
			'Every weekday (Mon–Fri)',
			'Every month on the 2nd Wednesday',
			'Every month on the 9th',
			'Every year'
		])
		for (const c of choices) if (c.value) expect(parseRule(c.value)).not.toBeNull()
	})

	test('a last weekday of the month also offers "the last"', () => {
		// 2026-12-31 is the 5th (and last) Thursday.
		expect(nthWeekdayOf('2026-12-31')).toEqual({ n: 5, last: true, weekday: 4 })
		const labels = repeatChoices('2026-12-31').map((c) => c.label)
		expect(labels).toContain('Every month on the last Thursday')
		expect(labels.some((l) => l.includes('5th'))).toBe(false)
	})
})

describe('a custom repeat', () => {
	test('weekly on chosen days, with an interval', () => {
		expect(customRule({ interval: 2, freq: 'week', weekdays: [4, 2], monthMode: 'day' }, '2026-12-09')).toBe('Every 2 weeks on Tue and Thu')
		expect(customRule({ interval: 1, freq: 'week', weekdays: [1, 2, 3, 4, 5], monthMode: 'day' }, '2026-12-09')).toBe('Every weekday')
	})

	test('monthly modes are counted from the start day', () => {
		expect(customRule({ interval: 1, freq: 'month', weekdays: [], monthMode: 'nth' }, '2026-12-09')).toBe('Every month on the 2nd Wednesday')
		expect(customRule({ interval: 3, freq: 'month', weekdays: [], monthMode: 'day' }, '2026-12-09')).toBe('Every 3 months on the 9th')
		expect(customRule({ interval: 1, freq: 'month', weekdays: [], monthMode: 'lastDay' }, '2026-12-09')).toBe('Every month on the last day')
		expect(customRule({ interval: 1, freq: 'month', weekdays: [], monthMode: 'nth' }, '2026-12-31')).toBe('Every month on the last Thursday')
	})

	test('a nonsense interval is kept within the engine’s range', () => {
		expect(customRule({ interval: 0, freq: 'day', weekdays: [], monthMode: 'day' }, '2026-12-09')).toBe('Every day')
		expect(customRule({ interval: 5000, freq: 'year', weekdays: [], monthMode: 'day' }, '2026-12-09')).toBe('Every 999 years')
	})

	test('the form reads back what it wrote', () => {
		for (const text of ['Every 2 weeks on Tue and Thu', 'Every month on the 2nd Wednesday', 'Every month on the last day', 'Every 3 days']) {
			expect(customRule(customFrom(text, '2026-12-09'), '2026-12-09')).toBe(text)
		}
	})
})
