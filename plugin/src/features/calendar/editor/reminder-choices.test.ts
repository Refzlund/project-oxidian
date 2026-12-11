import { describe, expect, test } from 'bun:test'
import { BUILT_IN_DEFAULTS, REMINDER_CHOICES } from '@oxidian/calendar'
import { addReminder, canonicalReminder, describeDefaults, isReminderText, MAX_REMINDERS, reminderChoices } from './reminder-choices'

describe('reminder choices', () => {
	test('timed and all-day events offer their own lists', () => {
		expect(reminderChoices(false, [])).toEqual(REMINDER_CHOICES.timed)
		expect(reminderChoices(true, [])).toEqual(REMINDER_CHOICES.allDay)
	})

	test("leave out what the event has, however it's spelled", () => {
		const left = reminderChoices(false, ['10 MINUTES before', '60 minutes before'])
		expect(left).not.toContain('10 minutes before')
		// 60 minutes is 1 hour.
		expect(left).not.toContain('1 hour before')
		expect(left).toContain('15 minutes before')
	})

	test('every choice is a reminder the engine reads', () => {
		for (const c of [...REMINDER_CHOICES.timed, ...REMINDER_CHOICES.allDay]) expect(canonicalReminder(c)).toBe(c)
	})
})

describe('addReminder', () => {
	test('writes a typed reminder canonically', () => {
		expect(addReminder([], '90 minutes before')).toEqual({ list: ['90 minutes before'] })
		expect(addReminder([], '120 minutes before')).toEqual({ list: ['2 hours before'] })
		expect(addReminder([], 'on the day at 8:00')).toEqual({ list: ['On the day at 08:00'] })
	})

	test('refuses text that is not a reminder, and keeps the list', () => {
		const result = addReminder(['1 hour before'], 'soonish')
		expect('error' in result).toBe(true)
	})

	test('None replaces the list, and a reminder replaces None', () => {
		expect(addReminder(['1 hour before'], 'none')).toEqual({ list: ['None'] })
		expect(addReminder(['None'], '1 hour before')).toEqual({ list: ['1 hour before'] })
	})

	test('a duplicate is not added twice', () => {
		expect(addReminder(['1 hour before'], '60 minutes before')).toEqual({ list: ['1 hour before'] })
	})

	test(`stops at ${MAX_REMINDERS}`, () => {
		const five = ['At the start', '5 minutes before', '10 minutes before', '15 minutes before', '30 minutes before']
		expect('error' in addReminder(five, '1 hour before')).toBe(true)
	})

	test('isReminderText accepts None and refuses nonsense', () => {
		expect(isReminderText('None')).toBe(true)
		expect(isReminderText('2 days before at 09:00')).toBe(true)
		expect(isReminderText('2 day before')).toBe(false)
	})

	test('describes defaults', () => {
		expect(describeDefaults(BUILT_IN_DEFAULTS.timed)).toBe('10 minutes before')
		expect(describeDefaults([])).toBe('None')
	})
})
