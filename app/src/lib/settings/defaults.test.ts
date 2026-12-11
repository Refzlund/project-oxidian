import { describe, expect, test } from 'bun:test'
import { readCalendarSettings } from '@oxidian/calendar'
import { defaultsCommand, defaultsOf } from './defaults'

describe('writing the Calendars note’s defaults', () => {
	test('the four properties are written, colours without "#", none as None, the built-in ones removed', () => {
		const cmd = defaultsCommand('cal', { timed: [{ kind: 'before', minutes: 15 }], allDay: [], color: '#2E7D32', colorBy: ' Project ' }, null)
		expect(cmd).toEqual({
			t: 'set-properties',
			fileId: 'cal',
			set: { 'Default Reminders': ['15 minutes before'], 'Default All-Day Reminders': ['None'], 'Default Color': '2e7d32', 'Color By': 'Project' },
			expect: { 'Default Reminders': null, 'Default All-Day Reminders': null, 'Default Color': null, 'Color By': null }
		})
		const builtIn = defaultsCommand('cal', { timed: null, allDay: null, color: '#4f6bed', colorBy: '  ' }, null)
		expect(builtIn.set).toEqual({ 'Default Reminders': null, 'Default All-Day Reminders': null, 'Default Color': '4f6bed', 'Color By': null })
	})

	test('what is written reads back as what was saved', () => {
		const defaults = { timed: [{ kind: 'before' as const, minutes: 60 }], allDay: [{ kind: 'dayAt' as const, days: 1, at: 540 }], color: '#d81b60', colorBy: 'Calendar' }
		const written = defaultsCommand('cal', defaults, null).set as Record<string, unknown>
		expect(defaultsOf(readCalendarSettings(written))).toEqual(defaults)
	})

	test('an old Calendars list is never written or removed, and is guarded by nothing it doesn’t change', () => {
		const current = { Calendars: ['Main, 4f6bed, 10 minutes before', 'Work, 2e7d32'], 'default color': 'e8710a' }
		const cmd = defaultsCommand('cal', defaultsOf(readCalendarSettings(current)), current)
		expect(Object.keys(cmd.set ?? {})).not.toContain('Calendars')
		expect(cmd.remove).toBeUndefined()
		// Saving once turns the reminders every old calendar had into the note's own defaults: both rang
		// 10 minutes before a timed event, but "Work" (the built-in ones) rang at 09:00 on an all-day
		// event's day where "Main" rang 10 minutes before, so all-day events share none.
		expect(cmd.set?.['Default Reminders']).toEqual(['10 minutes before'])
		expect(cmd.set?.['Default All-Day Reminders']).toEqual(['None'])
		// The guard holds what this phone saw, found ignoring capitals as the server finds it.
		expect(cmd.expect).toEqual({ 'Default Reminders': null, 'Default All-Day Reminders': null, 'Default Color': 'e8710a', 'Color By': null })
	})
})
