import type { Component } from 'obsidian'

/*
	──────────────────────────────
	   Pens on the view, for palm rejection
	──────────────────────────────
	Palm rejection as the drawing editor has it (`drawings/pen.ts` `PalmRejection`), for the view's own finger
	gestures (`touch-text.ts`, `touch-input.ts`): while a pen is down a finger is a resting hand and is left
	alone; once a pen has been used, fingers only move the view (they pan and pinch, but select nothing and
	double-tap nothing). One watch for both, so they never disagree.

	→ NOTE: a pen is seen anywhere on the element around the editor, under a text tool too, where the editor's own
	  watch hears nothing (its canvas lets those presses by): a pen selecting text is a pen in use.
*/

/** The pens on one view (see the file's notes). */
export class PenWatch {
	#seen = false
	#down = new Set<number>()

	/** @param palmRejection - whether palm rejection is on now (the drawings' setting) */
	constructor(private palmRejection: () => boolean) {}

	/** Starts watching pens pressed on `el` (and let go anywhere), for as long as `owner` is loaded. */
	listen(owner: Component, el: HTMLElement): void {
		const win = el.ownerDocument.defaultView as Window
		owner.registerDomEvent(el, 'pointerdown', (e) => this.#pressed(e), { capture: true })
		owner.registerDomEvent(win, 'pointerup', (e) => this.#down.delete(e.pointerId), { capture: true })
		owner.registerDomEvent(win, 'pointercancel', (e) => this.#down.delete(e.pointerId), { capture: true })
	}

	/** A press: a pen's is seen, and down until it lifts. */
	#pressed(e: PointerEvent): void {
		if (e.pointerType !== 'pen') return
		this.#seen = true
		this.#down.add(e.pointerId)
	}

	/** Whether a finger touching now is a resting hand: palm rejection is on and a pen is down. */
	get penDown(): boolean {
		return this.palmRejection() && this.#down.size > 0
	}

	/** Whether fingers only move the view: palm rejection is on and a pen has been used here. */
	get fingersOnlyMove(): boolean {
		return this.palmRejection() && this.#seen
	}
}
