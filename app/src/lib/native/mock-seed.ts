/*
	──────────────────────────────
	   The mock vault's contents
	──────────────────────────────
	Realistic notes for running the app in a desktop browser: a repeating Tue–Thu work event
	with a pause and a change, yearly all-day holidays, a multi-day trip, a Time Zone call, two
	deadlines (one overdue), a linked location, overlapping events, a handwriting note and two
	Note-widget lists. Two bases: the calendar the phone shows brings in a family's Birthdays view
	(flags by nationality, one person who has passed away).

	→ Dates are relative to today, so every screenshot has something to show.
*/

import { addDays, mondayOf, parts, type Day } from '@oxidian/calendar'
import { emptyDrawing, inkPoint, newInkNote, type InkPoint } from '@oxidian/drawing'
import { formatCoordinates } from '../geo/places'
import { strokeFrom } from '../ink/stroke'
import type { NoteItem } from './contract'

/** A short random id, as the server's file ids look. */
export const mockId = () => Math.random().toString(36).slice(2, 12)

/** The points of an arc (or a whole circle) around (cx, cy), in day units. */
function arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number, steps = 24): InkPoint[] {
	return Array.from({ length: steps + 1 }, (_, i) => {
		const a = from + ((to - from) * i) / steps
		return inkPoint(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, 0.45 + 0.1 * Math.sin(i))
	})
}

/** A day's handwriting: a smiley and an underline, drawn in a day of `[100, 80]`. */
function scribbleNote(day: Day): string {
	const pen = { size: 2.2, stroke: 'blue', pressure: true }
	const strokes = [
		strokeFrom(arc(50, 36, 22, 22, 0, Math.PI * 2), pen),
		strokeFrom(arc(42, 30, 1.5, 1.5, 0, Math.PI * 2, 8), pen),
		strokeFrom(arc(58, 30, 1.5, 1.5, 0, Math.PI * 2, 8), pen),
		strokeFrom(arc(50, 38, 11, 8, 0.2, Math.PI - 0.2), pen),
		strokeFrom([inkPoint(18, 70, 0.4), inkPoint(50, 67, 0.6), inkPoint(84, 71, 0.4)], { ...pen, stroke: 'red' })
	]
	return newInkNote(day, { day: [100, 80], strokes, drawing: emptyDrawing() })
}

/**
 * The Calendars note's properties (colours written without '#'). Events are coloured by their `Calendar`
 * property, which is ordinary metadata: there are no named calendars.
 */
export const seedCalendars = (): Record<string, unknown> => ({
	'Default Reminders': ['10 minutes before'],
	'Default All-Day Reminders': ['On the day at 08:00'],
	'Default Color': '4f6bed',
	'Color By': 'Calendar',
	'Calendar Folders': ['Calendar'],
	'New Events Folder': 'Calendar/Entries',
	'Ink Folder': 'Calendar/Ink'
})

/** A note item at `Calendar/Entries/<name>.md`. */
const entry = (name: string, properties: Record<string, unknown>, extra: Partial<NoteItem> = {}): NoteItem => ({
	fileId: mockId(),
	path: `Calendar/Entries/${name}.md`,
	properties,
	...extra
})

/**
 * @description The calendar notes of the mock vault, dated around `today`.
 * @param today - the phone's current day
 */
export function seedEvents(today: Day): NoteItem[] {
	const { y } = parts(today)
	const monday = mondayOf(today)
	const tuesday = addDays(monday, 1)
	const wednesday = addDays(monday, 2)
	const nextWednesday = addDays(wednesday, 7)
	const at = (day: Day, time: string) => `${day}T${time}`
	return [
		entry('Work', {
			Start: at(addDays(tuesday, -28), '08:00'),
			End: at(addDays(tuesday, -28), '15:00'),
			Repeat: 'Every week on Tue, Wed and Thu',
			'Repeat Pauses': [nextWednesday, `${addDays(monday, 21)} to ${addDays(monday, 27)}`],
			'Repeat Changes': [`${wednesday} 08:00-13:00`],
			Reminders: ['15 minutes before'],
			Location: 'Stationsvej 11, 5492 Vissenbjerg, Denmark',
			'Location Coordinates': formatCoordinates({ lat: 55.3848, lng: 10.1373 }, 'Stationsvej 11, 5492 Vissenbjerg, Denmark'),
			Calendar: 'Work'
		}, {
			text: '---\nStart: …\n---\n## Today\n- [x] Check the **night** report\n- [ ] Order coffee beans\n- Call *Basia* about [[Holiday plans|the holidays]]\n\n> Keys are in the blue box.\n'
		}),
		entry('Juleaften', { Start: `${y}-12-24`, Repeat: 'Every year', Calendar: 'Holidays' }),
		entry('Nytårsaften', { Start: `${y}-12-31`, Repeat: 'Every year', Calendar: 'Holidays' }),
		entry('Ski trip', { Start: addDays(today, 18), End: addDays(today, 22), Calendar: 'Main', Location: 'Trysil, Norway' }),
		entry('Mum’s birthday', { Start: addDays(today, 5), Repeat: 'Every year', Calendar: 'Birthdays' }),
		entry('Gym', { Start: at(addDays(monday, -7), '18:00'), End: at(addDays(monday, -7), '19:15'), Repeat: 'Every week on Mon and Thu', Calendar: 'Main' }),
		entry('Lunch w Oliver', { Start: at(today, '12:00'), End: at(today, '13:00'), Title: 'Lunch w/ Oliver', Location: '[[Café Ny]]' }, {
			linkedLocation: { address: 'Østergade 11G, 5492 Vissenbjerg, Denmark', coordinates: { lat: 55.3871, lng: 10.129 } }
		}),
		entry('Design review', { Start: at(today, '12:30'), End: at(today, '14:00'), Calendar: 'Work' }),
		entry('Dentist', { Start: at(addDays(today, 3), '14:30'), End: at(addDays(today, 3), '15:00'), Reminders: ['1 day before', '1 hour before'] }),
		entry('Call with New York', { Start: at(addDays(today, 2), '10:00'), End: at(addDays(today, 2), '11:00'), 'Time Zone': 'America/New_York', Calendar: 'Work' }),
		entry('Event 2026-01-01 19.24', { Start: at(addDays(today, 1), '19:30'), Title: '' }),
		// Deadlines: one overdue (a one-day entry, so it stays until it's marked done) and one coming up.
		entry('Tax return', { Start: addDays(today, -2), Deadline: 7, Calendar: 'Main' }, { text: '---\nStart: …\n---\n- [x] Collect the receipts\n- [ ] Fill in the form\n- [ ] Send it\n' }),
		entry('Grant report', { Start: at(addDays(today, 4), '12:00'), End: at(addDays(today, 4), '13:00'), Deadline: '2 weeks', Calendar: 'Work' }),
		{
			fileId: mockId(),
			path: `Calendar/Ink/${today}.md`,
			properties: { Start: today, Ink: true, 'oxidian-drawing': true },
			text: scribbleNote(today)
		}
	]
}

/** Notes that aren't events, for the mock's Note widgets (its picker finds these and every other note). */
export function seedNotes(): NoteItem[] {
	return [
		{ fileId: 'groceries', path: 'Lists/Groceries.md', properties: {}, text: '# Groceries\n- [ ] Milk\n- [x] Rye bread\n- [ ] Apples\n- Coffee (the good one)\n' },
		{ fileId: 'packing', path: 'Lists/Packing for the ski trip.md', properties: {}, text: '## Clothes\n- [ ] Gloves\n- [ ] Goggles\n\n## Other\n1. [ ] Passport\n2. [ ] Charger\n' },
		{ fileId: 'ideas', path: 'Lists/Ideas.md', properties: {}, text: 'Things to try:\n\n- A **bigger** desk\n- `ripgrep` aliases\n' }
	]
}

/** Where the mock's family notes live (outside the Calendar Folders: only the Birthdays view shows them). */
const FAMILY = 'Info/People/Individuals/Family'

/** The year-dropped `MM-DD` of a day, put in another year: a birthday that falls `offset` days from `today`. */
function bornOn(today: Day, offset: number, year: number): Day {
	// A 29 February birthday in a year without one would be no date at all.
	return `${year}${addDays(today, offset).slice(4)}`.replace(/-02-29$/, '-02-28')
}

/**
 * @description The mock vault's bases, as the server sends a base (its YAML as JSON, `filters` and `views`):
 * `Calendar/Calendar.base` (the calendar the phone shows on `auto`, bringing in the family's birthdays) and the
 * family base whose Birthdays view repeats every person yearly from their `Date of Birth`, flagged by
 * `Nationality`, stopped at a `Date of Passing`, with a reminder rule.
 * → NOTE: the `cake` icon is an Obsidian (Lucide) icon id, which the phone leaves out of a title.
 */
export function seedBases(): NoteItem[] {
	const flag = (nationality: string, icon: string) => ({ match: 'all', conditions: [{ property: 'note.Nationality', operator: 'is', value: nationality }], icons: [icon], prefix: '', color: '' })
	return [
		{
			fileId: 'calendar-base',
			path: 'Calendar/Calendar.base',
			properties: {
				filters: { and: ['file.inFolder("Calendar")'] },
				views: [
					{ type: 'oxidian-calendar', name: 'Calendar', mode: 'month', bringIn: [`${FAMILY}/Family.base#Birthdays`] },
					{ type: 'table', name: 'All entries' }
				]
			}
		},
		{
			fileId: 'family-base',
			path: `${FAMILY}/Family.base`,
			properties: {
				filters: { and: [`file.inFolder("${FAMILY}")`] },
				// The base's own name for a property, as Obsidian saves a renamed column.
				properties: { 'note.Nationality': { displayName: 'Nationalities' } },
				views: [
					{ type: 'table', name: 'Overview' },
					{
						type: 'oxidian-calendar-month',
						name: 'Birthdays',
						'properties:start': ['Date of Birth'],
						// Properties picked in the view's toolbar: the event page shows them (Side of Family has its colour row).
						order: ['file.name', 'note.Date of Birth', 'note.Nationality', 'note.Side of Family', 'file.folder'],
						repeatAll: 'Every year',
						repeatUntil: 'note.Date of Passing',
						colorBy: 'note.Side of Family',
						entryStyles: [
							flag('Danish', '🇩🇰'),
							flag('Polish', '🇵🇱'),
							flag('German', '🇩🇪'),
							flag('Thai', '🇹🇭'),
							{ match: 'all', conditions: [], icons: ['cake'], prefix: '', color: '' }
						],
						entryReminders: [{ match: 'all', conditions: [], reminders: ['1 day before at 09:00'] }]
					}
				]
			}
		}
	]
}

/**
 * @description The mock family (made-up people), birthdays around `today`: two nationalities on one person
 * (two flags), and one who has passed away (no birthdays after their `Date of Passing`).
 * @param today - the phone's current day
 */
export function seedPeople(today: Day): NoteItem[] {
	const { y } = parts(today)
	const person = (name: string, properties: Record<string, unknown>): NoteItem => ({ fileId: mockId(), path: `${FAMILY}/${name}.md`, properties })
	return [
		person('Karen Holm', { 'Date of Birth': bornOn(today, 3, y - 64), Nationality: 'Danish', 'Side of Family': 'Mother' }),
		person('Piotr Nowak', { 'Date of Birth': bornOn(today, 9, y - 81), 'Date of Passing': `${y - 6}-02-10`, Nationality: 'Polish', 'Side of Family': 'Father' }),
		person('Greta Vogel', { 'Date of Birth': bornOn(today, 12, y - 37), Nationality: ['German', 'Danish'], 'Side of Family': 'Mother' }),
		person('Somchai Rattana', { 'Date of Birth': bornOn(today, -4, y - 29), Nationality: 'Thai', 'Side of Family': 'Partner' }),
		person('Lea Holm', { 'Date of Birth': bornOn(today, 20, y - 8), Nationality: 'Danish', 'Side of Family': 'Mother' })
	]
}
