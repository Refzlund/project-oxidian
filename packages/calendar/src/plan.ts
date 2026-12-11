/*
	──────────────────────────────
	     Planning reminders
	──────────────────────────────
	Turns events into the moments their reminders ring. Every device runs this
	on its own copy of the notes; the server never sends a reminder.
*/

import { addDays, fromInstant, toInstant, type Day } from './dates';
import type { CalEvent } from './event';
import { expand, type Occurrence } from './expand';
import { defaultRemindersFor, type DefaultReminders } from './calendars';
import { ALL_DAY_REMINDER_TIME, type Reminder } from './reminders';

/** One planned reminder. */
export interface PlannedReminder {
	/** When it rings, ms since epoch. */
	at: number;
	/** The occurrence it's for. */
	occurrence: Occurrence;
	/** The reminder that produced it. */
	reminder: Reminder;
	/** When the occurrence starts, ms since epoch (all-day: midnight). */
	startsAt: number;
}

/**
 * @description The reminders that apply to an event: its own, else the vault's default for its kind (timed or
 * all-day), else the built-in ones. Ink never reminds.
 * @param defaults - the Calendars note's default reminders; none given uses the built-in ones
 */
export function remindersOf(event: CalEvent, defaults: DefaultReminders = { timed: null, allDay: null }): Reminder[] {
	if (event.ink) return [];
	if (event.reminders !== 'default') return event.reminders;
	return defaultRemindersFor(defaults, event.allDay);
}

/** The longest time, in whole days rounded up, any of these reminders rings before its occurrence. */
export function leadDays(reminders: Reminder[]): number {
	let days = 0;
	for (const r of reminders) days = Math.max(days, r.kind === 'before' ? Math.ceil(r.minutes / 1440) : r.days);
	return days;
}

/** When one reminder rings for one occurrence, in ms since epoch. */
export function reminderInstant(event: CalEvent, occurrence: Occurrence, reminder: Reminder, viewerZone: string): number {
	// Occurrences are already in the viewer's wall clock.
	const startsAt = toInstant(occurrence.start, occurrence.startMinutes ?? 0, viewerZone);
	if (reminder.kind === 'before') {
		if (occurrence.allDay && reminder.minutes % 1440 === 0 && reminder.minutes > 0) {
			return toInstant(addDays(occurrence.start, -reminder.minutes / 1440), ALL_DAY_REMINDER_TIME, viewerZone);
		}
		return startsAt - reminder.minutes * 60_000;
	}
	return toInstant(addDays(occurrence.start, -reminder.days), reminder.at, viewerZone);
}

/**
 * @description Every reminder ringing from `now` until `now + horizonDays`, soonest first.
 * @param events - the events to plan for (already narrowed to the ones that should remind)
 * @param now - ms since epoch
 * @param horizonDays - how far ahead to plan
 * @param viewerZone - the device's IANA zone
 * @param defaults - the Calendars note's default reminders, for events whose notes set none
 * @param limit - stop after this many
 */
export function planReminders<T extends CalEvent>(
	events: T[],
	now: number,
	horizonDays: number,
	viewerZone: string,
	defaults: DefaultReminders,
	limit = 100
): (PlannedReminder & { event: T })[] {
	const today: Day = fromInstant(now, viewerZone).day;
	const end = now + horizonDays * 86_400_000;
	const out: (PlannedReminder & { event: T })[] = [];
	for (const event of events) {
		const reminders = remindersOf(event, defaults);
		if (!reminders.length) continue;
		// A reminder rings its lead time before the occurrence, so look past the horizon by the longest lead
		// (plus a day for all-day/zone shifts): "2 weeks before" needs occurrences two weeks out.
		const last = addDays(today, horizonDays + leadDays(reminders) + 1);
		for (const occurrence of expand(event, today, last, viewerZone)) {
			const startsAt = toInstant(occurrence.start, occurrence.startMinutes ?? 0, viewerZone);
			for (const reminder of reminders) {
				const at = reminderInstant(event, occurrence, reminder, viewerZone);
				if (at >= now && at <= end) out.push({ at, occurrence, reminder, startsAt, event });
			}
		}
	}
	return out.sort((a, b) => a.at - b.at).slice(0, limit);
}
