import { describe, expect, test } from 'bun:test'
import { readCalendarSettings } from '../calendars'
import { legacyProperty, optionReader, readOptions, sameOptions, viewNames } from './view-options'

describe('options', () => {
	const settings = readCalendarSettings({})

	test('defaults when the base says nothing', () => {
		const o = readOptions(() => undefined, settings, false)
		expect(o).toMatchObject({ weekStart: 1, weekNumbers: true, hour12: false, days: null, firstHour: 7, weekHeadings: false, colorBy: null })
	})

	test('saved choices are read back, Colour by as the property id Bases saved', () => {
		const saved: Record<string, unknown> = { weekStart: 'sunday', weekNumbers: false, clock: '12', days: '3', firstHour: 9, colorBy: 'note.Project' }
		const o = readOptions((k) => saved[k], settings, false)
		expect(o).toMatchObject({ weekStart: 7, weekNumbers: false, hour12: true, days: 3, firstHour: 9, colorBy: 'note.Project' })
	})

	test('Opens on reads the saved layout, the month when unset or unknown, and counts as a change', () => {
		expect(readOptions(() => undefined, settings, false).mode).toBe('month')
		expect(readOptions((k) => (k === 'mode' ? 'schedule' : undefined), settings, false).mode).toBe('schedule')
		expect(readOptions((k) => (k === 'mode' ? 'year' : undefined), settings, false).mode).toBe('month')
		const month = readOptions(() => undefined, settings, false)
		expect(sameOptions(month, readOptions((k) => (k === 'mode' ? 'day' : undefined), settings, false))).toBe(false)
	})

	test('re-reading unchanged options gives the same options', () => {
		const saved: Record<string, unknown> = { colorBy: 'note.Project' }
		const a = readOptions((k) => saved[k], settings, false)
		expect(sameOptions(a, readOptions((k) => saved[k], settings, false))).toBe(true)
		expect(sameOptions(a, readOptions(() => undefined, settings, false))).toBe(false)
		expect(sameOptions(a, readOptions((k) => saved[k], settings, true))).toBe(false)
	})

	test("property lists: the view's own over the vault's, the standard name always last", () => {
		const vault = readCalendarSettings({ Calendars: ['Main, 4f6bed'], 'Property Names': ['Start: Start, Start Date', 'Location: Place'] })
		// Nothing set on the view: the vault's lists.
		const plain = viewNames(() => undefined, vault)
		expect(plain.start).toEqual(['Start', 'Start Date'])
		expect(plain.location).toEqual(['Place', 'Location'])
		expect(plain.end).toEqual(['End'])
		// The view's list replaces the vault's for that field only; an empty list keeps the vault's.
		const saved: Record<string, unknown> = { 'properties:start': ['Due'], 'properties:location': [], 'properties:repeat': 'Recurrence, Repeat Rule' }
		const view = viewNames((k) => saved[k], vault)
		expect(view.start).toEqual(['Due', 'Start'])
		expect(view.location).toEqual(['Place', 'Location'])
		expect(view.repeat).toEqual(['Recurrence', 'Repeat Rule', 'Repeat'])
		expect(readOptions((k) => saved[k], vault, false).names).toEqual(view)
	})

	test("Calendar Bases' startDate/endDate are the Start and End lists when the view sets none", () => {
		// This vault's base: `startDate: note.start date`.
		const legacy: Record<string, unknown> = { startDate: 'note.start date', endDate: 'end date' }
		const names = viewNames((k) => legacy[k], settings)
		expect(names.start).toEqual(['start date', 'Start'])
		expect(names.end).toEqual(['end date', 'End'])
		// The view's own Start list wins over the old key; End still comes from it.
		const both = viewNames((k) => ({ ...legacy, 'properties:start': ['Begin'] })[k], settings)
		expect(both.start).toEqual(['Begin', 'Start'])
		expect(both.end).toEqual(['end date', 'End'])
		expect(legacyProperty('note.Start Date')).toBe('Start Date')
		expect(legacyProperty('  note.Start Date  ')).toBe('Start Date')
		expect(legacyProperty('file.ctime')).toBeNull()
		expect(legacyProperty('  file.ctime')).toBeNull()
		expect(legacyProperty('formula.when')).toBeNull()
		expect(legacyProperty('')).toBeNull()
		expect(legacyProperty(3)).toBeNull()
	})

	test('changed property lists are a change of options', () => {
		const a = readOptions(() => undefined, settings, false)
		const saved: Record<string, unknown> = { 'properties:start': ['Due'] }
		expect(sameOptions(a, readOptions((k) => saved[k], settings, false))).toBe(false)
		expect(sameOptions(readOptions((k) => saved[k], settings, false), readOptions((k) => saved[k], settings, false))).toBe(true)
	})
})

describe('a view object as parsed from the .base file', () => {
	test('is read by its own keys, as Bases gives them; an inherited name is unset', () => {
		const view = { type: 'oxidian-calendar', name: 'Birthdays', 'properties:start': ['Date of Birth'], weekStart: 'sunday' }
		const get = optionReader(view)
		expect(get('properties:start')).toEqual(['Date of Birth'])
		// An inherited key (`Object.prototype.constructor`) is unset, not a function.
		expect(get('constructor')).toBeUndefined()
		expect(readOptions(get, readCalendarSettings({}), false)).toMatchObject({ weekStart: 7, names: { start: ['Date of Birth', 'Start'] } })
		const reader = (key: string) => (key === 'clock' ? '12' : undefined)
		expect(optionReader(reader)).toBe(reader)
	})
})
