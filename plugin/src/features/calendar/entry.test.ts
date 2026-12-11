import { describe, expect, test } from 'bun:test'
import { propertyNames } from '@oxidian/calendar'
import type { TFile } from 'obsidian'
import { freshEntry, readEntry } from './entry'

const file = (name: string) => ({ path: `Calendar/${name}.md`, basename: name }) as unknown as TFile

describe('reading an event note through the property lists', () => {
	// This vault: Calendar Bases' `Start Date`, and a place kept in `Place`.
	const names = propertyNames({ start: ['Start Date'], end: ['End Date'], location: ['Place'] })
	const note = { 'Start Date': '2027-01-01T09:00', 'End Date': '2027-01-01T10:30', Place: 'Rome', 'Place Coordinates': '41.9, 12.5', Other: 'kept' }

	test('an aliased note is an event, its properties in the standard names, its own keys kept', () => {
		const entry = readEntry(file('Trip'), note, names)!
		expect(entry.event).toMatchObject({ start: '2027-01-01', startMinutes: 540, length: 90, title: 'Trip' })
		expect(entry.properties).toEqual({ Start: '2027-01-01T09:00', End: '2027-01-01T10:30', Location: 'Rome', 'Location Coordinates': '41.9, 12.5', Other: 'kept' })
		expect(entry.keys).toEqual({ start: 'Start Date', end: 'End Date', location: 'Place' })
		expect(entry.names).toBe(names)
	})

	test('without the lists the same note is no event (the reason the lists exist)', () => {
		expect(readEntry(file('Trip'), note, propertyNames())).toBeNull()
	})

	test('a note in the standard names still reads under any lists', () => {
		const entry = readEntry(file('Gym'), { Start: '2027-01-02' }, names)!
		expect(entry.event.allDay).toBe(true)
		expect(entry.keys).toEqual({ start: 'Start' })
	})

	test('freshEntry reads what the cache has now, with the entry\'s own lists; the entry when the cache has nothing', () => {
		const entry = readEntry(file('Trip'), note, names)!
		const now = { ...note, 'Start Date': '2027-01-05T09:00', 'End Date': '2027-01-05T10:00' }
		const app = (frontmatter: unknown) => ({ metadataCache: { getFileCache: () => (frontmatter ? { frontmatter } : null) } }) as never
		expect(freshEntry(app(now), entry).event.start).toBe('2027-01-05')
		expect(freshEntry(app(now), entry).keys.start).toBe('Start Date')
		expect(freshEntry(app(null), entry)).toBe(entry)
		// A note that lost its start in the meantime keeps the view's copy rather than failing the write.
		expect(freshEntry(app({ Other: 'x' }), entry)).toBe(entry)
	})
})
