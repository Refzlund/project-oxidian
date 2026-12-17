/*
	──────────────────────────────
	   Occurrences a view shows
	──────────────────────────────
	Turns the base's event notes into the occurrences a view draws, with their colour, and caches the
	expansion in fixed blocks of days so scrolling a long month never expands the same days twice.

	→ KEY: every view asks `OccurrenceIndex.between(from, to)`; nothing else calls `expand`.
	→ GOTCHA: an occurrence that crosses a block boundary is found in both blocks; `between` drops the
	  second copy by its key, so a multi-day bar is never drawn twice.
*/

import { addDays, colorOf as engineColorOf, daysBetween, expand, fromOrdinal, ordinal, type CalendarSettings, type Day, type Occurrence } from '@oxidian/calendar'
import type { CalendarEntry } from '../host'

/** One occurrence as a view draws it: what it is, whose it is, and its colour. */
export interface Shown {
	/** Unique among everything a view shows: the note's path and the repetition's original day. */
	key: string
	entry: CalendarEntry
	occurrence: Occurrence
	/** The event's own `Color`, else its "Colour by" value's, else the default (`eventColor`). */
	color: string
	/** True for the open editor's draft (see editor/draft.svelte.ts): drawn as a template, not clickable. */
	draft?: boolean
}

/** The days in one cached block. Four weeks: a month screen touches two or three blocks. */
export const BLOCK_DAYS = 28

/**
 * @description The colour an event is drawn in: its note's own `Color`, else its Style rules' colour, else the colour of its "Colour by"
 * value (`CalendarEntry.colorValue`), else the Calendars note's default colour.
 * @param settings - the Calendars note, for the default colour
 * @param entry - the event and its value to colour by
 */
export function eventColor(settings: CalendarSettings, entry: Pick<CalendarEntry, 'event' | 'colorValue' | 'style'>): string {
	// A Style rule's colour comes after the note's own Color and before the Colour by value.
	const ruled = entry.style?.color
	if (ruled && !entry.event.color?.trim()) return ruled
	return engineColorOf(entry.event.color, entry.colorValue ?? null, settings.defaultColor)
}

/**
 * @description The text colour that reads on a filled bar of `color`: near-black on light colours,
 * white on dark ones (WCAG relative luminance). Colours that aren't hex (CSS names) get white.
 * @param color - the bar's colour, e.g. `#e8710a`
 */
export function textOn(color: string): string {
	const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1]
	if (!hex) return '#ffffff'
	const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
	const channel = (i: number) => {
		const v = parseInt(full.slice(i, i + 2), 16) / 255
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
	}
	const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
	// The crossing point where black and white text have equal contrast.
	return luminance > 0.179 ? '#1a1a1a' : '#ffffff'
}

/**
 * @description Whether an occurrence covers more than one day on the wall clock. A timed event
 * ending at exactly midnight ends on the day before, as Google draws it.
 */
export function spansDays(occurrence: Occurrence): boolean {
	return lastDayOf(occurrence) !== occurrence.start
}

/**
 * @description Whether a timed occurrence lasts a whole day or more (24 hours or longer). The week and day
 * view draws such an entry only in its all-day row, from its start time to its end time, rather than as a
 * block filling every hour of every day it covers; a shorter one crossing midnight (22:00 to 20:00) stays
 * a block in the hours (Arthur, 2026-12-17).
 */
export function lastsADay(occurrence: Occurrence): boolean {
	if (occurrence.allDay || occurrence.startMinutes === null) return false
	const minutes = daysBetween(occurrence.start, occurrence.end) * 1440 + (occurrence.endMinutes ?? 0) - occurrence.startMinutes
	return minutes >= 1440
}

/**
 * @description The last day an occurrence is drawn on: its end day, except a timed event ending at
 * 00:00 ends the day before.
 */
export function lastDayOf(occurrence: Occurrence): Day {
	if (!occurrence.allDay && occurrence.endMinutes === 0 && occurrence.end > occurrence.start) return addDays(occurrence.end, -1)
	return occurrence.end
}

/**
 * @description Orders occurrences the way a day lists them: all-day (and longer) first, then by
 * start time, then longer first, then by title, so the order never flickers between renders.
 */
export function compareShown(a: Shown, b: Shown): number {
	const ao = a.occurrence
	const bo = b.occurrence
	if (ao.start !== bo.start) return ao.start < bo.start ? -1 : 1
	if (ao.allDay !== bo.allDay) return ao.allDay ? -1 : 1
	const am = ao.startMinutes ?? -1
	const bm = bo.startMinutes ?? -1
	if (am !== bm) return am - bm
	const al = lastDayOf(ao)
	const bl = lastDayOf(bo)
	if (al !== bl) return al > bl ? -1 : 1
	return a.entry.event.title.localeCompare(b.entry.event.title) || a.key.localeCompare(b.key)
}

/**
 * The base's events, expanded lazily in blocks of `BLOCK_DAYS` and kept until the data changes.
 * A new index is made whenever the entries or the Calendars note change; that is the whole cache
 * invalidation.
 */
export class OccurrenceIndex {
	#entries: readonly CalendarEntry[]
	#settings: CalendarSettings
	#zone: string
	#blocks = new Map<number, Shown[]>()

	/**
	 * @param entries - the events to show
	 * @param settings - the Calendars note, for the default colour
	 * @param zone - the viewer's IANA zone
	 */
	constructor(entries: readonly CalendarEntry[], settings: CalendarSettings, zone: string) {
		this.#entries = entries
		this.#settings = settings
		this.#zone = zone
	}

	/** How many blocks have been expanded so far (for tests and for judging the cache). */
	get expandedBlocks(): number {
		return this.#blocks.size
	}

	/**
	 * @description Everything that touches the days `from` to `to` (inclusive), sorted with
	 * `compareShown`. Expands only blocks not seen before.
	 * @param from - first day
	 * @param to - last day; when before `from` the answer is empty
	 */
	between(from: Day, to: Day): Shown[] {
		if (to < from) return []
		const first = Math.floor(ordinal(from) / BLOCK_DAYS)
		const last = Math.floor(ordinal(to) / BLOCK_DAYS)
		const seen = new Set<string>()
		const out: Shown[] = []
		for (let b = first; b <= last; b++) {
			for (const shown of this.#block(b)) {
				if (seen.has(shown.key)) continue
				const o = shown.occurrence
				if (o.start > to || lastDayOf(o) < from) continue
				seen.add(shown.key)
				out.push(shown)
			}
		}
		return out.sort(compareShown)
	}

	/** One block's occurrences, expanded on first use. */
	#block(index: number): Shown[] {
		const cached = this.#blocks.get(index)
		if (cached) return cached
		const from = fromOrdinal(index * BLOCK_DAYS)
		const to = fromOrdinal(index * BLOCK_DAYS + BLOCK_DAYS - 1)
		const out: Shown[] = []
		for (const entry of this.#entries) {
			const color = eventColor(this.#settings, entry)
			for (const occurrence of expand(entry.event, from, to, this.#zone)) {
				out.push({ key: `${entry.file.path}|${occurrence.original}`, entry, occurrence, color })
			}
		}
		this.#blocks.set(index, out)
		return out
	}
}

/**
 * @description The occurrences a view draws while the editor is open: the real ones without the note
 * the draft stands in for, and the draft's own, all in `compareShown` order like real events, so a
 * list puts a 15:00 draft after the 08:00 event and the now-line still falls where it belongs. Keeping
 * the draft on screen on a full day is `layoutRow`'s job, not the order's.
 * @param real - the base's occurrences, in `compareShown` order
 * @param drafted - the draft's occurrences
 * @param replaces - the path of the note being edited, left out; null for a new event
 */
export function withDraft(real: readonly Shown[], drafted: readonly Shown[], replaces: string | null): Shown[] {
	const kept = replaces ? real.filter((s) => s.entry.file.path !== replaces) : real
	return [...kept, ...drafted.map((s) => ({ ...s, draft: true }))].sort(compareShown)
}

/**
 * @description Groups occurrences by each day they cover, within `from`–`to`.
 * @returns day → occurrences on it, in `compareShown` order
 */
export function byDay(shown: readonly Shown[], from: Day, to: Day): Map<Day, Shown[]> {
	const out = new Map<Day, Shown[]>()
	for (const s of shown) {
		const first = s.occurrence.start > from ? s.occurrence.start : from
		const lastDay = lastDayOf(s.occurrence)
		const last = lastDay < to ? lastDay : to
		for (let d = first; d <= last; d = addDays(d, 1)) {
			const list = out.get(d)
			if (list) list.push(s)
			else out.set(d, [s])
		}
	}
	return out
}
