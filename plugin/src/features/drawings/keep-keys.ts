import { followWindow } from '../../shared/follow-window'
import { isModifierAlone } from '../../shared/modifier-keys'
import { isField } from './fields'

/*
	──────────────────────────────
	   Keys that lost the editor
	──────────────────────────────
	The editor hears its keys while the focus is in it, and the focus leaves it without the person going anywhere:
	the browser drops it to the page (`body`) when what had it is taken away or turned off (a comment card closing,
	Undo with nothing left to undo), and when a press lands on something that takes no focus (the view's header, its
	tab). Then a key such as T went nowhere until the canvas was pressed again (2026-12-21, Arthur: "I press T,
	nothing happens"). So a key nobody took comes here last, and is handed to the editor when it is its own.

	→ KEY: handed over only when the key has nowhere else to go: nothing has the focus, and the editor's view is the
	  active one, or the editor (inside a note) had the focus last and nothing outside it was pressed since. Never
	  from a field, another pane, or while a menu, a modal or a suggestion list is open.
	→ GOTCHA: having had the focus last isn't enough: going to another tab or pane from the keyboard (Ctrl+Tab) presses and
	  focuses nothing, and Delete then deleted what was selected in the drawing left behind, out of sight. So the
	  editor must also be on screen, in the leaf Obsidian has active (`inUse`).
	→ KEY: also a letter or digit pressed on a button that isn't the editor's but is on its view: a comment card's, which
	  keeps its keys from the editor, or the page sidebar's. The keys that mean something on a button (Enter, Space,
	  Tab, Escape, the arrows, Delete) stay the button's.
	→ GOTCHA: at the key, not when the focus is lost: there may be no `focusout` for an element taken away, and taking the
	  focus back at once would take it from whatever the press was about to focus.
*/

/** What `keepKeys` needs to know of the editor. */
export interface KeysHost {
	/** The view the editor fills, all of it (its header too), while it's the active one; null otherwise, or without one. */
	activeView(): HTMLElement | null
}

/** What takes the keys while it's open, wherever the focus is. */
const inTheWay = '.modal-container, .prompt, .menu, .suggestion-container'

/** A letter, digit or sign on its own (or with Shift): what picks a tool. */
const isBareCharacter = (e: KeyboardEvent) => e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey

/**
 * Hands the editor the keys that are its own but don't reach it (see the file's notes).
 * @param root - the editor's element, focusable, which hears its keys
 * @returns what stops it
 */
export function keepKeys(root: HTMLElement, host: KeysHost): () => void {
	/** The editor had the focus last, and nothing outside it was pressed since. */
	let had = root.contains(root.ownerDocument.activeElement)

	const focused = (e: FocusEvent) => (had = root.contains(e.target as Node))
	const pressed = (e: Event) => {
		if (!root.contains(e.target as Node)) had = false
	}

	/** The editor is on screen, in the active leaf (or in none: a hover pop-up). */
	const inUse = () => root.getClientRects().length > 0 && (root.closest('.workspace-leaf')?.classList.contains('mod-active') ?? true)

	/** The key again, on the editor itself; whether it was used is told back to the one pressed. */
	const send = (e: KeyboardEvent) => {
		const { key, code, location, ctrlKey, shiftKey, altKey, metaKey, repeat } = e
		const Key = (root.ownerDocument.defaultView as Window & typeof globalThis).KeyboardEvent
		if (!root.dispatchEvent(new Key('keydown', { key, code, location, ctrlKey, shiftKey, altKey, metaKey, repeat, bubbles: true, cancelable: true }))) e.preventDefault()
	}

	const lost = (e: KeyboardEvent) => {
		const doc = root.ownerDocument
		if (e.defaultPrevented || e.isComposing || doc.querySelector(inTheWay)) return
		const at = e.target as Element | null
		const view = host.activeView()
		if (at === doc.body || at === doc.documentElement || !at) {
			// (Tab goes on from where the person was.)
			if ((!view && !(had && inUse())) || e.key === 'Tab') return
			const chord = e.ctrlKey || e.metaKey
			// (Copying what's selected elsewhere on the page stays that.)
			if (chord && selectedElsewhere()) return
			root.focus({ preventScroll: true })
			// (Obsidian has asked its shortcuts about a chord already, the view's own among them; the next one lands here.)
			if (!chord && !isModifierAlone(e)) send(e)
			return
		}
		if (view?.contains(at) && !root.contains(at) && !isField(at) && isBareCharacter(e)) send(e)
	}

	/** Text selected on the page, outside the editor. */
	const selectedElsewhere = () => {
		const selection = root.ownerDocument.getSelection()
		return !!selection && !selection.isCollapsed && !root.contains(selection.anchorNode)
	}

	/** A key on a comment card (or whatever else the host shows above the canvas), before the card keeps it. */
	const onOverlay = (e: KeyboardEvent) => {
		const at = e.target as Element | null
		if (!at?.closest?.('.oxidian-drawing-overlay') || isField(at) || !isBareCharacter(e) || e.defaultPrevented) return
		e.stopPropagation()
		send(e)
	}

	root.addEventListener('keydown', onOverlay, true)
	const stop = followWindow(root, (win) => {
		const doc = win.document
		doc.addEventListener('focusin', focused)
		doc.addEventListener('pointerdown', pressed, true)
		// (The window, as the key bubbles: after everything that might take it.)
		win.addEventListener('keydown', lost)
		return () => {
			doc.removeEventListener('focusin', focused)
			doc.removeEventListener('pointerdown', pressed, true)
			win.removeEventListener('keydown', lost)
		}
	})
	return () => {
		root.removeEventListener('keydown', onOverlay, true)
		stop()
	}
}
