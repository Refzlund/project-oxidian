import { describe, expect, test } from 'bun:test'
import { readReminderRules, remindersFor, type ReminderRule } from './reminder-rules'

/** A person's values, as a view reads them. */
const person = (values: Record<string, string[]>) => (property: string) => values[property] ?? []

const rule = (over: Partial<ReminderRule>): ReminderRule => ({ match: 'all', conditions: [], reminders: [], ...over })

describe('reminder rules', () => {
	test('are read leniently: unreadable reminders and "None" are left out, written the canonical way', () => {
		const saved = [{ match: 'any', conditions: [{ property: 'note.Group', operator: 'is', value: 'Family' }], reminders: ['1 day before at 9:00', 'None', 'whenever', 3] }, 'junk']
		expect(readReminderRules(saved)).toEqual([{ match: 'any', conditions: [{ property: 'note.Group', operator: 'is', value: 'Family' }], reminders: ['1 day before at 09:00'] }])
		expect(readReminderRules(null)).toEqual([])
	})

	test('give each matching entry their reminders, each once, in order', () => {
		const rules = [
			rule({ reminders: ['On the day at 09:00'] }),
			rule({ conditions: [{ property: 'note.Group', operator: 'is', value: 'Family' }], reminders: ['1 week before at 18:00', 'On the day at 09:00'] })
		]
		expect(remindersFor(rules, person({ 'note.Group': ['Family'] }))).toEqual([
			{ kind: 'dayAt', days: 0, at: 540 },
			{ kind: 'dayAt', days: 7, at: 1080 }
		])
		expect(remindersFor(rules, person({}))).toEqual([{ kind: 'dayAt', days: 0, at: 540 }])
	})

	test('a rule without reminders, or not matching, gives none', () => {
		expect(remindersFor([rule({})], person({}))).toEqual([])
		expect(remindersFor([rule({ conditions: [{ property: 'note.Group', operator: 'is', value: 'Work' }], reminders: ['1 day before'] })], person({ 'note.Group': ['Family'] }))).toEqual([])
	})
})
