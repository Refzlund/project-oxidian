/*
	──────────────────────────────
	   The collapsed toolbar on hover
	──────────────────────────────
	A collapsed toolbar (`DrawingOptions.collapseTools`, a PDF's tools) opens while a mouse points at it and
	collapses again a moment after it leaves (2026-12-16, Arthur: "please expand it on hover"). The moment is
	a grace, so a pointer crossing a gap between the tool in use and the one it's going to doesn't close them.

	→ KEY: only what hover opened, hover closes. Tools opened by a click or from the keyboard stay open until a
	  tool is picked, Escape, or a press elsewhere (`Drawing.svelte`), as they always did.
	→ NOTE: a mouse only. A touch's or pen's tap sends `pointerenter` just before its click, which would open the
	  tools and let the click close them again; a tap opens them by the click, as before.
*/

/** How long after the pointer leaves the toolbar it collapses, in milliseconds. */
export const toolsHoverGrace = 400

/** What the hover reads of the toolbar and does to it. */
export interface ToolsHoverHost {
	/** Whether every tool is shown now. */
	isOpen(): boolean
	/** Shows every tool. */
	open(): void
	/** Shows only the tool in use again. */
	collapse(): void
	/** Something opened from the toolbar (a group's menu of tools) is in use: the tools stay while it is. */
	held(): boolean
}

/** The timer the grace runs on (the window's, or a test's). */
export interface GraceTimer {
	set(fn: () => void, ms: number): number
	clear(id: number): void
}

export class ToolsHover {
	/** The pending collapse, if the pointer has left. */
	#timer: number | null = null
	/** The tools are open because the pointer pointed at them (so leaving closes them). */
	#byHover = false

	constructor(
		private host: ToolsHoverHost,
		private timer: GraceTimer,
		private grace = toolsHoverGrace
	) {}

	/** The pointer came onto the toolbar: a mouse opens the tools, and stops a collapse it had started by leaving. */
	enter(e: Pick<PointerEvent, 'pointerType'>): void {
		if (e.pointerType !== 'mouse') return
		this.#cancel()
		if (this.host.isOpen()) return
		this.host.open()
		this.#byHover = true
	}

	/** The pointer left the toolbar: what hover opened collapses after the grace, unless a menu of it is open then. */
	leave(e: Pick<PointerEvent, 'pointerType'>): void {
		if (e.pointerType !== 'mouse' || !this.#byHover) return
		this.#cancel()
		this.#timer = this.timer.set(() => {
			this.#timer = null
			if (!this.#byHover || !this.host.isOpen() || this.host.held()) return
			this.#byHover = false
			this.host.collapse()
		}, this.grace)
	}

	/** The tools were opened by a click or from the keyboard, or collapsed by any means: hover no longer closes them. */
	settled(): void {
		this.#cancel()
		this.#byHover = false
	}

	/** Stops a pending collapse (the editor is going away). */
	dispose(): void {
		this.#cancel()
	}

	#cancel(): void {
		if (this.#timer === null) return
		this.timer.clear(this.#timer)
		this.#timer = null
	}
}
