/*
	The event the editor has open, as it reads right now, for the calendar views to draw behind it (a
	dashed "template" of the new event, or the event being edited as it will be). The editor writes it
	on every change and clears it when it closes (a saved new event's a moment later, see `savedAs`);
	the views only read it.

	→ One store for the whole app: one editor is open at a time, and every calendar view on screen
	  shows the same draft.
*/

import type { CalEvent } from '@oxidian/calendar'

/** What the views draw for the open editor. */
export interface EventDraft {
	/** The form read as an event. */
	event: CalEvent
	/** The note being edited (its path), hidden while its draft stands in for it; null for a new event. */
	replaces: string | null
	/**
	 * The note a new event was just saved as. The editor has closed, but the views have not read the note
	 * yet (Obsidian's metadata cache and the base catch up a moment later), so the draft stays drawn and
	 * the event never blinks out: in each view until it lists the note or finds its filters leave it out
	 * (views/draft-view.ts), and anywhere until the note is deleted or `SAVED_LINGER_MS` has passed
	 * (draft-linger.ts).
	 */
	savedAs?: string
}

/** See the file note. */
class DraftStore {
	current = $state.raw<EventDraft | null>(null)
}

/** The open editor's draft; null when no editor is open (or it shows no draft). */
export const eventDraft = new DraftStore()
