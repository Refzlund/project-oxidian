import { describe, expect, test } from 'bun:test'
import { colorFor, readCalendarSettings, viewIn } from '@oxidian/calendar'
import type { CalendarSource, CalendarView, NoteItem } from '../native/contract'
import { seedBases, seedPeople } from '../native/mock-seed'
import { entriesOf, occurrencesIn } from './entries'
import { deadlinesByFile } from './deadlines'
import { namesLookup, notesByFile, pinNames, sendPinningUndo, toNoteCommand, type NoteNames } from './note-keys'
import { canChange, findEntry, shownThenFolders, firstLayout, labelOf, newEventNames, readOnlyText, remindersLine, shownChoices, viewEntriesOf, viewWarning } from './views'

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
		// Two nationalities, two flags, in the rules' order (Danish's rule comes first), a space after each.
		expect(byName(entries, 'Greta Vogel').label).toBe('🇩🇰 🇩🇪 Greta Vogel')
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

	test('canChange: false only for an entry its view repeats, the one test the screens and actions ask', () => {
		expect(entries.map((e) => [e.name, canChange(e)])).toEqual([
			['Dentist', true],
			['Karen Holm', false],
			['Piotr Nowak', false],
			['Greta Vogel', false],
			['Somchai Rattana', false],
			['Lea Holm', false]
		])
		expect(entriesOf([dentist], settings).every(canChange)).toBe(true)
	})
})

describe('deadlines cover a folder note the view leaves out', () => {
	const NOW = Date.parse('2026-12-18T12:00:00Z')
	// Due in 3 days, present as a deadline for 2 weeks before: it shows now.
	const taxes: NoteItem = { fileId: 'x1', path: 'Calendar/Taxes.md', properties: { Start: '2026-12-21', Deadline: '2 weeks' } }
	const folders = entriesOf([dentist, taxes], settings)
	const shown = viewEntriesOf(sources([dentist]), settings)

	test('opened through the folder fallback, it keeps its deadline (block, Mark done)', () => {
		expect(deadlinesByFile(shown, NOW, 'Europe/Copenhagen').has('x1')).toBe(false)
		expect(deadlinesByFile(shownThenFolders(shown, folders), NOW, 'Europe/Copenhagen').has('x1')).toBe(true)
	})

	test('a note both lists hold keeps its shown reading; folder mode lists each note once', () => {
		// The view reads its own Deadline-free copy; the folder copy has one: the shown (first) one wins.
		const shownTaxes = viewEntriesOf([{ ...sources([])[0], items: [{ ...taxes, properties: { Start: '2026-12-21' } }] }], settings)
		expect(deadlinesByFile(shownThenFolders(shownTaxes, folders), NOW, 'Europe/Copenhagen').has('x1')).toBe(false)
		expect(shownThenFolders(folders, folders)).toBe(folders)
	})
})

describe('opening a note by its file id (event page, editor)', () => {
	// The Calendar Folders hold the dentist and a gym note; the view shown holds only the dentist (its filter
	// leaves the gym out) and the birthdays.
	const gym: NoteItem = { fileId: 'g1', path: 'Calendar/Gym.md', properties: { Start: '2026-12-21T07:00', Reminders: ['10 minutes before'] } }
	const folders = entriesOf([dentist, gym], settings)
	const shown = viewEntriesOf(sources([dentist]), settings)

	test('a folder note the view leaves out still opens (a reminder or widget names it), read with the vault’s lists', () => {
		const opened = findEntry(shown, folders, 'g1')
		expect(opened?.name).toBe('Gym')
		expect(opened?.source).toBeNull()
		expect(opened && canChange(opened)).toBe(true)
		// Its edits are renamed with the vault's lists, as the store's names cover folder notes too.
		expect(notesByFile([...shown, ...folders]).get('g1')?.keys).toEqual({ start: 'Start', reminders: 'Reminders' })
	})

	test('a note the view shows opens as shown; an unknown id opens nothing', () => {
		expect(findEntry(shown, folders, 'd1')?.source?.view).toBe('Calendar')
		expect(findEntry(shown, folders, people[0].fileId)?.pattern).toBe('Every year')
		expect(findEntry(shown, folders, 'nope')).toBeNull()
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

	const folderSettings = { ...settings, defaultReminders: defaults }

	test('a birthday from outside the folders shows only its view’s rules, never the defaults', () => {
		expect(remindersLine(byName(entries, 'Karen Holm'), null, defaults)).toBe('1 day before at 09:00 (from a rule)')
	})

	test('a brought-in note outside the folders with no rules says None; a folder note shows its own or the defaults', () => {
		const plainView: CalendarSource = { base: 'Trips/Trips.base', view: 'Trips', from: 'Trips', options: { type: 'oxidian-calendar', name: 'Trips' }, items: [{ fileId: 't1', path: 'Trips/Rome.md', properties: { Start: '2027-03-01T10:00' } }] }
		const [rome] = viewEntriesOf([plainView], settings)
		expect(remindersLine(rome, null, defaults)).toBe('None')
		const [dentistEntry] = entriesOf([dentist], folderSettings)
		expect(remindersLine(dentistEntry, dentistEntry.event, defaults)).toBe('Default (10 minutes before)')
	})

	test('a folder note in a view shows the reminders read with the VAULT’s lists, as the phone’s reminders read it', () => {
		// The view reads reminders from `Alerts`; the vault (and so the phone's reminders) from `Reminders`.
		const note: NoteItem = { fileId: 'c1', path: 'Calendar/Call.md', properties: { Start: '2027-01-05T09:00', Reminders: ['1 hour before'], Alerts: ['5 minutes before'] } }
		const alerts: CalendarSource = { base: calendarBase.path, view: 'Calendar', from: null, options: { type: 'oxidian-calendar', name: 'Calendar', 'properties:reminders': ['Alerts'] }, items: [note] }
		const [shown] = viewEntriesOf([alerts], folderSettings)
		const [folder] = entriesOf([note], folderSettings)
		expect(remindersLine(shown, folder.event, defaults)).toBe('1 hour before')
	})
})

describe('an Undo keeps the note’s names from when it was planned', () => {
	test('sent after the birthday left the view, it still writes Date of Birth', () => {
		const entries = viewEntriesOf(sources([dentist]), settings)
		const karen = byName(entries, 'Karen Holm')
		const undo = { t: 'set-properties' as const, fileId: karen.item.fileId, set: { Start: '1962-12-21' } }
		const pinned = pinNames([undo, { t: 'ink', day: '2026-12-21' }], notesByFile(entries))
		expect([...pinned.keys()]).toEqual([karen.item.fileId])
		// Later: the view (and so the names now) no longer has her.
		const now = notesByFile(viewEntriesOf(sources([dentist], []), settings))
		const later = (pin: ReadonlyMap<string, NoteNames> | null) => toNoteCommand(undo, newEventNames(undefined, settings), namesLookup(pin, now)).cmd
		expect(later(pinned)).toEqual({ t: 'set-properties', fileId: karen.item.fileId, set: { 'Date of Birth': '1962-12-21' } })
		// Without the pinned names it would have been passed through in the standard names.
		expect(later(null)).toEqual(undo)
	})

	test('the pinned names win over the names now, for the notes they hold only', () => {
		const pinned = new Map<string, NoteNames>([['a', { keys: { start: 'Date of Birth' }, names: newEventNames(undefined, settings) }]])
		const now = new Map<string, NoteNames>([
			['a', { keys: { start: 'Start' }, names: newEventNames(undefined, settings) }],
			['b', { keys: { start: 'Begin' }, names: newEventNames(undefined, settings) }]
		])
		const lookup = namesLookup(pinned, now)
		expect(lookup('a')?.keys.start).toBe('Date of Birth')
		expect(lookup('b')?.keys.start).toBe('Begin')
		expect(lookup('c')).toBeUndefined()
	})

	test('the Undo’s names are pinned BEFORE the edit is sent, so an edit taking the note out of the view can’t lose them', async () => {
		const entries = viewEntriesOf(sources([dentist]), settings)
		const karen = byName(entries, 'Karen Holm')
		const undo = { t: 'set-properties' as const, fileId: karen.item.fileId, set: { Start: '1962-12-21' } }
		// The store's names: as shown before the send; the send reloads a view that no longer has her.
		let names: ReadonlyMap<string, NoteNames> = notesByFile(entries)
		const { result, undoNames } = await sendPinningUndo(undo, () => names, async () => {
			names = notesByFile(viewEntriesOf(sources([dentist], []), settings))
			return 'sent'
		})
		expect(result).toBe('sent')
		expect(undoNames?.get(karen.item.fileId)?.keys.start).toBe('Date of Birth')
		// No Undo, nothing pinned.
		expect((await sendPinningUndo(null, () => names, async () => 1)).undoNames).toBeNull()
	})
})

describe('the title as drawn', () => {
	test('emoji icons (flags, keycaps) then the text then the title; anything else is an Obsidian icon and left out', () => {
		expect(labelOf('Exam', { icons: ['1️⃣', 'book', '🎓'], prefix: 'Due: ', color: null })).toBe('1️⃣ 🎓 Due: Exam')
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

describe('Bases’ toolbar operations on the phone', () => {
	const at = (id: string, start: string, extra: Record<string, unknown> = {}): NoteItem => ({ fileId: id, path: `Calendar/${id}.md`, properties: { Start: start, ...extra } })
	const plans = (view: Record<string, unknown>, items: NoteItem[], more: Partial<CalendarSource> = {}): CalendarSource => ({ base: 'Calendar/Plans.base', view: 'Plans', from: null, options: { type: 'oxidian-calendar', name: 'Plans', ...view }, items, ...more })

	test('Sort: entries starting at the same moment follow it (Priority high first, none last); other times keep time order', () => {
		const items = [at('a', '2026-12-15T09:00', { Priority: 1 }), at('b', '2026-12-15T09:00', { Priority: 3 }), at('c', '2026-12-15T09:00'), at('d', '2026-12-15T08:00', { Priority: 0 }), at('e', '2026-12-15', { Priority: 1 }), at('f', '2026-12-15', { Priority: 2 })]
		const entries = viewEntriesOf([plans({ sort: [{ property: 'Priority', direction: 'DESC' }] }, items)], settings)
		const day = occurrencesIn(entries, '2026-12-15', '2026-12-15', 'Europe/Copenhagen').map((p) => p.entry.name)
		expect(day).toEqual(['f', 'e', 'd', 'b', 'a', 'c'])
		// Without a Sort, the same moment is by title, as before.
		const plain = viewEntriesOf([plans({}, items)], settings)
		expect(occurrencesIn(plain, '2026-12-15', '2026-12-15', 'Europe/Copenhagen').map((p) => p.entry.name)).toEqual(['e', 'f', 'd', 'a', 'b', 'c'])
	})

	test('Limit: the first notes in the Sort’s order, as Obsidian limits its results; the desktop’s warning says so', () => {
		const items = [at('a', '2026-12-15T09:00', { Priority: 1 }), at('b', '2026-12-16T09:00', { Priority: 3 }), at('c', '2026-12-17T09:00', { Priority: 2 })]
		const shown = plans({ limit: 2, sort: [{ property: 'Priority', direction: 'DESC' }] }, items)
		expect(viewEntriesOf([shown], settings).map((e) => e.name)).toEqual(['b', 'c'])
		const calendar: CalendarView = { pref: 'auto', shown: { base: shown.base, view: shown.view, mode: 'month', weekNumbers: true, days: null, firstHour: 7, weekHeadings: false, sources: [shown] }, choices: [], warnings: [] }
		expect(viewWarning(calendar, settings)).toBe('The limit of 2 results can leave events out.')
		// The base's own filter on the start counts too, in the same words as the desktop.
		const filtered = { ...calendar, shown: { ...calendar.shown!, sources: [{ ...shown, options: { ...shown.options, limit: undefined }, baseFilters: { and: ['Start >= today()'] } }] } }
		expect(viewWarning(filtered, settings)).toBe('The filter "Start >= today()" hides repeating events that started before it.')
		expect(viewWarning(undefined, settings)).toBeNull()
	})

	test('Properties: the chosen ones are rows, named as the base names them; the start, the name and the coloured-by value are left out', () => {
		const items = [at('a', '2026-12-15', { Owner: '[[Ada Lovelace|Ada]]', Team: 'Blue', Room: 4 })]
		const view = { order: ['file.name', 'note.Start', 'note.Owner', 'note.Team', 'Room', 'formula.cost'], colorBy: 'note.Team' }
		const [entry] = viewEntriesOf([plans(view, items, { displayNames: { 'note.Room': 'Meeting room' } })], settings)
		expect(entry.propertyRows).toEqual([
			{ id: 'note.Owner', label: 'Owner', value: 'Ada' },
			{ id: 'note.Room', label: 'Meeting room', value: '4' }
		])
		// Folder mode has no view, so no rows.
		expect(entriesOf(items, settings)[0].propertyRows).toBeUndefined()
	})
})
