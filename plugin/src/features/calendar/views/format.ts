/*
	──────────────────────────────
	   Words and times on screen
	──────────────────────────────
	Every date and time the calendar views write, in one place, so the 12- or 24-hour choice and the
	date style stay the same in every view and in the event preview.
*/

import { daysBetween, formatReminder, formatRule, isoWeek, MONTHS, parts, WEEKDAYS, weekday, type Day, type Occurrence, type Reminder, type Rule } from '@oxidian/calendar'
import { lastDayOf } from './occurrences'

/** Three-letter weekday names, Monday first. */
const SHORT_DAYS = WEEKDAYS.map((w) => w.slice(0, 3))
/** Three-letter month names. */
const SHORT_MONTHS = MONTHS.map((m) => m.slice(0, 3))

/**
 * @description A time of day.
 * @param minutes - minutes after midnight (1440 is written as midnight)
 * @param hour12 - write "7:30 PM" instead of "19:30"
 */
export function clockText(minutes: number, hour12: boolean): string {
	const m = ((Math.round(minutes) % 1440) + 1440) % 1440
	const h = Math.floor(m / 60)
	const mm = String(m % 60).padStart(2, '0')
	if (!hour12) return `${String(h).padStart(2, '0')}:${mm}`
	const suffix = h < 12 ? 'AM' : 'PM'
	const h12 = h % 12 === 0 ? 12 : h % 12
	return m % 60 === 0 ? `${h12} ${suffix}` : `${h12}:${mm} ${suffix}`
}

/**
 * @description The label beside an hour line in the week view: "07:00", or "7 AM".
 * @param hour - 0–23
 */
export const hourLabel = (hour: number, hour12: boolean): string => clockText(hour * 60, hour12)

/** "Thu" for a day. */
export const shortWeekday = (day: Day): string => SHORT_DAYS[weekday(day) - 1]

/** "Thursday" for a day. */
export const longWeekday = (day: Day): string => WEEKDAYS[weekday(day) - 1]

/** "Dec" for a day. */
export const shortMonth = (day: Day): string => SHORT_MONTHS[parts(day).m - 1]

/** "December 2026" for any day in it. */
export const monthTitle = (day: Day): string => `${MONTHS[parts(day).m - 1]} ${parts(day).y}`

/** "Thu 10 Dec", adding the year when it isn't `thisYear`. */
export function shortDate(day: Day, thisYear?: number): string {
	const { y, d } = parts(day)
	return `${shortWeekday(day)} ${d} ${shortMonth(day)}${thisYear !== undefined && y !== thisYear ? ` ${y}` : ''}`
}

/** "Thursday 10 December 2026". */
export function longDate(day: Day): string {
	const { y, m, d } = parts(day)
	return `${longWeekday(day)} ${d} ${MONTHS[m - 1]} ${y}`
}

/** "Week 51 of 2026", using ISO weeks (the year a week belongs to can differ from its days'). */
export function weekHeading(day: Day): string {
	const w = isoWeek(day)
	return `Week ${w.week} of ${w.year}`
}

/**
 * @description The title above a page of days: "December 2026", or "Dec – Jan 2027" across months,
 * or "Dec 2026 – Jan 2027" across years.
 * @param first - first day shown
 * @param last - last day shown
 */
export function rangeTitle(first: Day, last: Day): string {
	const a = parts(first)
	const b = parts(last)
	if (a.y === b.y && a.m === b.m) return monthTitle(first)
	if (a.y === b.y) return `${shortMonth(first)} – ${shortMonth(last)} ${b.y}`
	return `${shortMonth(first)} ${a.y} – ${shortMonth(last)} ${b.y}`
}

/**
 * @description An occurrence's time as a row shows it: "19:24 – 20:24", "All day", or, for an event
 * spanning days seen on one of them, "Until 13:00" / "From 22:00" / "All day".
 * @param o - the occurrence
 * @param on - the day the row is for (defaults to its start)
 */
export function timeText(o: Occurrence, hour12: boolean, on: Day = o.start): string {
	if (o.allDay || o.startMinutes === null) return 'All day'
	const last = lastDayOf(o)
	const startsHere = o.start === on
	const endsHere = last === on
	const end = o.endMinutes ?? 0
	if (startsHere && endsHere) return `${clockText(o.startMinutes, hour12)} – ${clockText(end, hour12)}`
	if (startsHere) return `From ${clockText(o.startMinutes, hour12)}`
	if (endsHere) return `Until ${clockText(end, hour12)}`
	return 'All day'
}

/**
 * @description When an occurrence happens, in full, for the event preview.
 * @example "Thursday 10 December 2026 · 19:24 – 20:24"
 * @example "Thu 24 Dec – Sat 26 Dec 2026 · All day"
 */
export function whenText(o: Occurrence, hour12: boolean): string {
	const last = lastDayOf(o)
	if (o.allDay || o.startMinutes === null) {
		if (last === o.start) return `${longDate(o.start)} · All day`
		const days = daysBetween(o.start, last) + 1
		return `${shortDate(o.start)} – ${shortDate(last)} ${parts(last).y} · ${days} days`
	}
	const start = clockText(o.startMinutes, hour12)
	const end = clockText(o.endMinutes ?? 0, hour12)
	if (last === o.start) return `${longDate(o.start)} · ${start} – ${end}`
	return `${shortDate(o.start)} ${start} – ${shortDate(o.end)} ${end}`
}

/** "Every week on Tue and Thu", or null for an event that doesn't repeat. */
export const repeatText = (rule: Rule | null): string | null => (rule ? formatRule(rule) : null)

/** The reminders as a list of phrases ("10 minutes before"), "None" for an empty list. */
export function remindersText(reminders: readonly Reminder[]): string {
	if (!reminders.length) return formatReminder('none')
	return reminders.map((r) => formatReminder(r)).join(', ')
}
