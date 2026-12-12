/*
	How one calendar view treats the open editor's draft (editor/draft.svelte.ts): whether it draws it,
	which entry it draws it as, and what a click on an event does. Plain functions, so the rules are
	tested without Svelte or Obsidian; `CalendarModel` and `CalendarBasesView` wire them in.

	→ A saved new event's draft (`EventDraft.savedAs`) stands in for its note only until THIS view is
	  done with it: the view lists the note, or the note is indexed and the view's results still leave
	  it out (its filters exclude it). Once done, the view never draws that draft again, so an Undo
	  that deletes the note doesn't bring the draft back as a ghost for the rest of the linger.
*/

import type { PropertyNames } from '@oxidian/calendar'
import type { TFile } from 'obsidian'
import type { EventDraft } from '../editor/draft.svelte'
import type { CalendarEntry } from '../host'

/** The path the draft's stand-in note gets: no real note can have it. */
export const DRAFT_PATH = '\u0000draft'

/**
 * @description The draft a view should draw, or null: a saved new event's draft is not drawn once the
 * view lists its note (it would be drawn twice) nor once the view is done with it (`settlesDraft`).
 * Any other draft (an editor still open) is always drawn.
 * @param draft - the open editor's draft (`eventDraft.current`)
 * @param settled - the saved draft this view is done with, if any (compared by identity)
 * @param listed - whether the view lists the note at a path now
 */
export function visibleDraft(draft: EventDraft | null, settled: EventDraft | null, listed: (path: string) => boolean): EventDraft | null {
	if (!draft?.savedAs) return draft
	return draft === settled || listed(draft.savedAs) ? null : draft
}

/**
 * @description Whether a data update ends a saved draft's stand-in in this view: the view lists the
 * note, or the note is already indexed and the update still leaves it out, so the view's filters
 * exclude it and it will never be listed. Before the note is indexed, a missing note is only the
 * metadata cache catching up, which is what the draft stands in for.
 * @param draft - the open editor's draft
 * @param listed - whether this update lists the draft's saved note
 * @param indexed - whether the metadata cache has read the saved note's properties
 */
export function settlesDraft(draft: EventDraft | null, listed: boolean, indexed: boolean): boolean {
	return !!draft?.savedAs && (listed || indexed)
}

/**
 * @description The draft as an entry the view expands like a note's. An edited event keeps the colour
 * the view gives the note it stands in for (its "Colour by" value, which differs between views); a
 * new event has none.
 * @param draft - the draft to draw
 * @param replaced - the view's entry for the note being edited, if the view lists it
 * @param names - the view's property lists
 */
export function draftEntry(draft: EventDraft, replaced: CalendarEntry | undefined, names: PropertyNames): CalendarEntry {
	return {
		file: { path: DRAFT_PATH, basename: draft.event.title } as TFile,
		event: draft.event,
		properties: {},
		keys: {},
		names,
		colorValue: replaced?.colorValue ?? null
	}
}

/**
 * @description What a click on an event does: Ctrl/Cmd or a double click opens its note, anything
 * else shows its preview, and the draft does nothing (it is a picture of what is being made; its file
 * is a stand-in).
 * @param isDraft - whether the clicked occurrence is the editor's draft
 * @param withModifier - whether Ctrl/Cmd was held (`Keymap.isModEvent`)
 * @param again - whether this is the second click of a double click on the same occurrence (`isDoubleClick`)
 */
export function clickAction(isDraft: boolean, withModifier: boolean, again = false): 'nothing' | 'open' | 'preview' {
	if (isDraft) return 'nothing'
	return withModifier || again ? 'open' : 'preview'
}

/** How soon a second click must follow the first to make a double click, in milliseconds (the usual system default). */
export const DOUBLE_CLICK_MS = 500

/** One click on an occurrence. */
export interface Click {
	/** Which occurrence (`Shown.key`). */
	key: string
	/** When, in milliseconds (the event's `timeStamp`). */
	at: number
}

/**
 * @description Whether a click is the second of a double click: on the same occurrence as the one
 * before it, and soon enough after it.
 * → NOTE: the views report a click as a tap from their own press handling (see press.ts), which
 *   never sees the browser's `dblclick`, so the double click is measured here instead.
 * @param last - the click before, or null
 * @param now - this click
 */
export function isDoubleClick(last: Click | null, now: Click): boolean {
	if (!last || last.key !== now.key) return false
	const gap = now.at - last.at
	return gap >= 0 && gap <= DOUBLE_CLICK_MS
}

/**
 * @description Follows the clicks on events: whether this one ends a double click, and the click to
 * remember for the next.
 * @param last - the click remembered from before, or null
 * @param now - this click
 * @param trusted - whether a person made it (`isTrusted`): Enter on an event arrives as a made-up
 *   click, and pressing it twice quickly must not open the note, so it neither counts nor is remembered
 * @returns `again` for the second click of a double click; `last`, which a double click uses up so a
 *   third click starts over
 */
export function followClick(last: Click | null, now: Click, trusted: boolean): { again: boolean; last: Click | null } {
	if (!trusted) return { again: false, last: null }
	const again = isDoubleClick(last, now)
	return { again, last: again ? null : now }
}
