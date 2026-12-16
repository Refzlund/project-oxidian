/*
	──────────────────────────────
	   Deadlines a view draws
	──────────────────────────────
	Finds the entries that are present deadlines right now (the engine's `deadlineState`), once per
	minute, so a month row asks a map rather than expanding anything itself.

	→ A deadline is drawn as a tag only on the occurrence that's due; its other repetitions stay plain.
*/

import { deadlineState, fromInstant, toInstant, type Day, type DeadlineState } from '@oxidian/calendar'
import { shortDate } from './format'
import type { CalendarEntry } from '../host'
import type { Shown } from './occurrences'

/**
 * @description Each entry that's a present deadline at the given minute, with its state.
 * @param entries - the view's entries
 * @param today - the viewer's day now
 * @param nowMinutes - minutes after midnight now
 * @param zone - the viewer's IANA zone
 */
export function deadlinesByEntry(entries: readonly CalendarEntry[], today: Day, nowMinutes: number, zone: string): Map<CalendarEntry, DeadlineState> {
	const now = toInstant(today, nowMinutes, zone)
	const out = new Map<CalendarEntry, DeadlineState>()
	for (const entry of entries) {
		if (entry.event.deadline === null) continue
		const state = deadlineState(entry.event, now, zone)
		if (state) out.set(entry, state)
	}
	return out
}

/** The deadline a shown occurrence is the due one of, or null for anything else (and for the editor's draft). */
export function deadlineOfShown(byEntry: ReadonlyMap<CalendarEntry, DeadlineState>, shown: Shown): DeadlineState | null {
	if (shown.draft) return null
	const state = byEntry.get(shown.entry)
	return state && state.occurrence.original === shown.occurrence.original ? state : null
}

/** The words a deadline's pop-up opens with, and the text inside its ring. */
export interface DeadlineWords {
	/** "In 2 days · Fri 18 Dec", "Tomorrow · …", "Today", "Now", "2 days late · was due Mon 14 Dec". */
	line: string
	/** "2d", "Today", "Now", "2d" (late, drawn red). */
	ring: string
	/** "Lead-up Tue 1 Dec → Fri 18 Dec". */
	leadUp: string
	/** "88% used". */
	used: string
}

/**
 * @description How a deadline's pop-up words it.
 * @param state - the deadline
 * @param zone - the viewer's zone, for the day the lead-up began
 * @param thisYear - the year now, so dates in it leave the year out
 */
export function deadlineWords(state: DeadlineState, zone: string, thisYear: number): DeadlineWords {
	const due = shortDate(state.occurrence.start, thisYear)
	const days = Math.abs(state.daysLeft)
	const plural = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`
	const lines: Record<DeadlineState['stage'], string> = {
		far: `In ${plural(days)} · ${due}`,
		soon: `In ${plural(days)} · ${due}`,
		near: state.daysLeft === 1 ? `Tomorrow · ${due}` : `In ${plural(days)} · ${due}`,
		today: `Today · ${due}`,
		now: 'Now',
		overdue: `${plural(days)} late · was due ${due}`
	}
	const ring = state.stage === 'today' || state.stage === 'now' ? state.countdown : `${days}d`
	const began = fromInstant(state.presentFrom, zone).day
	return { line: lines[state.stage], ring, leadUp: `Lead-up ${shortDate(began, thisYear)} → ${due}`, used: `${Math.round(state.progress * 100)}% used` }
}

/**
 * @description A note's tasks, counted from Obsidian's cache of its list items: done is any mark but a space.
 * @param items - `CachedMetadata.listItems`
 * @returns the counts, or null when the note has no tasks
 */
export function taskCount(items: readonly { task?: string }[] | undefined): { done: number; total: number } | null {
	const tasks = (items ?? []).filter((item) => item.task !== undefined)
	if (!tasks.length) return null
	return { done: tasks.filter((item) => item.task !== ' ').length, total: tasks.length }
}
