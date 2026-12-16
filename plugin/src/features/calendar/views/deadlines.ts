/*
	──────────────────────────────
	   Deadlines a view draws
	──────────────────────────────
	Finds the entries that are present deadlines right now (the engine's `deadlineState`), once per
	minute, so a month row asks a map rather than expanding anything itself.

	→ A deadline is drawn as a tag only on the occurrence that's due; its other repetitions stay plain.
*/

import { deadlineState, toInstant, type Day, type DeadlineState } from '@oxidian/calendar'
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
