/*
	──────────────────────────────
	   Notes → what the views draw
	──────────────────────────────
	Reads the snapshot's notes with the engine (`readEvent`, `expand`, `colorOf`) and places
	their occurrences on days. Pure: the store derives these, the views only draw them.

	→ KEY: an entry's `item.properties` are under the STANDARD names (`readNote`, through the vault's
	  `Property Names`), so every reader keeps reading `PROP.x`; `keys` holds the note's own names, and
	  writes are renamed back on the way out (`note-keys.ts`).
	→ Ink notes (`Ink: true`) are never event lines: they're drawn inside their day (`inkDays`).
*/

import { addDays, colorOf, colorValue, expand, prop, propertyNames, readEvent, type CalEvent, type CalendarSettings, type Day, type Occurrence } from '@oxidian/calendar'
import { parseInkDay, type InkDay } from '@oxidian/drawing'
import type { NoteItem } from '../native/contract'
import { readNote, type NoteKeys } from './note-keys'

/** One event note, read. */
export interface Entry {
	/** The note, its properties under the standard names (see the file header). */
	item: NoteItem
	/** The note's own key for each calendar field it has, as written in the note. */
	keys: NoteKeys
	/** The note's name (file name without `.md`). */
	name: string
	event: CalEvent
	/**
	 * The colour it's drawn in (`colorOf`): its own `Color`, else its value of the Calendars note's
	 * `Color By`, else the note's `Default Color`.
	 */
	color: string
	/** The note's value of the Calendars note's `Color By` (`colorValue`); null when it has none or none is set. */
	colorByValue: string | null
}

/** One occurrence of an entry. */
export interface Placed {
	entry: Entry
	occ: Occurrence
}

/** A note's name from its path. */
export const noteNameOf = (path: string) => path.replace(/^.*\//, '').replace(/\.md$/i, '')

/**
 * @description Reads every calendar note of the snapshot.
 * @param items - the snapshot's calendar notes
 * @param settings - the Calendars note, read (its `Property Names` decide which properties are read, and its
 *   colour settings each entry's colour)
 * @returns events (Ink notes included, flagged by `event.ink`), in snapshot order
 */
export function entriesOf(items: readonly NoteItem[], settings: CalendarSettings): Entry[] {
	const names = propertyNames(settings.propertyNames)
	const out: Entry[] = []
	for (const raw of items) {
		const { item, keys } = readNote(raw, names)
		const name = noteNameOf(item.path)
		const event = readEvent(item.properties, name)
		if (!event) continue
		// The property coloured by is looked up as the note writes it, like any property that isn't a calendar field.
		const colorByValue = settings.colorBy ? colorValue(prop(raw.properties, settings.colorBy)) : null
		out.push({ item, keys, name, event, color: colorOf(event.color, colorByValue, settings.defaultColor), colorByValue })
	}
	return out
}

/** Sort order inside a day: all-day first (longest first), then by start time, then title. */
export function comparePlaced(a: Placed, b: Placed): number {
	if (a.occ.allDay !== b.occ.allDay) return a.occ.allDay ? -1 : 1
	if (a.occ.allDay && a.occ.end !== b.occ.end) return a.occ.end > b.occ.end ? -1 : 1
	if (a.occ.start !== b.occ.start) return a.occ.start < b.occ.start ? -1 : 1
	const time = (a.occ.startMinutes ?? 0) - (b.occ.startMinutes ?? 0)
	return time || a.entry.event.title.localeCompare(b.entry.event.title)
}

/**
 * @description Every occurrence of the (non-Ink) entries touching the days `from`–`to`.
 * @param zone - the phone's IANA zone (for events with a `Time Zone`)
 */
export function occurrencesIn(entries: readonly Entry[], from: Day, to: Day, zone: string): Placed[] {
	const out: Placed[] = []
	for (const entry of entries) {
		if (entry.event.ink) continue
		for (const occ of expand(entry.event, from, to, zone)) out.push({ entry, occ })
	}
	return out.sort(comparePlaced)
}

/** True when an occurrence covers `day` (a timed one ending exactly at midnight doesn't reach that day). */
export function touchesDay(occ: Occurrence, day: Day): boolean {
	if (occ.allDay) return occ.start <= day && occ.end >= day
	if (occ.start > day || occ.end < day) return false
	return !(occ.end === day && occ.endMinutes === 0 && occ.start !== day)
}

/**
 * @description Occurrences bucketed by every day they cover, in `comparePlaced` order.
 * @returns a map with an entry (maybe empty) for every day `from`–`to`
 */
export function byDay(placed: readonly Placed[], from: Day, to: Day): Map<Day, Placed[]> {
	const out = new Map<Day, Placed[]>()
	for (let d = from; d <= to; d = addDays(d, 1)) out.set(d, [])
	for (const p of placed) {
		const first = p.occ.start < from ? from : p.occ.start
		const last = p.occ.end > to ? to : p.occ.end
		for (let d = first; d <= last; d = addDays(d, 1)) if (touchesDay(p.occ, d)) out.get(d)?.push(p)
	}
	return out
}

/** One day's handwriting, read from its Ink note. */
export interface InkOnDay {
	entry: Entry
	ink: InkDay
}

/** Parsed Ink notes, by file id and text, so a 5-second poll doesn't re-parse unchanged writing. */
const inkCache = new Map<string, { text: string; ink: InkDay }>()

/**
 * @description The handwriting of each day, from the Ink notes among the entries.
 * @returns day → its Ink notes (usually one)
 */
export function inkDays(entries: readonly Entry[]): Map<Day, InkOnDay[]> {
	const out = new Map<Day, InkOnDay[]>()
	for (const entry of entries) {
		if (!entry.event.ink || entry.item.text === undefined) continue
		const cached = inkCache.get(entry.item.fileId)
		const ink = cached && cached.text === entry.item.text ? cached.ink : parseInkDay(entry.item.text)
		inkCache.set(entry.item.fileId, { text: entry.item.text, ink })
		if (!ink.strokes.length) continue
		const list = out.get(entry.event.start) ?? []
		list.push({ entry, ink })
		out.set(entry.event.start, list)
	}
	return out
}

/**
 * @description The occurrence of an event named by its original day, wherever a change moved it.
 * @returns the occurrence, or null when that repetition doesn't happen (paused, out of the rule)
 */
export function occurrenceOf(event: CalEvent, original: Day, zone: string): Occurrence | null {
	const change = event.changes.find((c) => c.original === original)
	const target = change?.day ?? original
	const reach = (event.allDay ? event.length : Math.ceil(event.length / 1440)) + 2
	return expand(event, addDays(target, -reach), addDays(target, reach), zone).find((o) => o.original === original) ?? null
}

/** The next occurrence starting on or after `day` (within two years), else the last one before it. */
export function nextOccurrence(event: CalEvent, day: Day, zone: string): Occurrence | null {
	const ahead = expand(event, day, addDays(day, 730), zone)
	if (ahead.length) return ahead[0]
	const before = expand(event, addDays(day, -730), day, zone)
	return before[before.length - 1] ?? null
}
