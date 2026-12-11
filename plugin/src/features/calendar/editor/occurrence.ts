/*
	──────────────────────────────
	   Which occurrence to edit
	──────────────────────────────
	"Edit event" on a note opens the editor at the event's next occurrence (the one
	happening now, or the next to come); an event wholly in the past opens at its
	`Start`. Pure, so it is tested on its own.
*/

import { addDays, endOf, expand, fromInstant, type CalEvent, type Occurrence } from '@oxidian/calendar'

/** How far ahead "next" looks: past a year, a repeating event is opened at its start. */
const LOOK_AHEAD_DAYS = 400

/**
 * @description The occurrence happening now or next, else the event's first.
 * @param event - the event
 * @param now - ms since epoch
 * @param zone - the device's zone
 */
export function nextOccurrence(event: CalEvent, now: number, zone: string): Occurrence {
	const { day: today, minutes } = fromInstant(now, zone)
	const notOver = (o: Occurrence) => o.end > today || (o.end === today && (o.endMinutes === null || o.endMinutes > minutes))
	const upcoming = expand(event, today, addDays(today, LOOK_AHEAD_DAYS), zone).find(notOver)
	if (upcoming) return upcoming
	return firstOccurrence(event, zone)
}

/** The event's `Start` occurrence, as the viewer sees it. */
export function firstOccurrence(event: CalEvent, zone: string): Occurrence {
	const end = endOf(event)
	const near = expand(event, addDays(event.start, -2), addDays(end.day, 2), zone).find((o) => o.first)
	if (near) return near
	// A first repetition that is paused still names the event; the editor opens on its Start.
	return { original: event.start, start: event.start, startMinutes: event.startMinutes, end: end.day, endMinutes: end.minutes, allDay: event.allDay, changed: false, first: true }
}
