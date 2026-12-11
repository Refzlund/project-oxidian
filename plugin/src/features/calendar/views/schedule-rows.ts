/*
	──────────────────────────────
	     The schedule's rows
	──────────────────────────────
	The schedule lists days that have events, in order. Today is always listed (it carries the red
	now-line, even with nothing on it). With week headings on, every week gets a heading, so a quiet
	week still shows as a week.
*/

import { addDays, type Day } from '@oxidian/calendar'
import { byDay, type Shown } from './occurrences'
import type { WeekStart } from './weeks'
import { weekStartOf } from './weeks'

/** One row of the schedule list. */
export type ScheduleRow =
	| {
			kind: 'week'
			key: string
			/** The week's first day. */
			start: Day
	  }
	| {
			kind: 'day'
			key: string
			day: Day
			/** The events on the day: those continuing from earlier and all-day ones first, then by time. */
			items: Shown[]
			/** For today: how many items come before the now-line; null on other days. */
			nowAt: number | null
	  }

/**
 * @description The rows from `from` to `to`.
 * @param shown - occurrences touching the range, in `compareShown` order
 * @param from - first day listed
 * @param to - last day listed
 * @param today - today, always listed when inside the range
 * @param nowMinutes - minutes after midnight now, to place the now-line among today's events
 * @param weekHeadings - add a heading for every week
 * @param weekStart - where weeks begin, for the headings
 */
export function scheduleRows(shown: readonly Shown[], from: Day, to: Day, today: Day, nowMinutes: number, weekHeadings: boolean, weekStart: WeekStart): ScheduleRow[] {
	const days = byDay(shown, from, to)
	if (today >= from && today <= to && !days.has(today)) days.set(today, [])
	const rows: ScheduleRow[] = []
	if (weekHeadings) {
		for (let week = weekStartOf(from, weekStart); week <= to; week = addDays(week, 7)) {
			rows.push({ kind: 'week', key: `w${week}`, start: week })
			const end = addDays(week, 6)
			for (let d = week < from ? from : week; d <= end && d <= to; d = addDays(d, 1)) {
				const items = days.get(d)
				if (items) rows.push(dayRow(d, items, today, nowMinutes))
			}
		}
		return rows
	}
	for (const d of [...days.keys()].sort()) rows.push(dayRow(d, days.get(d) ?? [], today, nowMinutes))
	return rows
}

/** One day's row, with the now-line's place when it is today. */
function dayRow(day: Day, items: Shown[], today: Day, nowMinutes: number): ScheduleRow {
	let nowAt: number | null = null
	if (day === today) {
		// The line goes before the first event still to start today; all-day and running events stay above it.
		const index = items.findIndex((s) => s.occurrence.start === day && s.occurrence.startMinutes !== null && s.occurrence.startMinutes > nowMinutes)
		nowAt = index < 0 ? items.length : index
	}
	return { kind: 'day', key: `d${day}`, day, items, nowAt }
}
