/*
	The event the editor has open, as it reads right now, for the calendar views to draw behind it (a
	dashed "template" of the new event, or the event being edited as it will be). The editor writes it
	on every change and clears it when it closes; the views only read it.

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
}

/** See the file note. */
class DraftStore {
	current = $state.raw<EventDraft | null>(null)
}

/** The open editor's draft; null when no editor is open (or it shows no draft). */
export const eventDraft = new DraftStore()

/** The path the draft's stand-in note gets: no real note can have it. */
export const DRAFT_PATH = '\u0000draft'
