import { describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS, readCalendarSettings, SETTINGS_PROP } from '@oxidian/calendar'
import { cleanFolder, cloneSettings, inFolders, namesText, OPTIONAL_SETTINGS, reminderEntries, remindersFromEntries, reminds, setDefaultReminders, setNames, SETTINGS_FIELDS, settingsProperties } from './calendars-note'

describe('the Calendars note', () => {
	test('writes the defaults (colour without "#") and reads back the same settings', () => {
		const settings = readCalendarSettings({
			'Calendar Folders': ['Calendar', 'Shared/Calendar'],
			'New Events Folder': 'Calendar/Entries',
			'Ink Folder': 'Calendar/Ink',
			'Default Reminders': ['15 minutes before'],
			'Default All-Day Reminders': ['None'],
			'Default Color': '#2E7D32',
			'Color By': 'Project'
		})
		const props = settingsProperties(settings)
		expect(props).toEqual({
			'Calendar Folders': ['Calendar', 'Shared/Calendar'],
			'New Events Folder': 'Calendar/Entries',
			'Ink Folder': 'Calendar/Ink',
			'Default Reminders': ['15 minutes before'],
			'Default All-Day Reminders': ['None'],
			'Default Color': '2e7d32',
			'Color By': 'Project'
		})
		expect(readCalendarSettings(props)).toEqual(settings)
	})

	test('settings never written: no default reminders, no Colour by, and no Calendars list', () => {
		const props = settingsProperties(DEFAULT_SETTINGS)
		for (const name of OPTIONAL_SETTINGS) expect(props).not.toHaveProperty(name)
		expect(props).not.toHaveProperty(SETTINGS_PROP.legacyCalendars)
	})

	test('a note set up with named calendars: saving writes its first calendar as the defaults, the old list untouched', () => {
		const old = { Calendars: ['Main, 4f6bed, 10 minutes before', 'Work, 2e7d32'] }
		const props = settingsProperties(readCalendarSettings(old), old)
		expect(props['Default Reminders']).toEqual(['10 minutes before'])
		expect(props['Default Color']).toBe('4f6bed')
		// The writer only sets what it returns; the Calendars list is not among it, so it stays as written.
		expect(props).not.toHaveProperty('Calendars')
	})

	test('editing never changes the engine defaults', () => {
		const before = JSON.stringify(DEFAULT_SETTINGS)
		const edited = setDefaultReminders(readCalendarSettings(null), true, [])
		expect(edited.defaultReminders).toEqual({ timed: null, allDay: [] })
		expect(JSON.stringify(DEFAULT_SETTINGS)).toBe(before)
	})

	test('default reminders: built-in, none, or a list', () => {
		expect(reminderEntries(null)).toEqual([])
		expect(reminderEntries([])).toEqual(['None'])
		expect(remindersFromEntries([])).toBeNull()
		expect(remindersFromEntries(['None'])).toEqual([])
		expect(remindersFromEntries(['1 hour before', 'nonsense'])).toEqual([{ kind: 'before', minutes: 60 }])
	})

	test('cloneSettings copies deeply', () => {
		const copy = cloneSettings(readCalendarSettings({ 'Default Reminders': ['10 minutes before'] }))
		copy.folders.push('X')
		copy.defaultReminders.timed!.push({ kind: 'before', minutes: 5 })
		expect(DEFAULT_SETTINGS.folders).toEqual(['Calendar'])
		expect(readCalendarSettings({ 'Default Reminders': ['10 minutes before'] }).defaultReminders.timed).toHaveLength(1)
	})

	test('cloneSettings copies the property lists deeply too', () => {
		const settings = readCalendarSettings({ 'Property Names': ['Start: Start, Start Date'] })
		const copy = cloneSettings(settings)
		copy.propertyNames.start!.push('X')
		expect(settings.propertyNames.start).toEqual(['Start', 'Start Date'])
	})

	test('property names: a box per field (not Ink), commas between names, empty removes the entry', () => {
		expect(SETTINGS_FIELDS).not.toContain('ink')
		expect(SETTINGS_FIELDS).toContain('start')
		let settings = setNames(DEFAULT_SETTINGS, 'start', ' Start,  Start Date ,, ')
		settings = setNames(settings, 'location', 'Place')
		expect(settings.propertyNames).toEqual({ start: ['Start', 'Start Date'], location: ['Place'] })
		expect(namesText(settings, 'start')).toBe('Start, Start Date')
		expect(namesText(settings, 'end')).toBe('')
		expect(DEFAULT_SETTINGS.propertyNames).toEqual({})
		settings = setNames(settings, 'location', '  ')
		expect(settings.propertyNames).toEqual({ start: ['Start', 'Start Date'] })
	})

	test('property names round-trip through the note, QUOTED in YAML, unreadable entries kept', () => {
		const settings = setNames(setNames(readCalendarSettings(null), 'location', 'Place'), 'start', 'Start, Start Date')
		// What the note has now: an entry for a field the engine doesn't know (kept), and an old Start entry (replaced).
		const current = { 'Property Names': ['Start: Due', 'Venue: Hall'] }
		const props = settingsProperties(settings, current)
		expect(props['Property Names']).toEqual(['Start: Start, Start Date', 'Location: Place', 'Venue: Hall'])
		// A YAML writer must quote them, or `Start: …` reads back as a map; Bun's quotes them as Obsidian's does.
		const yaml = Bun.YAML.stringify(props, null, 2)
		expect(yaml).toContain('- "Start: Start, Start Date"')
		const back = readCalendarSettings(Bun.YAML.parse(yaml) as Record<string, unknown>)
		expect(back.propertyNames).toEqual({ start: ['Start', 'Start Date'], location: ['Place'] })
		// Typed by hand unquoted, YAML reads the entry as a map; the engine reads that the same (`namesEntriesOf`).
		expect(readCalendarSettings(Bun.YAML.parse('Property Names:\n  - Start: Start, Start Date\n') as Record<string, unknown>).propertyNames).toEqual({ start: ['Start', 'Start Date'] })
	})

	test('no lists and nothing to keep: the note gets no Property Names at all', () => {
		expect(settingsProperties(DEFAULT_SETTINGS)).not.toHaveProperty('Property Names')
		expect(settingsProperties(DEFAULT_SETTINGS, { 'Property Names': ['Start: Due'] })).not.toHaveProperty('Property Names')
	})

	test('folders', () => {
		expect(cleanFolder(' /Calendar\\Entries// ')).toBe('Calendar/Entries')
		expect(inFolders('Calendar/Entries/Gym.md', ['Calendar'])).toBe(true)
		expect(inFolders('Calendars.md', ['Calendar'])).toBe(false)
		expect(inFolders('Other/Gym.md', ['Calendar', 'Other/'])).toBe(true)
		expect(inFolders('Anything.md', [''])).toBe(true)
		// A copy in a lane stands for an event that rings by itself, or for one that is only proposed.
		const lanes = { has: (path: string) => path.startsWith('Calendar/Lanes/plan the week x7Qa/') }
		expect(reminds('Calendar/Entries/Gym.md', ['Calendar'], lanes)).toBe(true)
		expect(reminds('Calendar/Lanes/plan the week x7Qa/Entries/Gym.md', ['Calendar'], lanes)).toBe(false)
		expect(reminds('Calendar/Lanes/Bowling club/Gym.md', ['Calendar'], lanes)).toBe(true)
		expect(reminds('Other/Gym.md', ['Calendar'], lanes)).toBe(false)
	})
})
