/*
	A note's text for one screen (the event page, the edit page): the snapshot's when the note came with it, else asked
	of Kotlin (`noteText`). While the vault on this phone is linked (`VaultSetup.link`), events come without their texts,
	which Kotlin reads from the vault (or, when the vault lacks the note or is behind, fetches from the server) only
	when a screen shows one.

	→ KEY: asked again whenever the screen's note changes (a new snapshot replaces the item), so an edit made
	  elsewhere shows on the next snapshot, as a text inside it would.
*/

import { call } from '#lib/native/index.ts'
import type { NoteItem } from '#lib/native/contract.ts'

/** A note's text as the screen shows it. */
export interface NoteTextView {
	/** The text; undefined while it's asked for, or when the phone has none. */
	readonly text: string | undefined
}

/**
 * @description Follows a screen's note and gives its text: the item's own, else the one Kotlin answers for it. Call it
 * while a component starts (it sets up an effect).
 * @param item - the note shown, read reactively (null while there is none)
 */
export function noteTextOf(item: () => NoteItem | null | undefined): NoteTextView {
	let asked = $state<{ fileId: string; text: string | undefined } | null>(null)

	$effect(() => {
		const note = item()
		if (!note || note.text !== undefined) return
		const fileId = note.fileId
		let current = true
		call('noteText', { fileId }).then(
			(answer) => {
				if (current) asked = { fileId, text: answer.text ?? undefined }
			},
			(error) => {
				// REPORT: the screen shows the note without its text, as for a note the phone has none of.
				console.error('[oxidian-companion] reading a note’s text failed', error)
				if (current) asked = { fileId, text: undefined }
			}
		)
		return () => {
			current = false
		}
	})

	return {
		get text() {
			const note = item()
			if (!note) return undefined
			if (note.text !== undefined) return note.text
			return asked?.fileId === note.fileId ? asked.text : undefined
		}
	}
}
