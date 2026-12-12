/*
	──────────────────────────────
	   Opening the maths palette from elsewhere
	──────────────────────────────
	The formatting bar's "maths" item opens the palette while it is on (Tasks/Maths editor in notes.md,
	"Maths palette"), and does what it always did while it is off. Each editor's palette button says here
	how to open it (`palette-button.ts`). A module of its own, importing nothing at run time, so the
	formatting bar reaches the palette without loading the maths editor.
*/

import type { EditorView } from '@codemirror/view'

/** Each editor's palette button: opens its popover, or says it isn't shown (the setting off, Source mode, …). */
const openers = new WeakMap<EditorView, () => boolean>()

/**
 * @description Says how an editor's palette opens, or that it has none any more. Side effect: the record
 * `openPalette` reads.
 * @param view - the note's editor the palette button is on
 * @param open - opens the popover, returning whether the button is shown; null when the button goes
 */
export function setPaletteOpener(view: EditorView, open: (() => boolean) | null) {
	if (open) openers.set(view, open)
	else openers.delete(view)
}

/**
 * @description Opens an editor's maths palette, when it shows one. Side effect: the popover.
 * @param view - the note's editor
 * @returns whether the palette was there to open: false while it is off, so the caller does what it did before
 */
export const openPalette = (view: EditorView): boolean => openers.get(view)?.() ?? false
