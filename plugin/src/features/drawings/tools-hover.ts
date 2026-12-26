import { isMouseHover } from '../../shared/mouse-hover'

/*
	──────────────────────────────
	   The collapsed toolbar on hover
	──────────────────────────────
	A collapsed toolbar (`DrawingOptions.collapseTools`, a PDF's tools) opens while a mouse points at it and
	collapses again a moment after it leaves (2026-12-16, Arthur: "please expand it on hover"). The moment is
	a grace, so a pointer crossing a gap between the tool in use and the one it's going to doesn't close them.

	→ KEY: only what hover opened, hover closes. Tools opened by a click or from the keyboard stay open until a
	  tool is picked, Escape, or a press elsewhere (`Drawing.svelte`), as they always did.
	→ KEY: opening moves the bar under the pointer: every tool shows where the tool in use was, so a click meant for
	  the collapsed bar would land on whichever tool is there now and pick it. A click soon after hover opened the
	  tools, on the spot the collapsed bar covered, is taken as the click that opens them: it keeps them open
	  (until a tool is picked, as a click on the collapsed bar always did) and picks nothing.
	→ NOTE: a mouse only. A touch's or pen's tap sends `pointerenter` just before its click, which would open the
	  tools and let the click close them again; a tap opens them by the click, as before. Nothing opens on hover on a
	  phone or tablet (`isMouseHover`).
*/

/** How long after the pointer leaves the toolbar it collapses, in milliseconds. */
export const toolsHoverGrace = 400

/**
 * How long after hover opens the tools a click on the spot the collapsed bar covered still means that bar (ms):
 * a click aimed at it arrives within a few hundred milliseconds of the pointer, and a deliberate pick of the
 * tool now there comes after the person has seen the bar open.
 */
export const toolsHoverClick = 600

/** A place on the screen (client pixels). */
export interface ScreenBox {
	left: number
	top: number
	right: number
	bottom: number
}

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

/** The timer the grace runs on, and the clock clicks are timed by (the window's, or a test's). */
export interface GraceTimer {
	set(fn: () => void, ms: number): number
	clear(id: number): void
	/** Milliseconds, on any steady clock; `performance.now()` when absent. */
	now?(): number
}

export class ToolsHover {
	/** The pending collapse, if the pointer has left. */
	#timer: number | null = null
	/** The tools are open because the pointer pointed at them (so leaving closes them). */
	#byHover = false
	/** When hover last opened the tools, and the spot the collapsed bar covered then: what a click there meant. */
	#opened: { at: number; where: ScreenBox | null } | null = null

	constructor(
		private host: ToolsHoverHost,
		private timer: GraceTimer,
		private grace = toolsHoverGrace
	) {}

	/**
	 * The pointer came onto the toolbar: a mouse opens the tools, and stops a collapse it had started by leaving.
	 * @param collapsed - where the collapsed bar is on the screen as the pointer arrives (`click` reads it)
	 */
	enter(e: Pick<PointerEvent, 'pointerType'>, collapsed: ScreenBox | null = null): void {
		if (!isMouseHover(e)) return
		this.#cancel()
		if (this.host.isOpen()) return
		this.host.open()
		this.#byHover = true
		this.#opened = { at: this.#now(), where: collapsed }
	}

	/**
	 * @description A click on the opened toolbar (see the file's notes): whether it's the click aimed at the collapsed
	 *   bar that hover opened under it. If so the tools stay open until one is picked, and the click must pick nothing.
	 *   Only the first click after hover opened the tools is weighed.
	 * @returns true when the caller must stop the click
	 */
	click(e: Pick<MouseEvent, 'clientX' | 'clientY' | 'detail'>): boolean {
		const opened = this.#opened
		this.#opened = null
		// (A click from the keyboard (detail 0) is aimed at the button it's on.)
		if (!opened || e.detail === 0 || !this.host.isOpen() || this.#now() - opened.at > toolsHoverClick) return false
		const { where } = opened
		if (where && (e.clientX < where.left || e.clientX > where.right || e.clientY < where.top || e.clientY > where.bottom)) return false
		this.settled()
		return true
	}

	/** The pointer left the toolbar: what hover opened collapses after the grace, unless a menu of it is open then. */
	leave(e: Pick<PointerEvent, 'pointerType'>): void {
		if (!isMouseHover(e) || !this.#byHover) return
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
		this.#opened = null
	}

	/** Stops a pending collapse (the editor is going away). */
	dispose(): void {
		this.#cancel()
	}

	#now(): number {
		return this.timer.now?.() ?? performance.now()
	}

	#cancel(): void {
		if (this.#timer === null) return
		this.timer.clear(this.#timer)
		this.#timer = null
	}
}
