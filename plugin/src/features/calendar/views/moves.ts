/*
	──────────────────────────────
	   Where a drag puts an event
	──────────────────────────────
	Turns a drag in a view into the `NewTimes` the host's `moveEvent` takes. Views draw occurrences in
	the VIEWER's wall clock, but `NewTimes` is in the EVENT's own wall clock, so an event with its own
	`Time Zone` is converted back last (`inEventClock`).

	→ GOTCHA: forget `inEventClock` and a Tokyo meeting dragged one hour later in Copenhagen lands
	  eight hours off.
*/

import { addDays, addMinutes, daysBetween, fromInstant, toInstant, type CalEvent, type Day, type NewTimes, type Occurrence } from '@oxidian/calendar'
import { snap } from './time-grid'

/** The shortest an event can be made by dragging its end, in minutes. */
export const MIN_LENGTH = 15

/** An occurrence's start and end as minutes counted from `base` (its start day's midnight). */
function span(o: Occurrence): { base: Day; start: number; end: number } {
	const start = o.startMinutes ?? 0
	const end = daysBetween(o.start, o.end) * 1440 + (o.endMinutes ?? 0)
	return { base: o.start, start, end }
}

/**
 * @description An occurrence moved by whole days, keeping its times (a drag in the month view, or
 * along the week view's all-day row).
 * @param o - the occurrence, in the viewer's clock
 * @param days - how many days later (negative: earlier)
 */
export function shiftedByDays(o: Occurrence, days: number): NewTimes {
	return { start: addDays(o.start, days), startMinutes: o.startMinutes, end: addDays(o.end, days), endMinutes: o.endMinutes }
}

/**
 * @description A timed occurrence dragged in the hours grid: moved by days and minutes, its length
 * kept, its new start on the 15-minute grid.
 * @param o - the occurrence, in the viewer's clock
 * @param days - columns moved (negative: earlier)
 * @param minutes - how far the pointer moved vertically, in minutes
 * @param snapping - false while Shift is held
 */
export function movedInGrid(o: Occurrence, days: number, minutes: number, snapping: boolean): NewTimes {
	const { base, start, end } = span(o)
	const newStart = snap(start + minutes, 15, snapping)
	const length = end - start
	const s = addMinutes(addDays(base, days), 0, newStart)
	const e = addMinutes(s.day, s.minutes, length)
	return { start: s.day, startMinutes: s.minutes, end: e.day, endMinutes: e.minutes }
}

/**
 * @description A timed occurrence whose bottom edge was dragged to a new end.
 * @param o - the occurrence, in the viewer's clock
 * @param endDay - the day column the pointer is over
 * @param endMinutes - the pointer's minute on that day (0–1440)
 * @param snapping - false while Shift is held
 */
export function resizedInGrid(o: Occurrence, endDay: Day, endMinutes: number, snapping: boolean): NewTimes {
	const { base, start } = span(o)
	const wanted = daysBetween(base, endDay) * 1440 + snap(endMinutes, 15, snapping)
	const end = Math.max(start + MIN_LENGTH, wanted)
	const e = addMinutes(base, 0, end)
	return { start: o.start, startMinutes: start, end: e.day, endMinutes: e.minutes }
}

/**
 * @description The new event a drag over empty hours describes. A plain click (no drag) makes one hour.
 * @param from - minute where the press began
 * @param to - minute where it is now (same day)
 * @param snapping - false while Shift is held
 * @returns start and end minutes on the day, end up to 1440
 */
export function draggedRange(from: number, to: number, snapping: boolean): { start: number; end: number } {
	const lo = Math.min(from, to)
	const hi = Math.max(from, to)
	const step = snapping ? 15 : 1
	let start = Math.floor(lo / step) * step
	let end = Math.ceil(hi / step) * step
	// Less than ten minutes of movement is a click, which makes an hour-long event.
	if (hi - lo < 10) end = start + 60
	if (end > 1440) {
		start = Math.max(0, start - (end - 1440))
		end = 1440
	}
	return { start: Math.max(0, start), end }
}

/**
 * @description `NewTimes` from the viewer's clock into the event's own (`NewTimes` is always the
 * event's). All-day and floating events need nothing.
 * @param event - the event, for its `Time Zone`
 * @param viewerZone - the zone the view draws in
 * @param times - where it was dropped, in the viewer's clock
 */
export function inEventClock(event: Pick<CalEvent, 'zone' | 'allDay'>, viewerZone: string, times: NewTimes): NewTimes {
	if (times.startMinutes === null || !event.zone || event.zone === viewerZone) return times
	const s = fromInstant(toInstant(times.start, times.startMinutes, viewerZone), event.zone)
	const e = fromInstant(toInstant(times.end, times.endMinutes ?? 0, viewerZone), event.zone)
	return { start: s.day, startMinutes: s.minutes, end: e.day, endMinutes: e.minutes }
}

/** True when a move changes nothing (a drag that came back where it started). */
export const sameTimes = (o: Occurrence, t: NewTimes): boolean =>
	o.start === t.start && o.startMinutes === t.startMinutes && o.end === t.end && o.endMinutes === t.endMinutes
