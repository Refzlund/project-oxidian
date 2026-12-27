/*
	──────────────────────────────
	      The calendar's seams
	──────────────────────────────
	The calendar feature is built in three parts that meet only here:
	  views/   the three Bases views (month, week/day, schedule)
	  editor/  the event editor, property editors, quick add, reminders, the Calendars note
	  ink/     handwriting on the month view and the Ink notes

	→ KEY: views never write notes themselves. Every change goes through `CalendarHost`,
	  so "only this one / this and the following / all of them" is asked in one place.
	→ The host is set once by `features/calendar/index.ts` while the plugin loads.
*/

import type { App, TFile } from 'obsidian'
import type { CalendarSettings, CalEvent, Day, EditScope, EntrySort, EntryStyle, Field, NewTimes, Occurrence, PropertyNames, PropertyRow, Reminder } from '@oxidian/calendar'

/**
 * An event note the views show: the note, the event read from it, and what a write needs to go back to
 * the properties the note itself uses (see the engine's property-names.ts). Made by `readEntry` (entry.ts).
 */
export interface CalendarEntry {
	file: TFile
	event: CalEvent
	/**
	 * The note's properties with every calendar field under its STANDARD name (`Start`, not the note's
	 * `Start Date`), for the engine's edits, which read and patch standard names only.
	 */
	properties: Record<string, unknown>
	/** The property the note uses for each calendar field it has (`start: 'Start Date'`), as written in it. */
	keys: Partial<Record<Field, string>>
	/**
	 * The property lists the entry was read with: the view's (its overrides over the vault's) when it came
	 * from a view, else the vault's. Writes made for this entry use the same lists, so a field the note
	 * lacks is written where that view would read it.
	 */
	names: PropertyNames
	/**
	 * The note's value of the property it is coloured by (a view's Colour by, else the vault's), as one
	 * string (`colorValue`); null or absent when there is none. Only the views set it.
	 */
	colorValue?: string | null
	/**
	 * Set when the entry repeats only because its VIEW repeats every entry (@oxidian/calendar views/pattern.ts): the rule in
	 * words ("Every year"). Such an entry is read-only in the calendar: its repetitions aren't in its note.
	 */
	pattern?: string
	/** What its view's Style rules do to it (@oxidian/calendar views/style-rules.ts): icons and text before its title, a colour. */
	style?: EntryStyle | null
	/**
	 * The reminders its view's reminder rules give it (@oxidian/calendar views/reminder-rules.ts), in addition to the note's own;
	 * absent or empty for none. Obsidian rings them while it runs, the phone app those of the calendar it shows.
	 */
	ruleReminders?: Reminder[]
	/** The calendar it was brought in from ("Birthdays"), when a view shows another calendar's entries (views/include.ts). */
	from?: string
	/** Its place in its view's Sort (Bases' toolbar), which orders it among entries starting at the same moment; absent without one. */
	sort?: EntrySort
	/** Its view's chosen Properties (Bases' toolbar) it has a value for, shown on its pop-up; absent for none. */
	propertyRows?: PropertyRow[]
}

/** Where the editor should start when making a new event. */
export interface NewEventDraft {
	start: Day
	/** Null for all-day. */
	startMinutes: number | null
	end?: { day: Day; minutes: number | null } | null
	title?: string
	location?: string | null
	repeat?: string | null
	reminders?: string[] | null
	/** The folder the note goes in; the Calendars note's New Events Folder when absent. */
	folder?: string
	/** The property lists the new note is written with (each list's first name); the vault's when absent. */
	names?: PropertyNames
}

/** What the views and the ink feature need from the editor part. */
export interface CalendarHost {
	app: App
	/** The Calendars note's contents, kept current. */
	settings(): CalendarSettings
	/** Calls `fn` whenever the Calendars note changes; returns an unsubscribe function. */
	onSettingsChange(fn: () => void): () => void
	/** The device's IANA zone. */
	zone(): string
	/** Opens the editor to make a new event. */
	newEvent(draft: NewEventDraft): void
	/** Opens the editor on an existing event, at one occurrence. */
	editEvent(entry: CalendarEntry, occurrence: Occurrence): void
	/**
	 * Moves or retimes an occurrence (a drag in a view). Asks "only this one / this and the following /
	 * all of them" for repeating events, applies the result, and offers undo.
	 * @returns false when the person cancelled
	 */
	moveEvent(entry: CalendarEntry, occurrence: Occurrence, to: NewTimes, scope?: EditScope): Promise<boolean>
	/** Deletes one occurrence (repeating) or the note (one-off), with undo. */
	deleteOccurrence(entry: CalendarEntry, occurrence: Occurrence): Promise<void>
	/**
	 * Opens the quick-add box (optionally starting on a day).
	 * @param names - the property lists the new note is written with; the vault's when absent
	 */
	quickAdd(day?: Day, names?: PropertyNames): void
}

let current: CalendarHost | null = null

/** Set by `features/calendar/index.ts` on load, cleared on unload. */
export function setCalendarHost(host: CalendarHost | null): void {
	current = host
}

/** The host; throws if the calendar feature isn't loaded (an invariant, not a user error). */
export function calendarHost(): CalendarHost {
	if (!current) throw new Error('Oxidian calendar: used before the calendar feature loaded')
	return current
}

/**
 * The drawn form of a day's handwriting, from `ink/preview.ts`. Coordinates are day units: the day is
 * 100 wide. `x`, `y`, `width` and `height` are the box to show (the SVG viewBox): the day's own box
 * `0 0 100 <day height>`, grown to take in any stroke that ran past the day's edge. Draw that box scaled
 * EVENLY to fit the cell (contain), never clipped.
 */
export interface InkPreview {
	/** The box's left edge; below 0 when a stroke ran past the day's left edge (0 when missing). */
	x?: number
	/** The box's top edge; below 0 when a stroke ran past the day's top (0 when missing). */
	y?: number
	/** The box's width: 100, or more when strokes ran past the day's sides. */
	width: number
	/** The box's height: the day's height, or more when strokes ran past its top or bottom. */
	height: number
	paths: { d: string; color: string; opacity: number }[]
}
