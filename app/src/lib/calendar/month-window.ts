/*
	──────────────────────────────
	   The month's virtual scroll
	──────────────────────────────
	The month view is ONE vertical list of weeks, up = back in time, down = forward. Rows have one
	height, so which weeks are on screen is arithmetic: only those (plus an overscan) are rendered.
	Week 0 is the week holding the 1st of the current month, so the current month shows first.
*/

import { addDays, daysBetween, isoWeek, parts, weekday, type Day } from '@oxidian/calendar'

/** How many weeks either side of week 0 the list reaches (about 10 years each way). */
export const WEEK_SPAN = 520

/** The first day of the week holding `day`, for weeks starting Monday (1) or Sunday (7). */
export function weekStartOf(day: Day, weekStart: 1 | 7): Day {
	const offset = (weekday(day) - weekStart + 7) % 7
	return addDays(day, -offset)
}

/** Week 0's first day: the week holding the 1st of `today`'s month. */
export function anchorOf(today: Day, weekStart: 1 | 7): Day {
	return weekStartOf(`${today.slice(0, 8)}01`, weekStart)
}

/**
 * @description The ISO week number shown beside a row, as the desktop's month draws it (plugin views/weeks.ts
 * `weekNumberOf`): a row starting on Sunday shows the week its Monday-to-Friday days belong to.
 * @param rowStart - the row's first day (a Monday or a Sunday)
 */
export function weekNumberOf(rowStart: Day): number {
	// Three days in is always inside the ISO week holding most of the row, whatever day it starts on.
	return isoWeek(addDays(rowStart, 3)).week
}

/** The first day of week `index` (negative = earlier). */
export const weekDay = (anchor: Day, index: number): Day => addDays(anchor, index * 7)

/** The week index holding `day`. */
export const indexOfDay = (anchor: Day, day: Day): number => Math.floor(daysBetween(anchor, day) / 7)

/** The rows to render: on screen plus `overscan` either side, within the list's ends. */
export interface WeekRange {
	first: number
	last: number
}

/**
 * @description The week indexes to render for a scroll position.
 * @param scrollTop - pixels scrolled from the list's top
 * @param viewport - the visible height in pixels
 * @param rowHeight - one week's height in pixels (> 0)
 * @param overscan - extra rows either side
 * @param min - the first index the list holds
 * @param max - the last index the list holds
 */
export function visibleWeeks(scrollTop: number, viewport: number, rowHeight: number, overscan: number, min: number, max: number): WeekRange {
	const top = min + Math.floor(Math.max(0, scrollTop) / rowHeight)
	const bottom = min + Math.ceil((Math.max(0, scrollTop) + viewport) / rowHeight) - 1
	return { first: Math.max(min, top - overscan), last: Math.min(max, bottom + overscan) }
}

/** The scroll position that puts week `index` at the top. */
export const scrollTopOf = (index: number, rowHeight: number, min: number) => (index - min) * rowHeight

/**
 * @description The month to pin at the top: the one with the most days in the rows on screen
 * (on a tie, the earlier one).
 * @param anchor - week 0's first day
 * @param first - the first week index on screen
 * @param count - how many weeks are on screen
 * @returns the year and month (1–12)
 */
export function dominantMonth(anchor: Day, first: number, count: number): { y: number; m: number } {
	const tally = new Map<string, number>()
	const start = weekDay(anchor, first)
	for (let i = 0; i < Math.max(1, count) * 7; i++) {
		const key = addDays(start, i).slice(0, 7)
		tally.set(key, (tally.get(key) ?? 0) + 1)
	}
	let best = ''
	let most = -1
	for (const [key, n] of tally) if (n > most) [best, most] = [key, n]
	const p = parts(`${best}-01`)
	return { y: p.y, m: p.m }
}
