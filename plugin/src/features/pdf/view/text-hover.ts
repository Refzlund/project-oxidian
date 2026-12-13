import type { Component } from 'obsidian'
import { elementAt } from '../../drawings/geometry'
import type { DrawingElement } from '../../drawings/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import type { DisplayPoint } from '../core/coords'
import type { UserPoint, UserRect } from '../core/types'
import { matchRects } from '../render/page-text'
import type { OpenedPdf } from './opened-pdf.svelte'

/*
	──────────────────────────────
	   The pointer tool over text
	──────────────────────────────
	Design → The controls: "with the pointer tool, a press on text starts a text selection and a press elsewhere
	pans or selects shapes, the way most readers work". While the pointer hovers a page's text and no shape is
	near it, the editor's canvas lets presses through to the text layer (`is-over-text`); anywhere else the
	editor takes them as always.

	→ KEY: decided on hover, before the press: a press can't be handed from the canvas to the text layer once
	  it has started (the browser's selection begins on the element pressed).
	→ NOTE: "near a shape" reaches 14 screen pixels past its outline, where the editor's resize zones are, so a
	  selected shape's edges can still be grabbed over text.
	→ KEY: a press that goes through to the text lets go of the shapes selected in the editor: the tool is still
	  the pointer, so the editor would otherwise copy them on Ctrl+C (the focus is its own) and delete them on
	  Backspace, while the person sees selected text.
*/

/** How far past a shape's outline the editor keeps presses (screen pixels): its resize zones reach 12. */
const shapeReach = 14

/** What the hover needs from the view. */
export interface TextHoverHost {
	opened(): OpenedPdf | null
	session: DrawingSession
	/** The world point under client coordinates. */
	worldAt(clientX: number, clientY: number): DisplayPoint | null
	/** The page under a world point and the point in its user space. */
	pageAt(world: DisplayPoint): { page: number; point: UserPoint } | null
	/** The editor's elements as it shows them (world units). */
	elements(): readonly DrawingElement[]
}

/** Each page's text runs as rectangles (user space), worked out once per open PDF. */
const runBoxes = new WeakMap<OpenedPdf, Map<number, UserRect[] | 'reading'>>()

/** Whether a user-space point is on one of a page's text runs; null while the page's text is still being read. */
function onText(opened: OpenedPdf, page: number, point: UserPoint): boolean | null {
	let pages = runBoxes.get(opened)
	if (!pages) runBoxes.set(opened, (pages = new Map()))
	const boxes = pages.get(page)
	if (boxes === 'reading') return null
	if (!boxes) {
		pages.set(page, 'reading')
		opened.texts.text(page).then(
			(text) => pages.set(page, text.runs.flatMap((run) => (run.end > run.start ? matchRects(text, run.start, run.end) : []))),
			() => pages.delete(page)
		)
		return null
	}
	return boxes.some(([l, b, r, t]) => point.x >= l && point.x <= r && point.y >= b && point.y <= t)
}

export class TextHover {
	constructor(
		private el: HTMLElement,
		private host: TextHoverHost
	) {}

	/** Starts following the pointer, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		owner.registerDomEvent(this.el, 'pointermove', (e) => {
			// (While a button is held the press belongs to whatever it started: a text selection stays one.)
			if (!e.buttons) this.el.toggleClass('is-over-text', this.#overText(e))
		})
		owner.registerDomEvent(this.el, 'pointerleave', () => this.el.removeClass('is-over-text'))
		owner.registerDomEvent(this.el, 'pointerdown', (e) => this.#pressed(e), { capture: true })
	}

	/** A press on the text, let through by the canvas: nothing stays selected in the editor (see the file's notes). */
	#pressed(e: PointerEvent): void {
		const onText = (e.target as Element | null)?.closest?.('.oxidian-pdf-text')
		if (onText && this.el.classList.contains('is-over-text')) this.host.session.select?.([])
	}

	#overText(e: PointerEvent): boolean {
		const opened = this.host.opened()
		if (!opened || this.host.session.activeTool !== 'select') return false
		const target = e.target as HTMLElement | null
		if (target?.closest?.('button, input, textarea, select, [contenteditable], .oxidian-drawing-corner, .oxidian-format-bar, .oxidian-pdf-popup, .oxidian-drawing-textbox')) return false
		const world = this.host.worldAt(e.clientX, e.clientY)
		const at = world ? this.host.pageAt(world) : null
		if (!world || !at || !onText(opened, at.page, at.point)) return false
		return !elementAt(this.host.elements(), world, shapeReach / this.host.session.camera.zoom)
	}
}
