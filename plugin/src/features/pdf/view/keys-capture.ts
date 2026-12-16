import type { Component } from 'obsidian'
import type { PdfKeyHandler } from './extensions'

/*
	──────────────────────────────
	   Keys before the editor
	──────────────────────────────
	The drawing editor stops every key that reaches it (`DrawingHost`'s GOTCHA), so the PDF view's own bare
	keys (Z back, held U, 1–6 over selected text) are heard here first, in the capture phase on the element
	around it. Handlers are asked in order; the first to take a key stops it.
*/

export class KeyCapture {
	#handlers: PdfKeyHandler[] = []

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
	}

	#key(e: KeyboardEvent, down: boolean): void {
		for (const handler of this.#handlers) {
			if (!handler(e, down)) continue
			e.preventDefault()
			e.stopPropagation()
			return
		}
	}
}
