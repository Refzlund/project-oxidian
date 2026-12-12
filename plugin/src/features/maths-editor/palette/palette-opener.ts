/*
	──────────────────────────────
	   Opening the maths palette from elsewhere
	──────────────────────────────
	The formatting bar's "maths" item opens the palette while it is on (Tasks/Maths editor in notes.md,
	"Maths palette"), and does what it always did while it is off. Each editor's palette button says here
	how to open it (`palette-button.ts`). A module of its own, importing nothing at run time, so the
	formatting bar reaches the palette without loading the maths editor.

	→ NOTE: it also records each editor's open popover (`palettePopoverOf`), for a drawing's text editor,
	  which would otherwise end editing when the popover's search takes the focus.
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

/** Each editor's open palette popover, when it stands outside the editor's element (in a drawing). */
const popovers = new WeakMap<EditorView, HTMLElement>()

/**
 * @description Records an editor's open palette popover, or that it closed. Side effect: the record
 * `palettePopoverOf` reads.
 * @param view - the editor a pick from the popover goes into
 * @param popover - the popover's element; null once it closed
 */
export function setPalettePopover(view: EditorView, popover: HTMLElement | null) {
	if (popover) popovers.set(view, popover)
	else popovers.delete(view)
}

/**
 * @description An editor's open palette popover. A drawing's text editor counts the focus in it as its own
 * (its search), as it does its floating maths field's (`drawings/markdown-editor.ts`).
 * @param view - the editor
 * @returns the popover's element, or null while none is open
 */
export const palettePopoverOf = (view: EditorView): HTMLElement | null => popovers.get(view) ?? null
