import { describe, expect, test } from 'bun:test'
import { colorFor, readCalendarSettings, viewIn } from '@oxidian/calendar'
import type { CalendarSource, CalendarView, NoteItem } from '../native/contract'
import { seedBases, seedPeople } from '../native/mock-seed'
import { entriesOf, occurrencesIn } from './entries'
import { notesByFile, toNoteCommand } from './note-keys'
import { firstLayout, labelOf, newEventNames, readOnlyText, remindersLine, shownChoices, viewEntriesOf } from './views'

const TODAY = '2026-12-18'
const settings = readCalendarSettings({ 'Default Color': '123abc' })
const [calendarBase, familyBase] = seedBases()
const people = seedPeople(TODAY)
const FAMILY_BASE = familyBase.path

const dentist: NoteItem = { fileId: 'd1', path: 'Calendar/Dentist.md', properties: { Start: '2026-12-20T10:00', End: '2026-12-20T11:00' } }

/** The Calendar view's own source, and the Family base's Birthdays brought in, as Kotlin sends them. */
function sources(own: NoteItem[], family: NoteItem[] = people): CalendarSource[] {
	return [
		{ base: calendarBase.path, view: 'Calendar', from: null, options: viewIn(calendarBase.properties, 'Calendar')!, items: own },
		{ base: FAMILY_BASE, view: 'Birthdays', from: 'Family', options: viewIn(familyBase.properties, 'Birthdays')!, items: family }
	]
}

const byName = (entries: ReturnType<typeof viewEntriesOf>, name: string) => entries.find((e) => e.name === name)!

describe('the entries of a calendar view with brought-in birthdays', () => {
	const entries = viewEntriesOf(sources([dentist]), settings)

	test('the view’s own notes first, then the brought-in calendar’s, each marked with where it comes from', () => {
		expect(entries.map((e) => e.name)).toEqual(['Dentist', 'Karen Holm', 'Piotr Nowak', 'Greta Vogel', 'Somchai Rattana', 'Lea Holm'])
		expect(entries[0].source).toEqual({ base: calendarBase.path, view: 'Calendar', from: null })
		expect(entries[1].source).toEqual({ base: FAMILY_BASE, view: 'Birthdays', from: 'Family' })
	})

	test('a title shows the Style rules’ flags; the Obsidian icon id (cake) is left out', () => {
		expect(byName(entries, 'Karen Holm').label).toBe('🇩🇰 Karen Holm')
		// Two nationalities, two flags, in the rules' order (Danish's rule comes first).
		expect(byName(entries, 'Greta Vogel').label).toBe('🇩🇰🇩🇪 Greta Vogel')
		expect(byName(entries, 'Dentist').label).toBe('Dentist')
		expect(byName(entries, 'Greta Vogel').style?.icons).toContain('cake')
	})

	test('a birthday is read from Date of Birth, repeats every year by the view, and stops at a Date of Passing', () => {
		const karen = byName(entries, 'Karen Holm')
		expect(karen.event.start).toBe(people[0].properties['Date of Birth'] as string)
		expect(karen.keys.start).toBe('Date of Birth')
		expect(karen.pattern).toBe('Every year')
		expect(karen.event.rule).not.toBeNull()
		expect(byName(entries, 'Piotr Nowak').event.until).toMatch(/-02-10$/)
		expect(byName(entries, 'Dentist').pattern).toBeNull()
		// This year's birthday shows (Karen's is 3 days from today), the dead person's doesn't.
		const shown = occurrencesIn(entries, TODAY, '2026-12-31', 'Europe/Copenhagen').map((p) => p.entry.name)
		expect(shown).toContain('Karen Holm')
		expect(shown).not.toContain('Piotr Nowak')
	})

	test('colours: the view’s Colour by (Side of Family), named as a person reads it; its reminder rules carried', () => {
		const karen = byName(entries, 'Karen Holm')
		expect(karen.colorByValue).toBe('Mother')
		expect(karen.colorBy).toBe('Side of Family')
		expect(karen.color).toBe(colorFor('Mother'))
		expect(byName(entries, 'Dentist').color).toBe('#123abc')
		expect(karen.ruleReminders).toHaveLength(1)
	})

	test('a note both calendars show is shown once, as the first to show it reads it', () => {
		// Karen is also among the view's own notes (with a Start of her own): the Birthdays copy is dropped.
		const karenOwn: NoteItem = { ...people[0], properties: { ...people[0].properties, Start: '2026-12-25' } }
		const both = viewEntriesOf(sources([dentist, karenOwn]), settings)
		const karens = both.filter((e) => e.name === 'Karen Holm')
		expect(karens).toHaveLength(1)
		expect(karens[0].source?.from).toBeNull()
		expect(karens[0].pattern).toBeNull()
		expect(karens[0].event.start).toBe('2026-12-25')
	})

	test('a birthday is read-only, saying why with the view’s name and the property its start is read from', () => {
		expect(readOnlyText(byName(entries, 'Karen Holm'))).toBe('Repeats every year in Birthdays. Open the note to change Date of Birth.')
		expect(readOnlyText(byName(entries, 'Dentist'))).toBeNull()
		// A note repeating by itself is no pattern entry, even in a view that repeats every entry.
		const own = viewEntriesOf(sources([], [{ fileId: 'r', path: `${FAMILY_BASE.replace(/[^/]+$/, '')}Ann.md`, properties: { 'Date of Birth': '1990-05-01', Repeat: 'every month' } }]), settings)
		expect(readOnlyText(own[0])).toBeNull()
		// Folder mode has no read-only entries.
		expect(entriesOf([dentist], settings).map(readOnlyText)).toEqual([null])
	})
})

describe('writing a view’s entries back (per-note lists)', () => {
	const entries = viewEntriesOf(sources([dentist]), settings)
	const notes = notesByFile(entries)
	const calendar: CalendarView = { pref: 'auto', shown: { base: calendarBase.path, view: 'Calendar', mode: 'month', weekNumbers: true, days: null, firstHour: 7, weekHeadings: false, sources: sources([dentist]) }, choices: [], warnings: [] }
	const inNote = (cmd: Parameters<typeof toNoteCommand>[0]) => toNoteCommand(cmd, newEventNames(calendar, settings), (id) => notes.get(id)).cmd

	test('an edit of a birthday’s start writes Date of Birth, guarded by its value there', () => {
		const karen = byName(entries, 'Karen Holm')
		const cmd = inNote({ t: 'set-properties', fileId: karen.item.fileId, set: { Start: '1962-12-22' }, expect: { Start: karen.item.properties.Start as string } })
		expect(cmd).toEqual({ t: 'set-properties', fileId: karen.item.fileId, set: { 'Date of Birth': '1962-12-22' }, expect: { 'Date of Birth': people[0].properties['Date of Birth'] } })
	})

	test('a field the note doesn’t have yet goes to ITS view’s first name, not the shown view’s', () => {
		// A brought-in Trips view reads the place from `Destination`; the shown Calendar view from `Location`.
		const trips: CalendarSource = { base: 'Trips/Trips.base', view: 'Trips', from: 'Trips', options: { type: 'oxidian-calendar', name: 'Trips', 'properties:location': ['Destination'] }, items: [{ fileId: 't1', path: 'Trips/Rome.md', properties: { Start: '2027-03-01' } }] }
		const shown = viewEntriesOf([...sources([dentist]), trips], settings)
		const cmd = toNoteCommand({ t: 'set-properties', fileId: 't1', set: { Location: 'Rome' } }, newEventNames(calendar, settings), (id) => notesByFile(shown).get(id)).cmd
		expect(cmd).toEqual({ t: 'set-properties', fileId: 't1', set: { Destination: 'Rome' } })
	})

	test('the view’s own notes keep the vault’s names, and a new event takes the shown view’s', () => {
		expect(inNote({ t: 'set-properties', fileId: 'd1', set: { Start: '2026-12-21T10:00' } })).toEqual({ t: 'set-properties', fileId: 'd1', set: { Start: '2026-12-21T10:00' } })
		expect(inNote({ t: 'add-note', folder: 'Calendar', title: 'New', properties: { Start: '2026-12-22' } })).toEqual({ t: 'add-note', folder: 'Calendar', title: 'New', properties: { Start: '2026-12-22' } })
	})

	test('a shown view with its own start list makes new events use it', () => {
		const birthdays: CalendarView = { ...calendar, shown: { ...calendar.shown!, sources: sources([]).slice(1) } }
		const cmd = toNoteCommand({ t: 'add-note', folder: 'People', title: 'Ann', properties: { Start: '1990-05-01' } }, newEventNames(birthdays, settings), () => undefined).cmd
		expect(cmd).toEqual({ t: 'add-note', folder: 'People', title: 'Ann', properties: { 'Date of Birth': '1990-05-01' } })
		expect(newEventNames(undefined, settings).start[0]).toBe('Start')
	})
})

describe('the event page’s reminders line (as the desktop’s pop-up words it)', () => {
	const defaults = readCalendarSettings({ 'Default Reminders': '10 minutes before', 'Default All-Day Reminders': 'On the day at 08:00' }).defaultReminders
	const entries = viewEntriesOf(sources([dentist]), settings)

	test('a birthday rings only its view’s rules, never the defaults', () => {
		expect(remindersLine(byName(entries, 'Karen Holm'), false, defaults)).toBe('1 day before at 09:00 (from a rule)')
		// Even when the person's note sits in the Calendar Folders: only the view repeats it.
		expect(remindersLine(byName(entries, 'Karen Holm'), true, defaults)).toBe('1 day before at 09:00 (from a rule)')
	})

	test('a brought-in note outside the folders with no rules says None; inside them its own reminders show', () => {
		const plainView: CalendarSource = { base: 'Trips/Trips.base', view: 'Trips', from: 'Trips', options: { type: 'oxidian-calendar', name: 'Trips' }, items: [{ fileId: 't1', path: 'Trips/Rome.md', properties: { Start: '2027-03-01T10:00' } }] }
		const [rome] = viewEntriesOf([plainView], settings)
		expect(remindersLine(rome, false, defaults)).toBe('None')
		expect(remindersLine(rome, true, defaults)).toBe('Default (10 minutes before)')
		const [dentistEntry] = entriesOf([dentist], settings)
		expect(remindersLine(dentistEntry, true, defaults)).toBe('Default (10 minutes before)')
	})
})

describe('the title as drawn', () => {
	test('emoji icons (flags, keycaps) then the text then the title; anything else is an Obsidian icon and left out', () => {
		expect(labelOf('Exam', { icons: ['1️⃣', 'book', '🎓'], prefix: 'Due: ', color: null })).toBe('1️⃣🎓 Due: Exam')
		expect(labelOf('Exam', { icons: ['book'], prefix: '', color: null })).toBe('Exam')
		expect(labelOf('Exam', null)).toBe('Exam')
	})
})

describe('the layout a view opens on', () => {
	test('Day is one day of the week layout; Week takes the view’s days, else keeps the phone’s', () => {
		expect(firstLayout('day', null)).toEqual({ view: 'week', span: 1 })
		expect(firstLayout('week', 5)).toEqual({ view: 'week', span: 5 })
		expect(firstLayout('week', null)).toEqual({ view: 'week', span: null })
		expect(firstLayout('month', 7)).toEqual({ view: 'month', span: null })
		expect(firstLayout('schedule', null)).toEqual({ view: 'schedule', span: null })
	})
})

describe('the picker: Calendar shown on this phone', () => {
	const choices = [
		{ base: 'Calendar/Calendar.base', view: 'Calendar', mode: 'month' as const, hasReminderRules: false },
		{ base: FAMILY_BASE, view: 'Birthdays', mode: 'month' as const, hasReminderRules: true }
	]
	const view = (pref: CalendarView['pref'], shown: CalendarView['shown'] = null): CalendarView => ({ pref, shown, choices, warnings: [] })

	test('Auto names what it shows, then every event note, then each view as Base › View', () => {
		const auto = shownChoices(view('auto', { base: 'Calendar/Calendar.base', view: 'Calendar', mode: 'month', weekNumbers: true, days: null, firstHour: 7, weekHeadings: false, sources: [] }))
		expect(auto.map((c) => c.label)).toEqual(['Auto — Calendar › Calendar', 'Every event note', 'Calendar › Calendar', 'Family › Birthdays'])
		expect(auto.filter((c) => c.selected).map((c) => c.value)).toEqual(['auto'])
		expect(auto[3].value).toEqual({ base: FAMILY_BASE, view: 'Birthdays' })
	})

	test('the chosen view is the one ticked; Auto still says what it would show', () => {
		const chosen = shownChoices(view({ base: FAMILY_BASE, view: 'Birthdays' }))
		expect(chosen.filter((c) => c.selected).map((c) => c.label)).toEqual(['Family › Birthdays'])
		expect(chosen[0].label).toBe('Auto — Calendar › Calendar')
		expect(shownChoices(view('folders')).filter((c) => c.selected).map((c) => c.value)).toEqual(['folders'])
	})

	test('Auto with nothing to show says every event note; a chosen view the phone no longer sees stays listed', () => {
		expect(shownChoices({ pref: 'auto', shown: null, choices: [], warnings: [] })[0].label).toBe('Auto — Every event note')
		const gone = shownChoices(view({ base: 'Old/Old.base', view: 'Gone' }))
		expect(gone.at(-1)).toMatchObject({ label: 'Old › Gone', selected: true, detail: 'The phone can’t see this view now.' })
		expect(shownChoices(undefined).map((c) => c.value)).toEqual(['auto', 'folders'])
	})
})
