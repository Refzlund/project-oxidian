/*
	A new event's draft outliving its editor for a moment (see `EventDraft.savedAs`): the editor has
	closed and the note is written, but no view has read it yet. Plain TS, so it is tested without
	Svelte or Obsidian; the editor modal passes it the store and the app's timer and vault.
*/

import type { EventDraft } from './draft.svelte'

/** How long a saved new event's draft may stand in for its note at most (see `EventDraft.savedAs`). */
export const SAVED_LINGER_MS = 5000

/** Where the draft is kept: `eventDraft` in the app. */
export interface DraftHolder {
	current: EventDraft | null
}

/** What the linger needs from its surroundings. */
export interface LingerHooks {
	setTimeout(run: () => void, ms: number): number
	clearTimeout(id: number): void
	/**
	 * Calls `run` when the note at `path` is deleted (an Undo of the new event); returns what stops
	 * watching.
	 */
	onDelete(path: string, run: () => void): () => void
}

/**
 * @description Keeps the draft drawn as the note it was saved as, until the note is deleted (Undo
 * removes it, and the draft must not stand in for a note that is gone) or `ms` have passed. Each view
 * stops drawing it sooner on its own, once it lists the note (views/draft-view.ts). A newer draft (the
 * next editor) is never cleared by an older linger. Without a draft it does nothing.
 * @param holder - the draft store; its draft is replaced by the lingering copy
 * @param savedAs - the new note's path
 * @param hooks - the timer and the vault's delete event
 * @param ms - the longest the draft lingers
 */
export function lingerSaved(holder: DraftHolder, savedAs: string, hooks: LingerHooks, ms = SAVED_LINGER_MS): void {
	const current = holder.current
	if (!current) return
	const lingering: EventDraft = { ...current, savedAs }
	holder.current = lingering

	let stopWatching = () => {}
	const end = () => {
		hooks.clearTimeout(timer)
		stopWatching()
		if (holder.current === lingering) holder.current = null
	}
	const timer = hooks.setTimeout(end, ms)
	stopWatching = hooks.onDelete(savedAs, end)
}
