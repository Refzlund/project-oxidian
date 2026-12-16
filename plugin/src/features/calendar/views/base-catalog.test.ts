import { describe, expect, test } from 'bun:test'
import { calendarViewsIn } from './base-catalog'
import { matchCalendars } from './option-suggest'

const TYPES = ['oxidian-calendar-month', 'oxidian-calendar-week', 'oxidian-calendar-schedule']

/** A YAML reader for the tests (the test module's Obsidian has no real one). */
const yaml = (text: string) => Bun.YAML.parse(text)

describe("a base's calendar views", () => {
	test('are its Month, Week and day and Schedule views, by name, in its order', () => {
		const text = ['views:', '  - type: table', '    name: All', '  - type: oxidian-calendar-month', '    name: Birthdays', '  - type: oxidian-calendar-schedule', '    name: Coming up'].join('\n')
		expect(calendarViewsIn(text, TYPES, yaml).map((v) => v.name)).toEqual(['Birthdays', 'Coming up'])
	})

	test('a base without one, or one that cannot be read, has none', () => {
		expect(calendarViewsIn('views:\n  - type: table\n    name: All', TYPES, yaml)).toEqual([])
		expect(calendarViewsIn('filters: {}', TYPES, yaml)).toEqual([])
		expect(
			calendarViewsIn('x', TYPES, () => {
				throw new Error('bad YAML')
			})
		).toEqual([])
	})
})

test('a view has reminder rules only when a rule gives a reminder', () => {
	const text = [
		'views:',
		'  - type: oxidian-calendar-month',
		'    name: Birthdays',
		'    entryReminders:',
		'      - reminders: ["1 day before at 09:00"]',
		'  - type: oxidian-calendar-month',
		'    name: Empty rule',
		'    entryReminders:',
		'      - reminders: []',
		'  - type: oxidian-calendar-month',
		'    name: Plain'
	].join('\n')
	expect(calendarViewsIn(text, TYPES, yaml)).toEqual([
		{ name: 'Birthdays', hasReminderRules: true },
		{ name: 'Empty rule', hasReminderRules: false },
		{ name: 'Plain', hasReminderRules: false }
	])
})

describe('calendar suggestions', () => {
	const all = [
		{ base: 'Holidays.base', view: 'Danish holidays' },
		{ base: 'People/Family.base', view: 'Birthdays' },
		{ base: 'People/Family.base', view: 'Name days' }
	]

	test('every calendar before anything is typed, but none already listed', () => {
		expect(matchCalendars(all, '')).toEqual(all)
		expect(matchCalendars(all, '', ['People/Family.base#Birthdays'])).toEqual([all[0], all[2]])
	})

	test('by view or base name: those starting with it first, then those containing it', () => {
		expect(matchCalendars(all, 'fam')).toEqual([all[1], all[2]])
		expect(matchCalendars(all, 'DAY')).toEqual([all[0], all[1], all[2]])
		expect(matchCalendars(all, 'name')).toEqual([all[2]])
		expect(matchCalendars(all, 'hol')).toEqual([all[0]])
	})
})
