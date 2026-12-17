/*
	──────────────────────────────
	     Expanding repetitions
	──────────────────────────────
	Lists an event's occurrences that touch a range of days, as seen from a
	viewer's time zone. The rule's first occurrence is always `Start` itself.

	→ Pauses and changes name the ORIGINAL day, in the event's own zone.
	→ A pause on a changed repetition wins: it doesn't happen.
	→ GOTCHA: mirrored line for line in the Kotlin port.
*/

import { addDays, addMinutes, daysBetween, daysInMonth, dayOf, fromInstant, mondayOf, parts, toInstant, weekday, type Day } from './dates';
import type { CalEvent } from './event';
import type { Change } from './exceptions';
import type { Rule } from './repeat';

/** One occurrence of an event, in the viewer's wall clock. */
export interface Occurrence {
	/** The day this repetition was supposed to happen on, in the event's own zone. Names it in pauses and changes. */
	original: Day;
	/** First day, in the viewer's zone. */
	start: Day;
	/** Start time in minutes after midnight; null for all-day. */
	startMinutes: number | null;
	/** Last day (all-day), or the day it ends (timed). */
	end: Day;
	/** End time; null for all-day. */
	endMinutes: number | null;
	allDay: boolean;
	/** True when a `Repeat Changes` entry changed this repetition. */
	changed: boolean;
	/** True for the event's `Start` (the first, or only, occurrence). */
	first: boolean;
}

/** The longest a scan may run, so a broken rule can't hang a view. */
const MAX_STEPS = 200_000;

/**
 * @description The days a rule produces, from `start` until `last` (inclusive), in order.
 * @param rule - the rule
 * @param start - the event's first day; always included
 * @param from - skip days before this (a scan's starting point)
 * @param last - stop after this day
 */
export function* ruleDays(rule: Rule | null, start: Day, from: Day, last: Day): Generator<Day> {
	if (start >= from && start <= last) yield start;
	if (!rule) return;
	const lo = from > start ? from : start;
	let steps = 0;
	const emit = function* (day: Day): Generator<Day> {
		if (day > start && day >= lo && day <= last) yield day;
	};
	if (rule.freq === 'day') {
		if (rule.workdays) {
			for (let d = addDays(lo, 0); d <= last && steps++ < MAX_STEPS; d = addDays(d, 1)) if (weekday(d) <= 5) yield* emit(d);
			return;
		}
		const skip = Math.max(0, Math.floor(daysBetween(start, lo) / rule.interval));
		for (let d = addDays(start, skip * rule.interval); d <= last && steps++ < MAX_STEPS; d = addDays(d, rule.interval)) yield* emit(d);
		return;
	}
	if (rule.freq === 'week') {
		const days = rule.weekdays?.length ? rule.weekdays : [weekday(start)];
		const firstMonday = mondayOf(start);
		const skip = Math.max(0, Math.floor(daysBetween(firstMonday, mondayOf(lo)) / 7 / rule.interval));
		for (let monday = addDays(firstMonday, skip * 7 * rule.interval); monday <= last && steps++ < MAX_STEPS; monday = addDays(monday, 7 * rule.interval)) {
			for (const w of days) yield* emit(addDays(monday, w - 1));
		}
		return;
	}
	const s = parts(start);
	if (rule.freq === 'month') {
		const loParts = parts(lo);
		const monthsToLo = (loParts.y - s.y) * 12 + (loParts.m - s.m) - 1;
		const skip = Math.max(0, Math.floor(monthsToLo / rule.interval));
		for (let k = skip; steps++ < MAX_STEPS; k++) {
			const index = s.m - 1 + k * rule.interval;
			const y = s.y + Math.floor(index / 12);
			const m = (index % 12) + 1;
			if (dayOf(y, m, 1) > last) return;
			const d = monthlyDay(rule, y, m, s.d);
			if (d) yield* emit(dayOf(y, m, d));
		}
		return;
	}
	const skip = Math.max(0, Math.floor((parts(lo).y - s.y - 1) / rule.interval));
	const month = rule.yearDate?.month ?? s.m;
	const day = rule.yearDate?.day ?? s.d;
	for (let k = skip; steps++ < MAX_STEPS; k++) {
		const y = s.y + k * rule.interval;
		if (dayOf(y, 1, 1) > last) return;
		if (day <= daysInMonth(y, month)) yield* emit(dayOf(y, month, day));
	}
}

/** The day of month a monthly rule falls on in month `m` of `y`; 0 when it skips that month. */
function monthlyDay(rule: Rule, y: number, m: number, startDay: number): number {
	const length = daysInMonth(y, m);
	if (rule.nth) {
		const firstWeekday = weekday(dayOf(y, m, 1));
		const first = 1 + ((rule.nth.weekday - firstWeekday + 7) % 7);
		if (rule.nth.n === -1) {
			let d = first;
			while (d + 7 <= length) d += 7;
			return d;
		}
		const d = first + (rule.nth.n - 1) * 7;
		return d <= length ? d : 0;
	}
	if (rule.monthDay === -1) return length;
	const d = rule.monthDay ?? startDay;
	return d <= length ? d : 0;
}

/** True when `day` falls in any pause. */
export const isPaused = (event: Pick<CalEvent, 'pauses'>, day: Day): boolean => event.pauses.some((p) => day >= p.from && day <= p.to);

/** True when `day` is a repetition the rule makes (ignoring pauses, changes and the window). */
export function isRepetition(event: CalEvent, day: Day): boolean {
	if (event.until && day > event.until) return false;
	for (const d of ruleDays(event.rule, event.start, day, day)) if (d === day) return true;
	return false;
}

/** Builds one occurrence on `day` (the event's zone) with optional new times, converted to the viewer's zone. */
function occurrenceAt(event: CalEvent, original: Day, day: Day, times: Change['times'], viewerZone: string): Occurrence {
	const changed = day !== original || times !== null;
	const first = original === event.start;
	if (event.allDay && !times) {
		return { original, start: day, startMinutes: null, end: addDays(day, event.length - 1), endMinutes: null, allDay: true, changed, first };
	}
	let startMinutes = event.startMinutes ?? 0;
	let length = event.allDay ? 60 : event.length;
	if (times) {
		startMinutes = times.start;
		length = times.end > times.start ? times.end - times.start : times.end + 1440 - times.start;
	}
	const endAt = addMinutes(day, startMinutes, length);
	if (!event.zone || event.zone === viewerZone) {
		return { original, start: day, startMinutes, end: endAt.day, endMinutes: endAt.minutes, allDay: false, changed, first };
	}
	const s = fromInstant(toInstant(day, startMinutes, event.zone), viewerZone);
	const e = fromInstant(toInstant(endAt.day, endAt.minutes, event.zone), viewerZone);
	return { original, start: s.day, startMinutes: s.minutes, end: e.day, endMinutes: e.minutes, allDay: false, changed, first };
}

/** Whole days an occurrence of the event can reach past its own start, plus a margin for zone shifts. */
function reachDays(event: CalEvent): number {
	return (event.allDay ? event.length : Math.ceil(event.length / 1440)) + 2;
}

/**
 * @description The occurrences that touch the days `from` to `to` (inclusive), as seen in `viewerZone`.
 * @param event - the event
 * @param from - the first day shown
 * @param to - the last day shown
 * @param viewerZone - the viewer's IANA zone, used only for events with a `Time Zone`
 * @returns occurrences sorted by start
 */
export function expand(event: CalEvent, from: Day, to: Day, viewerZone: string): Occurrence[] {
	const out: Occurrence[] = [];
	const touches = (o: Occurrence) => o.start <= to && o.end >= from;
	const changedDays = new Map(event.changes.map((c) => [c.original, c]));
	const lastOriginal = event.until && event.until < addDays(to, 2) ? event.until : addDays(to, 2);
	for (const original of ruleDays(event.rule, event.start, addDays(from, -reachDays(event)), lastOriginal)) {
		if (event.rule && isPaused(event, original)) continue;
		if (event.rule && changedDays.has(original)) continue;
		const o = occurrenceAt(event, original, original, null, viewerZone);
		if (touches(o)) out.push(o);
	}
	if (event.rule) {
		for (const change of event.changes) {
			if (isPaused(event, change.original) || !isRepetition(event, change.original)) continue;
			const o = occurrenceAt(event, change.original, change.day ?? change.original, change.times, viewerZone);
			if (touches(o)) out.push(o);
		}
	}
	return out.sort(compareStart);
}

function compareStart(a: Occurrence, b: Occurrence): number {
	if (a.start !== b.start) return a.start < b.start ? -1 : 1;
	return (a.startMinutes ?? -1) - (b.startMinutes ?? -1);
}

/**
 * @description Pauses and changes that match no repetition any more, for the editor to offer removing.
 * @returns the entries as written, by property
 */
export function unusedExceptions(event: CalEvent): { pauses: string[]; changes: Change[] } {
	const changes = event.changes.filter((c) => !event.rule || isPaused(event, c.original) || !isRepetition(event, c.original));
	const pauses = event.pauses.filter((p) => {
		if (!event.rule) return true;
		const last = event.until && event.until < p.to ? event.until : p.to;
		for (const _ of ruleDays(event.rule, event.start, p.from, last)) return false;
		return true;
	});
	return { pauses: pauses.map((p) => (p.from === p.to ? p.from : `${p.from} to ${p.to}`)), changes };
}

/**
 * @description Whether a timed occurrence lasts a whole day or more (24 hours or longer). A week or day view
 * draws such an entry only in its all-day row, from its start time to its end time, rather than as a block
 * filling every hour of every day it covers; a shorter one crossing midnight (22:00 to 20:00) stays a block
 * in the hours (Arthur, 2026-12-17). Shared by the plugin's and the app's week views.
 * → GOTCHA: mirrored in the Kotlin port (`app/src-tauri/gen/android/calendar/src/main/kotlin/com/uidini/oxidian/calendar/Expand.kt`),
 *   which the phone's Day widget (its hour grid) uses; change one, change both.
 */
export function lastsADay(occurrence: Occurrence): boolean {
	if (occurrence.allDay || occurrence.startMinutes === null) return false;
	const minutes = daysBetween(occurrence.start, occurrence.end) * 1440 + (occurrence.endMinutes ?? 0) - occurrence.startMinutes;
	return minutes >= 1440;
}
