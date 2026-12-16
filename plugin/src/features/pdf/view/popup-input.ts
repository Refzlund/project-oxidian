import { colourForKey } from './highlight-colours'

/*
	──────────────────────────────
	   Keys and presses for the pop-up
	──────────────────────────────
	What a key or the end of a press means to the selection pop-up (`highlighter.ts` acts on it): 1–6 pick a
	colour, Delete and Backspace delete what was clicked, Escape closes, Ctrl/Cmd+Shift+C copies an embed of the
	selection's region (design → Keys: as it copies a frame's embed in drawings). Pure, so it's tested apart
	from the pop-up's markup.

	→ KEY: a key typed into a field (the pop-up's colour input, a text box) is the field's.
	→ KEY: a press that ends on the pop-up itself (a button pressed) isn't the end of a text selection: read
	  as one, the selection still there would open the pop-up again right after the button closed it.
*/

/** What a key does to what the pop-up acts on. */
export type PopupKeyAction =
	/** 1–6: mark the selected text in a colour, or recolour the highlight clicked. */
	| { kind: 'colour'; colour: string }
	/** Delete or Backspace: delete what was clicked. */
	| { kind: 'delete' }
	/** Escape: close the pop-up. */
	| { kind: 'close' }
	/** Ctrl/Cmd+Shift+C: copy an embed of the selection's region. */
	| { kind: 'copy-embed' }

/** Where keys belong to what they're typed into. */
const fields = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]'

/**
 * What a key pressed while the pop-up is open does; null when it isn't the pop-up's (it goes on to the editor).
 * @param open - what the pop-up acts on allows: colours (text, a highlight) and deleting (something clicked)
 */
export function popupKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'>, open: { colours: boolean; deletes: boolean }): PopupKeyAction | null {
	if ((e.target as Element | null)?.closest?.(fields)) return null
	const mod = e.ctrlKey || e.metaKey
	if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') return { kind: 'copy-embed' }
	if (mod || e.altKey) return null

	const colour = open.colours ? colourForKey(e.key) : null
	if (colour) return { kind: 'colour', colour }
	if ((e.key === 'Delete' || e.key === 'Backspace') && open.deletes) return { kind: 'delete' }
	if (e.key === 'Escape') return { kind: 'close' }
	return null
}

/**
 * Whether a press that ended on `target` may have ended a text selection: not one on the pop-up, nor on a mark's
 * handles (`mark-handles.ts`, `rect-handles.ts`), which drag what's selected rather than let go of it.
 */
export const pressEndsSelection = (target: EventTarget | null): boolean => !(target as Element | null)?.closest?.('.oxidian-pdf-popup, .oxidian-pdf-handles')
