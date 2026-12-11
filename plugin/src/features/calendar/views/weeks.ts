/*
	──────────────────────────────
	       Weeks and pages
	──────────────────────────────
	Which days a row or a page holds, for a chosen first day of the week. The engine's own helpers
	(`mondayOf`, `isoWeek`) assume Monday; these take the view's week start.
*/

import { addDays, isoWeek, weekday, type Day } from '@oxidian/calendar'

/** The first day of the week as an ISO weekday: Monday 1, Saturday 6, Sunday 7. */
export type WeekStart = 1 | 6 | 7

/**
 * @description The first day of the week `day` falls in.
 * @param day - any day
 * @param weekStart - the view's first weekday
 */
export function weekStartOf(day: Day, weekStart: WeekStart): Day {
	return addDays(day, -((weekday(day) - weekStart + 7) % 7))
}

/** The `count` days from `first`, in order. */
export function daysFrom(first: Day, count: number): Day[] {
	const out: Day[] = []
	for (let i = 0; i < count; i++) out.push(addDays(first, i))
	return out
}

/**
 * @description The ISO week number shown beside a row. A row that starts on Saturday or Sunday shows
 * the week its Monday-to-Friday days belong to, as Google does.
 * @param rowStart - the row's first day
 */
export function weekNumberOf(rowStart: Day): number {
	// Three days in is always inside the ISO week holding most of the row, whatever day it starts on.
	return isoWeek(addDays(rowStart, 3)).week
}

/** The weekday numbers of a row, in the view's order (e.g. 7,1,2,3,4,5,6 for a Sunday start). */
export function weekdayOrder(weekStart: WeekStart): number[] {
	return Array.from({ length: 7 }, (_, i) => ((weekStart - 1 + i) % 7) + 1)
}

/** True for Saturday and Sunday, which Google draws in a different colour. */
export const isWeekend = (day: Day): boolean => weekday(day) >= 6

/**
 * @description The first day of the page the week-and-day view shows around `anchor`.
 * 7 and 5 days follow the week (5 is the working week from the week start); 1 and 3 start at the day itself.
 * @param anchor - the day the view is on
 * @param days - how many days the page shows
 * @param weekStart - the view's first weekday
 */
export function pageStart(anchor: Day, days: number, weekStart: WeekStart): Day {
	if (days >= 5) return weekStartOf(anchor, weekStart)
	return anchor
}

/**
 * @description How far one press of an arrow (or one swipe) moves the week-and-day view.
 * A 5-day working week moves a whole week, so it stays on the same weekdays.
 */
export const pageStep = (days: number): number => (days === 5 ? 7 : days)
