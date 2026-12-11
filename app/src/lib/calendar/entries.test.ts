import { describe, expect, test } from 'bun:test'
import { colorFor, DEFAULT_COLOR, readCalendarSettings } from '@oxidian/calendar'
import type { NoteItem } from '../native/contract'
import { entriesOf } from './entries'

const note = (fileId: string, properties: Record<string, unknown>): NoteItem => ({ fileId, path: `Calendar/${fileId}.md`, properties })

describe('an entry’s colour, with no named calendars', () => {
	test('its own Color, else its value of Color By, else the Default Color', () => {
		const settings = readCalendarSettings({ 'Color By': 'Project', 'Default Color': '123abc' })
		const entries = entriesOf(
			[
				note('own', { Start: '2026-12-07', Color: 'F6BF26', Project: 'Garden' }),
				note('project', { Start: '2026-12-07', project: ['[[Garden]]'], Calendar: 'Work' }),
				note('plain', { Start: '2026-12-07', Calendar: 'Work' })
			],
			settings
		)
		expect(entries.map((e) => e.color)).toEqual(['#f6bf26', colorFor('Garden'), '#123abc'])
		expect(entries.map((e) => e.colorByValue)).toEqual(['Garden', 'Garden', null])
	})

	test('a Calendar property is ordinary metadata: without Color By it colours nothing, and nothing is hidden', () => {
		const entries = entriesOf([note('work', { Start: '2026-12-07', Calendar: 'Work' }), note('home', { Start: '2026-12-07', Calendar: 'Home' })], readCalendarSettings({}))
		expect(entries.map((e) => e.color)).toEqual([DEFAULT_COLOR, DEFAULT_COLOR])
		expect(entries.map((e) => e.colorByValue)).toEqual([null, null])
	})

	test('a vault set up with named calendars colours events its first calendar’s colour', () => {
		const settings = readCalendarSettings({ Calendars: ['Main, 2e7d32, 10 minutes before', 'Work, d81b60'] })
		expect(entriesOf([note('work', { Start: '2026-12-07', Calendar: 'Work' })], settings)[0].color).toBe('#2e7d32')
	})

	test('the value coloured by is read from the note as written, not through the calendar fields’ lists', () => {
		// `Place` is the location's own name here; colouring by it still reads the note's `Place`.
		const settings = readCalendarSettings({ 'Property Names': ['Location: Place'], 'Color By': 'Place' })
		const [entry] = entriesOf([note('x', { Start: '2026-12-07', Place: 'Office' })], settings)
		expect(entry.colorByValue).toBe('Office')
		expect(entry.event.location).toBe('Office')
	})
})
