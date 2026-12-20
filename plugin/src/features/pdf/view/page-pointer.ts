import type { Component } from 'obsidian'
import { tapReach } from '../../drawings/finger-pan'
import type { DisplayPoint } from '../core/coords'

/*
	──────────────────────────────
	   Clicks on what the pages draw
	──────────────────────────────
	The page layer draws things the editor doesn't know (the PDF's own links, highlights, *quoted in* badges),
	under the editor's canvas. Their hovers and clicks are heard here, in the capture phase on the element
	around the editor, before the editor sees them: a click one of them takes never reaches the editor.

	→ KEY: a click that ends a drag (moved more than 4 px from its press, a finger's 10 px: `tapReach`) is
	  nobody's: it was a pan, a marquee or a stroke.
	→ KEY: a press held still (a mouse's or a pen's: a finger's long press is the editor's menu) may be taken by
	  a handler until it's let go (holding a cleared area shows its original); the click that ends it is then
	  nobody's.
	→ NOTE: the editor's own chrome (bars, buttons, fields, the find bar, the pop-ups) is left alone.
*/

/** Something drawn on the pages that answers hovers and clicks (the view's links, highlights, badges). */
export interface PagePointerHandler {
	/** Whether the pointer is over something of this handler's: the cursor becomes a pointer then. */
	hover?(e: PointerEvent, world: DisplayPoint): boolean
	/** A click (not a drag's end) at a world point; true when taken (the editor doesn't see it). */
	click?(e: MouseEvent, world: DisplayPoint): boolean
	/**
	 * A press held still at a world point for a moment: what to do when it's let go when taken, or null when
	 * it isn't this handler's. The press goes on to the editor as well.
	 */
	hold?(e: PointerEvent, world: DisplayPoint): (() => void) | null
}

/** The editor's chrome, which keeps its own presses. */
const chrome = 'button, input, textarea, select, [contenteditable], .oxidian-drawing-corner, .oxidian-format-bar, .oxidian-pdf-find, .oxidian-pdf-popup, .oxidian-pdf-handle, .menu'

/** How far a press may move and still end in a click, or be held still (screen pixels); a finger, `tapReach`. */
const clickSlop = 4

/** How long a press is held still before it's a hold (ms). */
export const holdFor = 350

export class PagePointer {
	#handlers: PagePointerHandler[] = []
	#press: { x: number; y: number; slop: number } | null = null
	/** A press waiting to become a hold (its timer), or held (what letting go does); null otherwise. */
	#hold: { timer: number | null; release: (() => void) | null } | null = null
	/** The press now was held: the click ending it is nobody's. */
	#held = false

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
		owner.registerDomEvent(this.el, 'pointerdown', (e) => this.#pressed(e), { capture: true })
		owner.registerDomEvent(this.el, 'click', (e) => this.#clicked(e), { capture: true })
		owner.registerDomEvent(this.el, 'pointermove', (e) => this.el.toggleClass('is-over-link', this.#hovering(e)))
		// (Captured: the editor holds the pointer while pressed, and may stop what it hears.)
		owner.registerDomEvent(this.el, 'pointermove', (e) => this.#moved(e), { capture: true })
		// (On the window: a press may be let go outside the pane. The pane's own: it may be in a pop-out window.)
		const win = this.#win
		owner.registerDomEvent(win, 'pointerup', () => this.#letGo(), { capture: true })
		owner.registerDomEvent(win, 'pointercancel', () => this.#letGo(), { capture: true })
		owner.register(() => this.#letGo())
	}

	/** The window the element is in. */
	get #win(): Window {
		return this.el.ownerDocument.defaultView as Window
	}

	/**
	 * A press starts: where it is, for telling a click from a drag, and, for a mouse's or pen's main button over
	 * the pages, a timer that offers it to the handlers as a hold once it has been held still (`holdFor`). Lets
	 * go of any hold before it first.
	 */
	#pressed(e: PointerEvent): void {
		this.#letGo()
		// (A finger wobbles more than a mouse: the editor's own tap allows as much, `finger-pan.ts`.)
		this.#press = { x: e.clientX, y: e.clientY, slop: e.pointerType === 'touch' ? tapReach : clickSlop }
		this.#held = false
		if (e.pointerType === 'touch' || e.button !== 0 || !this.#handlers.some((h) => h.hold)) return
		const world = this.#onPages(e)
		if (!world) return
		const hold = { timer: null as number | null, release: null as (() => void) | null }
		hold.timer = this.#win.setTimeout(() => {
			hold.timer = null
			for (const handler of this.#handlers) {
				const release = handler.hold?.(e, world)
				if (!release) continue
				hold.release = release
				this.#held = true
				return
			}
		}, holdFor)
		this.#hold = hold
	}

	/** A press that moves is no hold (a drag, a stroke). */
	#moved(e: PointerEvent): void {
		const press = this.#press
		if (!this.#hold?.timer || !press || Math.hypot(e.clientX - press.x, e.clientY - press.y) <= clickSlop) return
		this.#letGo()
	}

	/** The press ended (or was taken back): a hold waiting is dropped, one held is let go. */
	#letGo(): void {
		const hold = this.#hold
		this.#hold = null
		if (hold?.timer) this.#win.clearTimeout(hold.timer)
		hold?.release?.()
	}

	/** Whether a pointer event is on the pages (not on the editor's chrome), and where. */
	#onPages(e: MouseEvent): DisplayPoint | null {
		const target = e.target as HTMLElement | null
		if (target?.closest?.(chrome)) return null
		return this.worldAt(e.clientX, e.clientY)
	}

	#hovering(e: PointerEvent): boolean {
		// (While a button is held the press belongs to whatever it started.)
		return !e.buttons && this.over(e)
	}

	/** Whether a pointer is over something drawn on the pages that answers it (a link, a mark): a finger's tap there is its. */
	over(e: PointerEvent): boolean {
		const world = this.#onPages(e)
		return !!world && this.#handlers.some((h) => h.hover?.(e, world))
	}

	#clicked(e: MouseEvent): void {
		const press = this.#press
		if (this.#held) {
			this.#held = false
			e.preventDefault()
			e.stopPropagation()
			return
		}
		if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > press.slop) return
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
