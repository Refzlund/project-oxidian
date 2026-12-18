import { describe, expect, test } from 'bun:test'
import { deleteOccurrence, propertyNames, readCalendarSettings } from '@oxidian/calendar'
import type { Command, NoteItem } from '../native/contract'
import { keepTheirs } from './conflict'
import { formFromEntry, newForm, planCreate, planUpdate } from './edit'
import { entriesOf } from './entries'
import { notesByFile, toNoteCommand } from './note-keys'

const Z = 'Europe/Copenhagen'

/** A vault whose notes keep their start in `Start Date`, their place in `Place`, and repeat in `Recurrence`. */
const settings = readCalendarSettings({
	'Property Names': ['Start: Start Date, Start', 'Location: Place', 'Repeat: Recurrence', 'Repeat Pauses: Skips'],
	'New Events Folder': 'Calendar/New'
})
const names = propertyNames(settings.propertyNames)

const dentist: NoteItem = {
	fileId: 'd1',
	path: 'Calendar/Dentist.md',
	properties: { 'Start Date': '2026-12-11T10:00', End: '2026-12-11T11:00', Place: 'Old street', 'Place Coordinates': '1, 2 #00000000', tags: ['x'] }
}
/** A note written before the lists: standard names, which stay readable. */
const gym: NoteItem = { fileId: 'g1', path: 'Calendar/Gym.md', properties: { Start: '2026-12-01T07:00', End: '2026-12-01T08:00', Repeat: 'every week on Tuesday', 'Repeat Pauses': ['2026-12-08'] } }
const calendarsNote: NoteItem = { fileId: 'cal', path: 'Calendar/Calendars.md', properties: { Calendars: ['Main, 4f6bed'] } }

const notes = notesByFile(entriesOf([dentist, gym, calendarsNote], settings))
/** The command renamed the way `AppState` sends it. */
const inNote = (cmd: Command) => toNoteCommand(cmd, names, (fileId) => notes.get(fileId))

describe('reading notes through the lists', () => {
	test('an entry reads its fields from the listed names, under the standard names, and keeps the note own keys', () => {
		const [entry] = entriesOf([dentist], settings)
		expect(entry.event).toMatchObject({ start: '2026-12-11', startMinutes: 600, length: 60, location: 'Old street' })
		expect(entry.item.properties).toEqual({ Start: '2026-12-11T10:00', End: '2026-12-11T11:00', Location: 'Old street', 'Location Coordinates': '1, 2 #00000000', tags: ['x'] })
		expect(entry.keys).toEqual({ start: 'Start Date', end: 'End', location: 'Place' })
		expect(formFromEntry(entry, null, Z)).toMatchObject({ location: 'Old street', coordinates: '1, 2 #00000000', startMinutes: 600 })
	})

	test('a note in the standard names still reads (the standard name is the last fallback)', () => {
		const [entry] = entriesOf([gym], settings)
		expect(entry.event.rule).not.toBeNull()
		expect(entry.keys).toMatchObject({ start: 'Start', repeat: 'Repeat', pauses: 'Repeat Pauses' })
	})

	test('only calendar notes get keys: the Calendars note is not one', () => {
		expect([...notes.keys()]).toEqual(['d1', 'g1'])
	})
})

describe('writing through the lists (the one chokepoint)', () => {
	test('an edit goes to the keys the note uses, the expect guard included, and a field it lacks to the first listed name', () => {
		const [entry] = entriesOf([dentist], settings)
		const before = formFromEntry(entry, null, Z)
		const plan = planUpdate(entry, null, before, { ...before, startMinutes: 660, endMinutes: 720, location: 'New street', coordinates: null, repeat: 'every day' }, 'all')
		expect(plan.commands).toHaveLength(1)
		expect(inNote(plan.commands[0]).cmd).toEqual({
			t: 'set-properties',
			fileId: 'd1',
			set: { Place: 'New street', Recurrence: 'every day', 'Start Date': '2026-12-11T11:00', End: '2026-12-11T12:00' },
			remove: ['Place Coordinates', 'Location Coordinates'],
			expect: { Place: 'Old street', 'Place Coordinates': '1, 2 #00000000', Recurrence: null, 'Start Date': '2026-12-11T10:00', End: '2026-12-11T11:00' }
		})
	})

	test('list item edits (a deleted repetition and its undo) go to the note own list', () => {
		const [entry] = entriesOf([gym], settings)
		const result = deleteOccurrence(entry.item.properties, { original: '2026-12-15' } as never)
		const cmd: Command = { t: 'set-properties', fileId: 'g1', add: result.patch.add }
		// Gym already keeps its pauses in `Repeat Pauses`, so they stay there rather than moving to `Skips`.
		expect(inNote(cmd).cmd).toEqual({ t: 'set-properties', fileId: 'g1', add: { 'Repeat Pauses': ['2026-12-15'] } })
	})

	test('a new event is written in the lists first names, the coordinates following the place', () => {
		const form = { ...newForm('2026-12-24', 600, { today: '2026-12-11', minutes: 0 }), title: 'Party', location: 'Home', coordinates: '1, 2 #abcdef01', repeat: 'every year' }
		const [cmd] = planCreate(form, settings).commands
		expect(inNote(cmd).cmd).toEqual({
			t: 'add-note',
			folder: 'Calendar/New',
			title: 'Party',
			properties: { 'Start Date': '2026-12-24T10:00', End: '2026-12-24T11:00', Recurrence: 'every year', Place: 'Home', 'Place Coordinates': '1, 2 #abcdef01' }
		})
	})

	test('commands that are not about a calendar note pass through untouched', () => {
		const settingsEdit: Command = { t: 'set-properties', fileId: 'cal', set: { Calendars: ['Main, 4f6bed'] }, expect: { Calendars: ['Main'] } }
		const plainNote: Command = { t: 'add-note', folder: 'Lists', title: 'Shopping', properties: { Location: 'Shop' } }
		const ink: Command = { t: 'ink', day: '2026-12-11', add: [] }
		const unknown: Command = { t: 'set-properties', fileId: 'not-in-snapshot', set: { Start: '2026-12-11' } }
		for (const cmd of [settingsEdit, plainNote, ink, unknown]) expect(inNote(cmd).cmd).toBe(cmd)
	})

	test('a changed refusal comes back in the standard names, so keeping theirs drops the right properties', () => {
		const sent: Command = { t: 'set-properties', fileId: 'd1', set: { Start: '2026-12-11T11:00', Location: 'New' }, expect: { Start: '2026-12-11T10:00', Location: 'Old street' } }
		const renamed = inNote(sent)
		// The server names what changed as the command did: the note's own keys (any capitals).
		const answer = renamed.result({ ok: false, error: 'changed', current: { 'start date': '2026-12-11T09:00' } })
		expect(answer).toEqual({ ok: false, error: 'changed', current: { Start: '2026-12-11T09:00' } })
		if (answer.ok || !('current' in answer)) throw new Error('expected a changed refusal')
		const retry = keepTheirs(sent as Extract<Command, { t: 'set-properties' }>, Object.keys(answer.current))
		expect(retry).toEqual({ t: 'set-properties', fileId: 'd1', set: { Location: 'New' }, expect: { Location: 'Old street' } })
		expect(renamed.result({ ok: true, queued: false })).toEqual({ ok: true, queued: false })
	})
})

describe('removing a field clears every name it is read from (as in Obsidian)', () => {
	const tripNames = propertyNames({ end: ['End Date'] })
	const trip = { 'Start Date': '2027-03-01', 'End Date': '2027-03-04', End: '2027-03-02' }
	const keysOf = () => ({ keys: { start: 'Start Date', end: 'End Date' }, names: tripNames })

	test('remove: End reaches End Date AND End, so the lower name never becomes the end', () => {
		const { cmd } = toNoteCommand({ t: 'set-properties', fileId: 't', remove: ['End'] }, tripNames, keysOf)
		expect(cmd).toEqual({ t: 'set-properties', fileId: 't', remove: ['End Date', 'End'] })
		// Applied to the note, nothing of the end is left.
		const left = Object.fromEntries(Object.entries(trip).filter(([k]) => !(cmd as { remove: string[] }).remove.includes(k)))
		expect(left).toEqual({ 'Start Date': '2027-03-01' })
	})

	test('set to null removes the other names too; a name the command writes is never removed', () => {
		const { cmd } = toNoteCommand({ t: 'set-properties', fileId: 't', set: { End: null, Start: '2027-03-02' } }, tripNames, keysOf)
		expect(cmd).toEqual({ t: 'set-properties', fileId: 't', set: { 'End Date': null, 'Start Date': '2027-03-02' }, remove: ['End Date', 'End'] })
	})
})
