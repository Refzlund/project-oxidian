import type { Component } from 'obsidian'
import type { DisplayPoint } from '../core/coords'

/*
	──────────────────────────────
	   Clicks on what the pages draw
	──────────────────────────────
	The page layer draws things the editor doesn't know (the PDF's own links, highlights, *quoted in* badges),
	under the editor's canvas. Their hovers and clicks are heard here, in the capture phase on the element
	around the editor, before the editor sees them: a click one of them takes never reaches the editor.

	→ KEY: a click that ends a drag (moved more than 4 px from its press) is nobody's: it was a pan, a marquee
	  or a stroke.
	→ NOTE: the editor's own chrome (bars, buttons, fields, the find bar, the pop-ups) is left alone.
*/

/** Something drawn on the pages that answers hovers and clicks (the view's links, highlights, badges). */
export interface PagePointerHandler {
	/** Whether the pointer is over something of this handler's: the cursor becomes a pointer then. */
	hover?(e: PointerEvent, world: DisplayPoint): boolean
	/** A click (not a drag's end) at a world point; true when taken (the editor doesn't see it). */
	click?(e: MouseEvent, world: DisplayPoint): boolean
}

/** The editor's chrome, which keeps its own presses. */
const chrome = 'button, input, textarea, select, [contenteditable], .oxidian-drawing-corner, .oxidian-format-bar, .oxidian-pdf-find, .oxidian-pdf-popup, .menu'

/** How far a press may move and still end in a click (screen pixels). */
const clickSlop = 4

export class PagePointer {
	#handlers: PagePointerHandler[] = []
	#press: { x: number; y: number } | null = null

	/**
	 * @param el - the element around the editor
	 * @param worldAt - the world point under client coordinates; null before the pages show
	 */
	constructor(
		private el: HTMLElement,
		private worldAt: (clientX: number, clientY: number) => DisplayPoint | null
	) {}

	/** Adds a handler, after those already there (earlier ones are asked first); returns a remover. */
	add(handler: PagePointerHandler): () => void {
		this.#handlers = [...this.#handlers, handler]
		return () => (this.#handlers = this.#handlers.filter((h) => h !== handler))
	}

	/** Starts listening on the element, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		owner.registerDomEvent(this.el, 'pointerdown', (e) => (this.#press = { x: e.clientX, y: e.clientY }), { capture: true })
		owner.registerDomEvent(this.el, 'click', (e) => this.#clicked(e), { capture: true })
		owner.registerDomEvent(this.el, 'pointermove', (e) => this.el.toggleClass('is-over-link', this.#hovering(e)))
	}

	/** Whether a pointer event is on the pages (not on the editor's chrome), and where. */
	#onPages(e: MouseEvent): DisplayPoint | null {
		const target = e.target as HTMLElement | null
		if (target?.closest?.(chrome)) return null
		return this.worldAt(e.clientX, e.clientY)
	}

	#hovering(e: PointerEvent): boolean {
		// (While a button is held the press belongs to whatever it started.)
		if (e.buttons) return false
		const world = this.#onPages(e)
		return !!world && this.#handlers.some((h) => h.hover?.(e, world))
	}

	#clicked(e: MouseEvent): void {
		const press = this.#press
		if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > clickSlop) return
		const world = this.#onPages(e)
		if (!world) return
		for (const handler of this.#handlers) {
			if (!handler.click?.(e, world)) continue
			e.preventDefault()
			e.stopPropagation()
			return
		}
	}
}
