import { describe, expect, test } from 'bun:test'
import { DEFAULT_SETTINGS, readCalendarSettings } from '@oxidian/calendar'
import type { NoteItem } from '../native/contract'
import { entriesOf, occurrenceOf } from './entries'
import { changeCanCarry, formFromEntry, formProblem, newForm, pauseItem, planCreate, planUpdate, toEventClock, type EventForm } from './edit'

const Z = 'Europe/Copenhagen'
const item = (properties: Record<string, unknown>, path = 'Calendar/Entries/Work.md'): NoteItem => ({ fileId: 'f1', path, properties })
const entryOf = (properties: Record<string, unknown>, path?: string) => entriesOf([item(properties, path)], DEFAULT_SETTINGS)[0]
const work = {
	Start: '2026-12-01T08:00',
	End: '2026-12-01T15:00',
	Repeat: 'Every week on Tue, Wed and Thu',
	'Repeat Pauses': ['2026-12-03'],
	Calendar: 'Work'
}

describe('the editor form', () => {
	test('a new event starts at the next whole hour today, 09:00 on other days, lasting an hour', () => {
		expect(newForm('2026-12-11', null, { today: '2026-12-11', minutes: 19 * 60 + 24 })).toMatchObject({ startMinutes: 20 * 60, endMinutes: 21 * 60, endDay: '2026-12-11' })
		expect(newForm('2026-12-12', null, { today: '2026-12-11', minutes: 600 })).toMatchObject({ startMinutes: 540, endMinutes: 600 })
		expect(newForm('2026-12-11', 23 * 60 + 30, { today: '2026-12-11', minutes: 0 })).toMatchObject({ endDay: '2026-12-12', endMinutes: 30 })
	})

	test('an end before the start is refused', () => {
		const form = newForm('2026-12-11', 600, { today: '2026-12-11', minutes: 0 })
		expect(formProblem(form)).toBeNull()
		expect(formProblem({ ...form, endMinutes: 540 })).toBe('The event ends before it starts.')
		expect(formProblem({ ...form, allDay: true, endDay: '2026-12-10' })).toBe('The event ends before it starts.')
	})

	test('an event with a Time Zone is converted to its own clock', () => {
		expect(toEventClock({ zone: 'America/New_York' }, '2026-12-11', 16 * 60, Z)).toEqual({ day: '2026-12-11', minutes: 10 * 60 })
		expect(toEventClock({ zone: null }, '2026-12-11', 16 * 60, Z)).toEqual({ day: '2026-12-11', minutes: 16 * 60 })
	})

	test('a new event is one add-note with a title, in the New Events Folder', () => {
		const form: EventForm = { ...newForm('2026-12-24', null, { today: '2026-12-11', minutes: 0 }, true), title: 'Juleaften', reminders: [], location: 'Home', coordinates: '1, 2 #abcdef01' }
		const { commands } = planCreate(form, readCalendarSettings({ 'New Events Folder': 'Calendar/New' }))
		expect(commands).toEqual([{ t: 'add-note', folder: 'Calendar/New', title: 'Juleaften', properties: { Start: '2026-12-24', Reminders: ['None'], Location: 'Home', 'Location Coordinates': '1, 2 #abcdef01' } }])
	})
})

describe('saving an existing event', () => {
	test('a one-off event: only the changed properties, with what this phone saw as expect', () => {
		const entry = entryOf({ Start: '2026-12-11T10:00', End: '2026-12-11T11:00', Location: 'Old' }, 'Calendar/Entries/Dentist.md')
		const before = formFromEntry(entry, null)
		const plan = planUpdate(entry, null, before, { ...before, title: 'Dentist!', startMinutes: 11 * 60, endMinutes: 12 * 60, location: 'New', coordinates: null }, 'all', Z)
		expect(plan.commands).toEqual([
			{
				t: 'set-properties',
				fileId: 'f1',
				set: { Title: 'Dentist!', Location: 'New', Start: '2026-12-11T11:00', End: '2026-12-11T12:00' },
				remove: ['Location Coordinates'],
				expect: { Title: null, Location: 'Old', Start: '2026-12-11T10:00', End: '2026-12-11T11:00', 'Location Coordinates': null }
			}
		])
	})

	test('renaming back to the note name removes Title', () => {
		const entry = entryOf({ Start: '2026-12-11', Title: 'Lunch w/ Oliver' }, 'Calendar/Entries/Lunch w Oliver.md')
		const before = formFromEntry(entry, null)
		const [cmd] = planUpdate(entry, null, before, { ...before, title: 'Lunch w Oliver' }, 'all', Z).commands
		expect(cmd).toMatchObject({ remove: ['Title'] })
	})

	test('only this one, new times: a Repeat Changes item', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-16', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, endMinutes: 13 * 60 }, 'one', Z)
		expect(commands).toEqual([{ t: 'set-properties', fileId: 'f1', add: { 'Repeat Changes': ['2026-12-16 08:00-13:00'] } }])
	})

	test('only this one, with a new title: it is split off into its own note first', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-16', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, title: 'Offsite', location: 'Odense' }, 'one', Z)
		expect(commands.map((c) => c.t)).toEqual(['add-note', 'set-properties'])
		expect(commands[0]).toMatchObject({ folder: 'Calendar/Entries', name: 'Work 2026-12-16', properties: { Title: 'Offsite', Location: 'Odense', Start: '2026-12-16T08:00', 'Repeat Of': '[[Work]]' } })
		expect(commands[0]).not.toHaveProperty('properties.Repeat')
		expect(commands[1]).toMatchObject({ add: { 'Repeat Pauses': ['2026-12-16'] } })
	})

	test('all of them: Start moves by the same amount, and removing a pause drops that item', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-16', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, startMinutes: 9 * 60, endMinutes: 16 * 60, pauses: [] }, 'all', Z)
		expect(commands).toEqual([
			{
				t: 'set-properties',
				fileId: 'f1',
				set: { Start: '2026-12-01T09:00', End: '2026-12-01T16:00' },
				drop: { 'Repeat Pauses': ['2026-12-03'] },
				expect: { Start: '2026-12-01T08:00', End: '2026-12-01T15:00' }
			}
		])
	})

	test('this and the following: Repeat Until on the old note, the form on the new one', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-15', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, location: 'New office' }, 'following', Z)
		expect(commands[0]).toMatchObject({ t: 'add-note', name: 'Work 2026-12-15', properties: { Start: '2026-12-15T08:00', Location: 'New office', Repeat: 'Every week on Tue, Wed and Thu' } })
		expect(commands[1]).toMatchObject({ set: { 'Repeat Until': '2026-12-14' } })
	})

	test('"this and the following" on the first repetition changes the note itself', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-01', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, color: 'e8710a' }, 'following', Z)
		expect(commands).toEqual([{ t: 'set-properties', fileId: 'f1', set: { Color: 'e8710a' }, expect: { Color: null } }])
	})

	test('this and the following, moved a day later: the new series keeps the engine’s shifted weekdays', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-15', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, startDay: '2026-12-16', endDay: '2026-12-16' }, 'following', Z)
		expect(commands[0]).toMatchObject({ t: 'add-note', properties: { Start: '2026-12-16T08:00', Repeat: 'Every week on Wed, Thu and Fri' } })
		// The old series' end is structural: written without expect, so it can't be refused after the new note exists.
		expect(commands[1]).toMatchObject({ t: 'set-properties', set: { 'Repeat Until': '2026-12-14' } })
		expect(commands[1]).not.toHaveProperty('expect')
	})

	test('this and the following: pause edits from that day on go to the new note, earlier ones stay', () => {
		const entry = entryOf({ ...work, 'Repeat Pauses': ['2026-12-03', '2026-12-24'] })
		const occ = occurrenceOf(entry.event, '2026-12-15', Z)!
		const before = formFromEntry(entry, occ)
		const form = { ...before, location: 'X', pauses: ['2026-12-03', '2026-12-08', '2026-12-30'] }
		const { commands } = planUpdate(entry, occ, before, form, 'following', Z)
		const created = commands[0] as Extract<(typeof commands)[0], { t: 'add-note' }>
		expect(created.properties?.['Repeat Pauses']).toEqual(['2026-12-30'])
		expect(commands[1]).toMatchObject({ add: { 'Repeat Pauses': ['2026-12-08'] } })
	})

	test('only this one, made all day: a change can’t say that, so it is split off', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-16', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, allDay: true }, 'one', Z)
		expect(commands.map((c) => c.t)).toEqual(['add-note', 'set-properties'])
		expect(commands[0]).toMatchObject({ properties: { Start: '2026-12-16' } })
	})

	test('only this one, made 30 hours long: split off rather than wrapped to 6 hours', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-16', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, endDay: '2026-12-17', endMinutes: 14 * 60 }, 'one', Z)
		expect(commands[0]).toMatchObject({ t: 'add-note', properties: { Start: '2026-12-16T08:00', End: '2026-12-17T14:00' } })
	})

	test('only this one, new times plus a removed pause: both are sent', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-16', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, endMinutes: 13 * 60, pauses: [] }, 'one', Z)
		expect(commands).toEqual([{ t: 'set-properties', fileId: 'f1', add: { 'Repeat Changes': ['2026-12-16 08:00-13:00'] }, drop: { 'Repeat Pauses': ['2026-12-03'] } }])
	})

	test('only this one, split off for a new title: a pause removed in the same edit is still sent', () => {
		const entry = entryOf(work)
		const occ = occurrenceOf(entry.event, '2026-12-16', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, title: 'Offsite', pauses: [] }, 'one', Z)
		expect(commands.map((c) => c.t)).toEqual(['add-note', 'set-properties'])
		expect(commands[1]).toMatchObject({ add: { 'Repeat Pauses': ['2026-12-16'] }, drop: { 'Repeat Pauses': ['2026-12-03'] } })
	})

	test('only this one, a weekend-long repetition moved a day: a change entry, not a split', () => {
		const trip = entryOf({ Start: '2026-12-04T18:00', End: '2026-12-06T18:00', Repeat: 'Every week on Fri' }, 'Calendar/Entries/Trip.md')
		const occ = occurrenceOf(trip.event, '2026-12-11', Z)!
		const before = formFromEntry(trip, occ)
		const { commands } = planUpdate(trip, occ, before, { ...before, startDay: '2026-12-12', endDay: '2026-12-14' }, 'one', Z)
		expect(commands).toEqual([{ t: 'set-properties', fileId: 'f1', add: { 'Repeat Changes': ['2026-12-11 moved to 2026-12-12'] } }])
	})

	test('this and the following, set to not repeat: the new note carries neither Repeat nor Until', () => {
		const entry = entryOf({ ...work, 'Repeat Until': '2027-06-30' })
		const occ = occurrenceOf(entry.event, '2026-12-15', Z)!
		const before = formFromEntry(entry, occ)
		const { commands } = planUpdate(entry, occ, before, { ...before, repeat: null, until: null }, 'following', Z)
		const created = commands[0] as Extract<(typeof commands)[0], { t: 'add-note' }>
		expect(created.properties).not.toHaveProperty('Repeat')
		expect(created.properties).not.toHaveProperty('Repeat Until')
	})

	test('an event with a Time Zone opened at an occurrence is saved in its own clock', () => {
		const entry = entryOf({ Start: '2026-12-13T10:00', End: '2026-12-13T11:00', 'Time Zone': 'America/New_York' }, 'Calendar/Entries/Call.md')
		const occ = occurrenceOf(entry.event, '2026-12-13', Z)!
		const before = formFromEntry(entry, occ)
		expect([before.startMinutes, before.endMinutes]).toEqual([16 * 60, 17 * 60])
		const [cmd] = planUpdate(entry, occ, before, { ...before, startMinutes: 17 * 60, endMinutes: 18 * 60 }, 'all', Z).commands
		expect(cmd).toMatchObject({ set: { Start: '2026-12-13T11:00', End: '2026-12-13T12:00' } })
	})
})

describe('small helpers', () => {
	test('a change can carry new times and days, not all-day switches, new spans or a day or more', () => {
		const base = newForm('2026-12-16', 480, { today: '2026-12-11', minutes: 0 })
		expect(changeCanCarry({ ...base, startDay: '2026-12-17', endDay: '2026-12-17' }, base)).toBe(true)
		expect(changeCanCarry({ ...base, endDay: '2026-12-17', endMinutes: 470 }, base)).toBe(true)
		expect(changeCanCarry({ ...base, endDay: '2026-12-17', endMinutes: 480 }, base)).toBe(false)
		expect(changeCanCarry({ ...base, allDay: true }, base)).toBe(false)
		const allDay = { ...base, allDay: true }
		expect(changeCanCarry({ ...allDay, startDay: '2026-12-18', endDay: '2026-12-18' }, allDay)).toBe(true)
		expect(changeCanCarry({ ...allDay, endDay: '2026-12-17' }, allDay)).toBe(false)
	})

	test('a pause item for a day or a range', () => {
		expect(pauseItem('2026-12-21', '2027-01-03')).toBe('2026-12-21 to 2027-01-03')
		expect(pauseItem('2026-12-21', '2026-12-21')).toBe('2026-12-21')
		expect(pauseItem('2026-12-21', '2026-12-01')).toBe('2026-12-21')
	})
})
