/*
	──────────────────────────────
	   Deadlines the screens show
	──────────────────────────────
	Which entries are present deadlines now (the engine's `deadlineState`), and how the event page words
	one, matching the desktop's pop-up and Event card (plugin/src/features/calendar/views/deadlines.ts and
	card/card-summary.ts) in the app's own date style.

	→ KEY: a deadline is shown only on the occurrence that's DUE; its other repetitions stay plain, as on
	  the desktop.
	→ KEY: only a one-day entry that doesn't repeat can be overdue (the engine decides; see deadline.ts).
*/

import { deadlineState, fromInstant, type DeadlineState } from '@oxidian/calendar'
import { tasks } from '../note/tasks'
import type { Entry, Placed } from './entries'
import { dayText } from './format'

/**
 * @description Each entry that's a present deadline at `now`, with its state.
 * @param entries - every entry read (Ink notes are skipped)
 * @param now - the moment (ms)
 * @param zone - the phone's IANA zone; days are counted in it
 * @returns file id → the deadline's state
 */
export function deadlinesByFile(entries: readonly Entry[], now: number, zone: string): Map<string, DeadlineState> {
	const out = new Map<string, DeadlineState>()
	for (const entry of entries) {
		if (entry.event.deadline === null || entry.event.ink) continue
		const state = deadlineState(entry.event, now, zone)
		if (state) out.set(entry.item.fileId, state)
	}
	return out
}

/**
 * @description The deadline an occurrence is the due one of, or null for anything else.
 * @param byFile - `deadlinesByFile`'s map
 * @param placed - the occurrence drawn
 */
export function deadlineOfPlaced(byFile: ReadonlyMap<string, DeadlineState>, placed: Placed): DeadlineState | null {
	const state = byFile.get(placed.entry.item.fileId)
	return state && state.occurrence.original === placed.occ.original ? state : null
}

/** How the event page words a deadline. */
export interface DeadlineWords {
	/** "In 2 days · Fri, Dec 18", "Tomorrow · …", "Today · …", "Now", "2 days late · was due Mon, Dec 14". */
	line: string
	/** The text inside the ring: "2d", "Today", "Now" ("2d" too when late; the ring is red then). */
	ring: string
	/** "Lead-up Tue, Dec 1 → Fri, Dec 18". */
	leadUp: string
	/** "88% used". */
	used: string
}

/**
 * @description How a deadline is worded on the event page, as the desktop's pop-up words it.
 * @param state - the deadline
 * @param zone - the phone's zone, for the day the lead-up began
 * @param thisYear - the year now, so dates in it leave the year out
 */
export function deadlineWords(state: DeadlineState, zone: string, thisYear: number): DeadlineWords {
	const due = dayText(state.occurrence.start, thisYear)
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
	return { line: lines[state.stage], ring, leadUp: `Lead-up ${dayText(began, thisYear)} → ${due}`, used: `${Math.round(state.progress * 100)}% used` }
}

/** The banner an overdue deadline's page opens with, as the desktop's Event card shows it. */
export interface OverdueBanner {
	/** "2d late". */
	late: string
	/** "Was due Mon, Dec 14". */
	due: string
	/** "The lead-up started Mon, Dec 7". */
	leadUp: string
}

/**
 * @description The overdue banner for a deadline, or null when it isn't overdue.
 * @param state - the deadline (null when the entry isn't a present deadline)
 * @param zone - the phone's zone
 * @param thisYear - the year now
 */
export function overdueBanner(state: DeadlineState | null, zone: string, thisYear: number): OverdueBanner | null {
	if (state?.stage !== 'overdue') return null
	return {
		late: state.countdown,
		due: `Was due ${dayText(state.occurrence.start, thisYear)}`,
		leadUp: `The lead-up started ${dayText(fromInstant(state.presentFrom, zone).day, thisYear)}`
	}
}

/**
 * @description A note's to-dos counted from its text as the server counts them (`- [ ]` open, `- [x]` done;
 * none inside code fences).
 * @param text - the note's text, or undefined when the phone doesn't have it
 * @returns the counts, or null when the note has no to-dos (or no text)
 */
export function taskCount(text: string | undefined): { done: number; total: number } | null {
	const all = text ? tasks(text) : []
	if (!all.length) return null
	return { done: all.filter((t) => t.done).length, total: all.length }
}
