import { describe, expect, test } from 'bun:test'
import { calendarViewsOf, legacyMode, viewIn, viewMode } from './view-types'

describe('old calendar view types', () => {
	test('open on the layout they were; a one-day week view on the Day layout', () => {
		expect(legacyMode('oxidian-calendar-month', undefined)).toBe('month')
		expect(legacyMode('oxidian-calendar-schedule', 1)).toBe('schedule')
		expect(legacyMode('oxidian-calendar-week', 7)).toBe('week')
		for (const days of [1, '1', '"1"', "'1'"]) expect(legacyMode('oxidian-calendar-week', days)).toBe('day')
		expect(legacyMode('oxidian-calendar', 1)).toBeNull()
		expect(legacyMode('toString', undefined)).toBeNull()
	})

	test("a view's layout: its mode, else its old type's, else the month", () => {
		expect(viewMode({ type: 'oxidian-calendar', mode: 'schedule' })).toBe('schedule')
		expect(viewMode({ type: 'oxidian-calendar-week', days: 1 })).toBe('day')
		// A view rewritten by hand to the new type keeps a mode it was given.
		expect(viewMode({ type: 'oxidian-calendar-week', mode: 'month' })).toBe('month')
		expect(viewMode({ type: 'oxidian-calendar' })).toBe('month')
	})
})

describe("a parsed base's calendar views", () => {
	const base = {
		views: [
			{ type: 'table', name: 'All' },
			{ type: 'oxidian-calendar-month', name: 'Birthdays', entryReminders: [{ reminders: ['1 day before at 09:00'] }] },
			{ type: 'oxidian-calendar', name: 'Plans', entryReminders: [{ reminders: ['None'] }] },
			{ type: 'oxidian-calendar' },
			'junk'
		]
	}

	test('are the calendar types, old ones included, by name, in order, with whether their rules ring', () => {
		expect(calendarViewsOf(base)).toEqual([
			{ name: 'Birthdays', hasReminderRules: true },
			{ name: 'Plans', hasReminderRules: false }
		])
		expect(calendarViewsOf(null)).toEqual([])
		expect(calendarViewsOf({ views: 'none' })).toEqual([])
	})

	test('a view is found by name, the first for no name', () => {
		expect(viewIn(base, 'Plans')).toMatchObject({ name: 'Plans' })
		expect(viewIn(base, '')).toMatchObject({ name: 'All' })
		expect(viewIn(base, 'Missing')).toBeNull()
		expect(viewIn({}, '')).toBeNull()
	})
})
