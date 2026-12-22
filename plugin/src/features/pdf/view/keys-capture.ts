import type { Component } from 'obsidian'
import { followWindow } from '../../../shared/follow-window'
import type { PdfKeyHandler } from './extensions'

/*
	──────────────────────────────
	   Keys before the editor
	──────────────────────────────
	The drawing editor stops every key that reaches it (`DrawingHost`'s GOTCHA), so the PDF view's own bare
	keys (Z back, held U, 1–6 over selected text) are heard here first, in the capture phase on the element
	around it. Handlers are asked in order; the first to take a key stops it.

	→ KEY: a handler that took a key pressed always hears it let go, once, wherever that happens: a held key (U) would
	  otherwise stay held. It may be let go with the focus outside the element (pressed in the page sidebar, whose keys
	  `drawings/keep-keys.ts` hands on, or the focus moved meanwhile), in a field, with a modifier pressed since, or
	  unheard in another window: then it's told with a plain release of the key, no field or modifier in the way.
*/

/** A key's place on the keyboard: the same as it's let go as when pressed, whatever Shift did to its letter meanwhile. */
const placeOf = (e: KeyboardEvent) => e.code || e.key.toLowerCase()

export class KeyCapture {
	#handlers: PdfKeyHandler[] = []
	/** The keys pressed now that a handler took, by their place on the keyboard: which one took it, and the key. */
	#held = new Map<string, { handler: PdfKeyHandler; key: string }>()

	constructor(private el: HTMLElement) {}

	/** Adds a handler after those already there; returns a remover. */
	add(handler: PdfKeyHandler): () => void {
		this.#handlers = [...this.#handlers, handler]
		return () => (this.#handlers = this.#handlers.filter((h) => h !== handler))
	}

	/** Starts listening on the element, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		owner.registerDomEvent(this.el, 'keydown', (e) => this.#key(e, true), { capture: true })
		owner.registerDomEvent(this.el, 'keyup', (e) => this.#key(e, false), { capture: true })
		owner.register(
			followWindow(this.el, (win) => {
				// (Let go on the element: its own listener, above, asks the handlers as ever.)
				const released = (e: KeyboardEvent) => {
					if (!this.el.contains(e.target as Node | null)) this.#release(placeOf(e))
				}
				const left = () => {
					for (const place of [...this.#held.keys()]) this.#release(place)
				}
				win.addEventListener('keyup', released, true)
				win.addEventListener('blur', left)
				return () => {
					win.removeEventListener('keyup', released, true)
					win.removeEventListener('blur', left)
				}
			})
		)
	}

	#key(e: KeyboardEvent, down: boolean): void {
		const place = placeOf(e)
		const taker = this.#handlers.find((handler) => handler(e, down))
		if (down && taker) this.#held.set(place, { handler: taker, key: e.key })
		else if (!down && this.#held.get(place)?.handler === taker) this.#held.delete(place)
		// (Taken as it was pressed, and by nobody, or another, as it was let go.)
		else if (!down) this.#release(place)
		if (!taker) return
		e.preventDefault()
		e.stopPropagation()
	}

	/** Tells the handler that took a key that it was let go; nothing when none did. */
	#release(place: string): void {
		const held = this.#held.get(place)
		if (!held) return
		this.#held.delete(place)
		const Key = (this.el.ownerDocument.defaultView as (Window & typeof globalThis) | null)?.KeyboardEvent ?? KeyboardEvent
		held.handler(new Key('keyup', { key: held.key, code: place }), false)
	}
}
