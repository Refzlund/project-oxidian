/*
	──────────────────────────────
	     The week's time grid
	──────────────────────────────
	Lays out one day's timed occurrences: each becomes a block from its start to its end (clipped
	to the day), and overlapping blocks sit side by side in columns, as in Google's week view.
	Pure, in minutes; the view multiplies by its pixels per minute.

	→ KEY: a timed occurrence lasting a day or more (`lastsADay`) isn't a block: it goes in the all-day row,
	  its start time on its first day and its end time on its last (`allDayRow`). A trip from 03:00 one day to
	  11:00 a week later otherwise filled every hour of every day. One under a day that crosses midnight
	  (22:00 to 20:00) stays a block on both days. The owner's rule; `lastsADay` lives in the shared
	  engine (packages/calendar/src/expand.ts), so Obsidian's week view and this one agree.
*/

import { lastsADay, type Day } from '@oxidian/calendar'
import type { Placed } from './entries'

/** An occurrence in a day's all-day row. */
export interface AllDayChip {
	placed: Placed
	/** Its start time, minutes after midnight, on a timed occurrence's first day; else null. */
	from: number | null
	/** Its end time, minutes after midnight, on a timed occurrence's last day; else null. */
	until: number | null
}

/**
 * @description One day's all-day row: the all-day occurrences and the timed ones lasting a day or more
 * ([lastsADay]), in the order given.
 * @param placed - occurrences touching the day (`byDay`)
 * @param day - the day
 */
export function allDayRow(placed: readonly Placed[], day: Day): AllDayChip[] {
	const chips: AllDayChip[] = []
	for (const p of placed) {
		const o = p.occ
		if (!o.allDay && !lastsADay(o)) continue
		const from = !o.allDay && o.start === day ? (o.startMinutes ?? 0) : null
		const until = !o.allDay && o.end === day ? (o.endMinutes ?? 0) : null
		chips.push({ placed: p, from, until })
	}
	return chips
}

/** A block on one day's column. */
export interface Block {
	placed: Placed
	/** Minutes after the day's midnight, clipped to 0–1440. */
	top: number
	bottom: number
	/** Its column within its cluster of overlapping blocks, 0-based. */
	column: number
	/** How many columns its cluster has. */
	columns: number
	/** True when the occurrence started on an earlier day / ends on a later one. */
	continuesBefore: boolean
	continuesAfter: boolean
}

/** The shortest a block is drawn, so a 5-minute event can still be tapped. */
export const MIN_BLOCK_MINUTES = 20

/**
 * @description One day's timed blocks with their columns.
 * @param placed - occurrences touching the day (all-day ones, and timed ones lasting a day or more, are skipped:
 *   they're the all-day row's, [allDayRow])
 * @param day - the day
 */
export function layoutDay(placed: readonly Placed[], day: Day): Block[] {
	const blocks: Block[] = []
	for (const p of placed) {
		const o = p.occ
		if (o.allDay || lastsADay(o) || o.start > day || o.end < day) continue
		const top = o.start < day ? 0 : (o.startMinutes ?? 0)
		const bottom = o.end > day ? 1440 : (o.endMinutes ?? 0)
		if (bottom <= top && !(o.start === day && o.end === day)) continue
		blocks.push({ placed: p, top, bottom: Math.max(bottom, top + 1), column: 0, columns: 1, continuesBefore: o.start < day, continuesAfter: o.end > day })
	}
	blocks.sort((a, b) => a.top - b.top || b.bottom - a.bottom)
	// Clusters: runs of blocks each overlapping the run so far (drawn heights count, so short blocks don't cover each other).
	let cluster: Block[] = []
	let clusterEnd = -1
	const close = () => {
		const ends: number[] = []
		for (const block of cluster) {
			const free = ends.findIndex((end) => end <= block.top)
			const column = free === -1 ? ends.length : free
			ends[column] = Math.max(block.bottom, block.top + MIN_BLOCK_MINUTES)
			block.column = column
		}
		for (const block of cluster) block.columns = ends.length
		cluster = []
	}
	for (const block of blocks) {
		if (cluster.length && block.top >= clusterEnd) close()
		cluster.push(block)
		clusterEnd = Math.max(cluster.length === 1 ? 0 : clusterEnd, block.bottom, block.top + MIN_BLOCK_MINUTES)
	}
	close()
	return blocks
}

/** Rounds minutes to the nearest `step` (15 by default), within 0–1440. */
export function snapMinutes(minutes: number, step = 15): number {
	return Math.min(1440, Math.max(0, Math.round(minutes / step) * step))
}
