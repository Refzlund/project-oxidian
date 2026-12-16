/*
	──────────────────────────────
	   The Schedule sidebar's list
	──────────────────────────────
	What the Schedule sidebar shows, worked out from the vault's event notes: the deadlines present now
	(overdue first, then by due date), then the coming days with their entries, each deadline also on its
	due day with its countdown. Pure: the sidebar (schedule-sidebar.ts) supplies the notes and the clock.
*/

import { addDays, colorOf, expand, presentDeadlines, toInstant, type CalEvent, type Day, type DeadlineState, type Occurrence } from '@oxidian/calendar'
import { compareShown, lastDayOf, type Shown } from './occurrences'

/** An event note, as the reminder service reads them (`ReminderService.notes`). */
export type AgendaNote = CalEvent & { path: string }

/** A present deadline in the Deadlines section. */
export interface AgendaDeadline {
	path: string
	title: string
	/** The note's own colour (its identity colour): the dot and the stripe. */
	color: string
	state: DeadlineState
}

/** One entry on a day. */
export interface AgendaItem {
	/** Unique in the list: the note and the repetition's original day. */
	key: string
	path: string
	title: string
	color: string
	occurrence: Occurrence
	/** Set when this occurrence is a present deadline's due one. */
	deadline: DeadlineState | null
}

/** A day and its entries, in the order a day lists them (all-day first, then by time). */
export interface AgendaDay {
	day: Day
	items: AgendaItem[]
}

/** The whole sidebar list. */
export interface Agenda {
	deadlines: AgendaDeadline[]
	days: AgendaDay[]
}

/**
 * @description The Schedule sidebar's list.
 * @param notes - the vault's event notes
 * @param today - the viewer's day now
 * @param nowMinutes - minutes after midnight now
 * @param zone - the viewer's IANA zone
 * @param dayCount - how many days from today to list
 * @param defaultColor - the Calendars note's default colour, for notes without their own
 * @returns today always (empty or not), then each later day that has something
 */
export function agendaFor(notes: readonly AgendaNote[], today: Day, nowMinutes: number, zone: string, dayCount: number, defaultColor: string): Agenda {
	const now = toInstant(today, nowMinutes, zone)
	const colorOfNote = (note: AgendaNote) => colorOf(note.color, null, defaultColor)
	const titleOf = (note: AgendaNote) => note.title.trim() || '(No title)'

	const present = presentDeadlines(notes.map((note) => ({ item: note, event: note })), now, zone)
	const deadlines = present.map(({ item, state }) => ({ path: item.path, title: titleOf(item), color: colorOfNote(item), state }))
	const dueByPath = new Map(present.map(({ item, state }) => [item.path, state]))

	const last = addDays(today, dayCount - 1)
	const byDay = new Map<Day, AgendaItem[]>()
	for (const note of notes) {
		for (const occurrence of expand(note, today, last, zone)) {
			const due = dueByPath.get(note.path)
			const item: AgendaItem = {
				key: `${note.path}|${occurrence.original}`,
				path: note.path,
				title: titleOf(note),
				color: colorOfNote(note),
				occurrence,
				deadline: due && due.occurrence.original === occurrence.original ? due : null
			}
			// A multi-day entry is listed on each of its days that falls in the range.
			for (let day = occurrence.start < today ? today : occurrence.start; day <= lastDayOf(occurrence) && day <= last; day = addDays(day, 1)) {
				const list = byDay.get(day) ?? []
				list.push(item)
				byDay.set(day, list)
			}
		}
	}

	const days: AgendaDay[] = []
	for (let day = today; day <= last; day = addDays(day, 1)) {
		const items = byDay.get(day)
		if (items || day === today) days.push({ day, items: (items ?? []).sort((a, b) => compareShown(asShown(a), asShown(b))) })
	}
	return { deadlines, days }
}

/** An item in the shape `compareShown` orders, so the sidebar lists a day exactly as the views do. */
const asShown = (item: AgendaItem): Shown => ({ key: item.key, occurrence: item.occurrence, color: item.color, entry: { event: { title: item.title } } }) as unknown as Shown
