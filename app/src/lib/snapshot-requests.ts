/*
	──────────────────────────────
	   Which snapshot answer wins
	──────────────────────────────
	The store asks the native side for the snapshot from several places at once (a 5-second poll, a
	`changed` event, an edit, a calendar switch), and the answers can come back in any order. These two
	decisions keep a slow, older answer from undoing a newer one, and a poll from ignoring a real change.

	→ KEY: a calendar switch's answer ALWAYS applies (it carries the switch itself), and makes every answer
	  already on its way stale: they were asked before the switch and still show the old calendar.
*/

import type { Snapshot } from './native/contract'

/** Numbers snapshot requests, so only the newest one's answer is kept. */
export class SnapshotRequests {
	#last = 0

	/** A new request; its answer is kept only while no newer request has started (`keeps`). */
	start(): number {
		return ++this.#last
	}

	/** True when the answer to `request` is still the newest asked for. */
	keeps(request: number): boolean {
		return request === this.#last
	}

	/** An answer that must win (a calendar switch) has come: every request already under way is stale now. */
	overrule(): void {
		this.#last++
	}
}

/** What identifies the calendar a snapshot shows: the pref, and the view shown (none in folder mode). */
const calendarKey = (snapshot: Snapshot) => {
	const calendar = snapshot.calendar
	return JSON.stringify([calendar?.pref ?? null, calendar?.shown?.base ?? null, calendar?.shown?.view ?? null])
}

/**
 * @description True when a polled snapshot differs from the one shown enough to replace it: newer data,
 * another number of notes, or another calendar (the pref, or the view it resolves to, changed without the
 * data's time moving: a switch, or a base edited elsewhere).
 * → NOTE: keeping the old object when nothing changed keeps every derived value (entries, deadlines).
 */
export function snapshotChanged(current: Snapshot, next: Snapshot): boolean {
	return next.updated !== current.updated || next.events.length !== current.events.length || calendarKey(next) !== calendarKey(current)
}
