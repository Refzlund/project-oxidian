/*
	──────────────────────────────
	      The hours of a day
	──────────────────────────────
	Where timed events sit in the week-and-day view's columns: each event cut to the day it is drawn
	on, and events that overlap placed side by side, as in Google Calendar.

	→ Packing works per CLUSTER (events linked by overlapping); each event takes the first column free
	  at its start, then widens to the right over columns nothing else uses during its time.
*/

import { addDays, lastsADay, type Day } from '@oxidian/calendar'
import type { Shown } from './occurrences'

/** The shortest an event is drawn, in minutes, so a zero-length event stays clickable. */
export const MIN_DRAWN_MINUTES = 20

/** One timed event's piece on one day. */
export interface DaySegment {
	shown: Shown
	/** Minutes after midnight the piece starts and ends on this day (end up to 1440). */
	start: number
	end: number
	/** The event began on an earlier day (no top edge). */
	fromBefore: boolean
	/** The event goes on into a later day (no bottom edge, no resize handle). */
	intoAfter: boolean
}

/** A segment placed in its day's column. */
export interface PlacedSegment extends DaySegment {
	/** Left edge and width as fractions of the day's column (0–1). */
	left: number
	width: number
}

/**
 * @description The pieces of timed events drawn on `day`.
 * @param day - the day
 * @param shown - occurrences that may touch it; all-day ones, handwriting and timed ones lasting a day or more
 *   (drawn in the all-day row instead) are skipped
 */
export function segmentsOn(day: Day, shown: readonly Shown[]): DaySegment[] {
	const out: DaySegment[] = []
	for (const s of shown) {
		const o = s.occurrence
		if (o.allDay || lastsADay(o) || s.entry.event.ink || o.start > day || o.end < day) continue
		const start = o.start < day ? 0 : (o.startMinutes ?? 0)
		const end = o.end > day ? 1440 : (o.endMinutes ?? 0)
		const startsHere = o.start === day
		// Ends exactly at this midnight: nothing of it is on this day (unless it is a zero-length event here).
		if (end <= start && !(startsHere && end === start)) continue
		// Ending at the next midnight still ends on this day: nothing is drawn on the next one.
		const endsAtNextMidnight = o.end === addDays(day, 1) && o.endMinutes === 0
		out.push({ shown: s, start, end, fromBefore: o.start < day, intoAfter: o.end > day && !endsAtNextMidnight })
	}
	return out
}

/**
 * @description Places overlapping segments side by side.
 * @param segments - one day's segments
 * @returns the same segments with `left` and `width`, ordered by start (then longer first)
 */
export function packColumns(segments: readonly DaySegment[]): PlacedSegment[] {
	const drawnEnd = (s: DaySegment) => Math.max(s.end, s.start + MIN_DRAWN_MINUTES)
	const sorted = [...segments].sort((a, b) => a.start - b.start || drawnEnd(b) - drawnEnd(a))
	const out: PlacedSegment[] = []
	let cluster: { seg: DaySegment; col: number }[] = []
	let clusterEnd = -1

	const flush = () => {
		if (!cluster.length) return
		const cols = Math.max(...cluster.map((c) => c.col)) + 1
		for (const { seg, col } of cluster) {
			// Widen over the columns to the right that nothing in the cluster uses during this event.
			let span = 1
			while (col + span < cols && !cluster.some((o) => o.col === col + span && o.seg.start < drawnEnd(seg) && drawnEnd(o.seg) > seg.start)) span++
			out.push({ ...seg, left: col / cols, width: span / cols })
		}
		cluster = []
		clusterEnd = -1
	}

	for (const seg of sorted) {
		if (seg.start >= clusterEnd) flush()
		// The first column whose events have all ended by this one's start.
		let col = 0
		while (cluster.some((c) => c.col === col && drawnEnd(c.seg) > seg.start)) col++
		cluster.push({ seg, col })
		clusterEnd = Math.max(clusterEnd, drawnEnd(seg))
	}
	flush()
	return out
}

/**
 * @description Rounds minutes to the grid.
 * @param minutes - minutes after midnight (may run past 1440 or below 0 mid-drag)
 * @param step - the grid in minutes; 15 by default
 * @param on - false when Shift is held: no snapping (whole minutes)
 */
export function snap(minutes: number, step = 15, on = true): number {
	return on ? Math.round(minutes / step) * step : Math.round(minutes)
}

/**
 * @description The minute of the day at a height in the hours grid.
 * @param y - pixels from the top of the grid (midnight)
 * @param hourHeight - pixels per hour
 */
export const minutesAtY = (y: number, hourHeight: number): number => (y / hourHeight) * 60

/** Keeps a value inside `lo`–`hi`. */
export const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value))
