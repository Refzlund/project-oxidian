/*
	──────────────────────────────
	     Laying out a week row
	──────────────────────────────
	Where each event goes in one row of the month (or the week view's all-day row): bars for all-day
	and multi-day events, packed into lanes so they stretch across days without overlapping; then
	timed events in the lanes each day has left; then "+N more" where a day runs out of room.

	→ A bar keeps ONE lane across the whole row, so it reads as one stripe; where a day hides that lane
	  behind "+N more", the bar is cut into the segments that stay visible.
	→ Handwriting (`Ink: true`) never takes a lane: it is drawn behind the day, so it's listed apart.
	→ The open editor's draft (`Shown.draft`) goes before all of that, timed or not, so it is drawn on
	  every day it covers however full the day is.
*/

import { daysBetween, type Day } from '@oxidian/calendar'
import { lastsADay } from '@oxidian/calendar'
import { lastDayOf, spansDays, type Shown } from './occurrences'

/** A bar's visible stretch in one row. */
export interface BarSegment {
	shown: Shown
	lane: number
	/** First and last column it covers (inclusive). */
	startCol: number
	endCol: number
	/** The event goes on before this segment (an earlier row or a hidden day), so its left end is open. */
	continuesBefore: boolean
	/** The event goes on after this segment, so its right end is open. */
	continuesAfter: boolean
}

/** A timed event on one day. */
export interface DayItem {
	shown: Shown
	lane: number
	col: number
}

/** One row's layout. */
export interface RowLayout {
	bars: BarSegment[]
	items: DayItem[]
	/** Per column: how many events "+N more" stands for (0 when all fit). */
	more: number[]
	/** Per column: the lanes drawn before "+N more" (the lane "+N more" sits in, when there is one). */
	visibleLanes: number[]
	/** Per column: handwriting drawn behind the day. */
	ink: Shown[][]
	/** The most lanes any column wanted, for rows that grow to fit (the week view's all-day row). */
	lanesWanted: number
}

/**
 * @description Whether an occurrence is drawn as a bar (all-day, or lasting into another day) rather
 * than as a timed line with its start time.
 */
export const isBar = (shown: Shown): boolean => shown.occurrence.allDay || spansDays(shown.occurrence)

/**
 * @description Lays out one row of days.
 * @param days - the row's days, one column each, consecutive
 * @param shown - every occurrence touching the row, in `compareShown` order
 * @param capacity - lanes that fit in a day below its number; Infinity for a row that grows
 * @param timed - whether timed one-day events take lanes too (false in the week view's all-day row, which
 *   then holds only all-day entries and timed ones lasting a day or more; shorter ones are in the hours)
 */
export function layoutRow(days: readonly Day[], shown: readonly Shown[], capacity: number, timed = true): RowLayout {
	const cols = days.length
	const first = days[0]
	const last = days[cols - 1]
	const col = (day: Day) => daysBetween(first, day)
	// taken[c] holds the lanes in use on column c.
	const taken: Set<number>[] = Array.from({ length: cols }, () => new Set<number>())
	const ink: Shown[][] = Array.from({ length: cols }, () => [])

	const bars: { shown: Shown; lane: number; startCol: number; endCol: number }[] = []
	const singles: Shown[] = []
	for (const s of shown) {
		const o = s.occurrence
		if (o.start > last || lastDayOf(o) < first) continue
		if (s.entry.event.ink) {
			const c = col(o.start < first ? first : o.start)
			ink[c].push(s)
			continue
		}
		if (timed ? isBar(s) : o.allDay || lastsADay(o)) {
			const startCol = Math.max(0, col(o.start))
			const endCol = Math.min(cols - 1, col(lastDayOf(o)))
			bars.push({ shown: s, lane: -1, startCol, endCol })
		} else if (timed) singles.push(s)
	}

	// The editor's draft is laid out before everything else, bars AND timed one-day events, so it takes
	// the top lanes of its days and stays on screen however busy they are (a timed draft placed after
	// the bars landed behind "+N more"). Then earlier start first, then the longer bar, so long bars
	// settle in the top lanes as in Google; timed events take what is left.
	bars.sort((a, b) => Number(!!b.shown.draft) - Number(!!a.shown.draft) || a.startCol - b.startCol || b.endCol - b.startCol - (a.endCol - a.startCol))
	const items: DayItem[] = []
	/** Per column: the lowest lane count that shows every draft on it (0 when it has none). */
	const draftLanes: number[] = Array(cols).fill(0)
	const placeBar = (bar: (typeof bars)[number]) => {
		let lane = 0
		while (rangeTaken(taken, bar.startCol, bar.endCol, lane)) lane++
		bar.lane = lane
		for (let c = bar.startCol; c <= bar.endCol; c++) {
			taken[c].add(lane)
			if (bar.shown.draft) draftLanes[c] = Math.max(draftLanes[c], lane + 1)
		}
	}
	const placeSingle = (s: Shown) => {
		const c = col(s.occurrence.start)
		let lane = 0
		while (taken[c].has(lane)) lane++
		taken[c].add(lane)
		if (s.draft) draftLanes[c] = Math.max(draftLanes[c], lane + 1)
		items.push({ shown: s, lane, col: c })
	}
	for (const bar of bars) if (bar.shown.draft) placeBar(bar)
	for (const s of singles) if (s.draft) placeSingle(s)
	for (const bar of bars) if (!bar.shown.draft) placeBar(bar)
	for (const s of singles) if (!s.draft) placeSingle(s)

	const visibleLanes: number[] = []
	const more: number[] = []
	let lanesWanted = 0
	for (let c = 0; c < cols; c++) {
		const wanted = taken[c].size ? Math.max(...taken[c]) + 1 : 0
		lanesWanted = Math.max(lanesWanted, wanted)
		// A full day gives its last lane to "+N more", except to a draft that needs it: while the
		// editor is open the draft is what matters, and the day's full list is one click away after.
		const visible = wanted <= capacity ? wanted : Math.max(Math.min(capacity, draftLanes[c]), capacity - 1, 0)
		visibleLanes.push(visible)
		let hidden = 0
		for (const lane of taken[c]) if (lane >= visible) hidden++
		more.push(hidden)
	}

	const segments: BarSegment[] = []
	for (const bar of bars) {
		const o = bar.shown.occurrence
		let runStart = -1
		for (let c = bar.startCol; c <= bar.endCol + 1; c++) {
			const visible = c <= bar.endCol && bar.lane < visibleLanes[c]
			if (visible && runStart < 0) runStart = c
			if (!visible && runStart >= 0) {
				segments.push({
					shown: bar.shown,
					lane: bar.lane,
					startCol: runStart,
					endCol: c - 1,
					continuesBefore: runStart > bar.startCol || o.start < first,
					continuesAfter: c - 1 < bar.endCol || lastDayOf(o) > last
				})
				runStart = -1
			}
		}
	}

	return { bars: segments, items: items.filter((i) => i.lane < visibleLanes[i.col]), more, visibleLanes, ink, lanesWanted }
}

/** Whether `lane` is in use on any column from `from` to `to`. */
function rangeTaken(taken: Set<number>[], from: number, to: number, lane: number): boolean {
	for (let c = from; c <= to; c++) if (taken[c].has(lane)) return true
	return false
}
