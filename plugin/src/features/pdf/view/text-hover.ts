import type { Component } from 'obsidian'
import { elementAt } from '../../drawings/geometry'
import type { DrawingElement } from '../../drawings/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import type { DisplayPoint } from '../core/coords'
import type { UserPoint, UserRect } from '../core/types'
import { matchRects } from '../render/page-text'
import { onPages } from './on-pages'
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
	→ KEY: while Alt is held the canvas takes every press, over text and under a text tool too (`is-alt-held`,
	  `styles.css`): Alt and the middle button zoom it (2026-12-16, Arthur: "when holding ALT down it should
	  zoom, even if mouse is over text"). Alt is followed as it goes down and up, as well as on hover, because the
	  pointer often rests while it's pressed. (So Alt and a drag over text doesn't select it: no reader gives that
	  a meaning.)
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

/** Forgets where a page's text was: its words were recognised, and it's read again on the next hover. */
export const forgetTextBoxes = (opened: OpenedPdf, page: number): void => void runBoxes.get(opened)?.delete(page)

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

	/** The pointer's last place over the view while no button was held; null once it left. */
	#last: PointerEvent | null = null
	/** A button is held: the press keeps what it started until it's let go, whatever Alt does meanwhile. */
	#pressing = false

	/** Starts following the pointer and Alt, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		owner.registerDomEvent(this.el, 'pointermove', (e) => {
			// (While a button is held the press belongs to whatever it started: a text selection stays one.)
			if (e.buttons) return
			// (A release never heard, outside the window, ends the press here.)
			this.#pressing = false
			this.#last = e
			this.#follow(e.altKey)
		})
		owner.registerDomEvent(this.el, 'pointerleave', () => {
			this.#last = null
			this.el.removeClass('is-over-text')
		})
		owner.registerDomEvent(this.el, 'pointerdown', (e) => this.#pressed(e), { capture: true })
		const win = this.el.ownerDocument.defaultView
		if (!win) return
		const released = (e: PointerEvent) => {
			if (!this.#pressing || e.buttons) return
			this.#pressing = false
			this.#follow(e.altKey)
		}
		owner.registerDomEvent(win, 'pointerup', released, { capture: true })
		owner.registerDomEvent(win, 'pointercancel', released, { capture: true })
		// (Alt pressed or let go where the pointer rests; in the window's capture phase, so nothing stops it first.)
		const alt = (e: KeyboardEvent) => {
			if (e.key === 'Alt' && !e.repeat && !this.#pressing) this.#follow(e.type === 'keydown')
		}
		owner.registerDomEvent(win, 'keydown', alt, { capture: true })
		owner.registerDomEvent(win, 'keyup', alt, { capture: true })
		// (Alt let go in another window, after Alt+Tab, is never heard here.)
		owner.registerDomEvent(win, 'blur', () => this.#follow(false))
	}

	/**
	 * Hands presses to the canvas while Alt is down (`is-alt-held`), else lets them through to the text under
	 * the pointer's last place (`is-over-text`) when it's there.
	 */
	#follow(altDown: boolean): void {
		const last = this.#last
		this.el.toggleClass('is-alt-held', altDown)
		this.el.toggleClass('is-over-text', !altDown && !!last && this.#overText(last))
	}

	/**
	 * A press starts: Alt no longer changes where presses go until it's let go; on the text, let through by the
	 * canvas, nothing stays selected in the editor (see the file's notes).
	 */
	#pressed(e: PointerEvent): void {
		this.#pressing = true
		const onText = (e.target as Element | null)?.closest?.('.oxidian-pdf-text')
		if (onText && this.el.classList.contains('is-over-text')) this.host.session.select?.([])
	}

	#overText(e: PointerEvent): boolean {
		return pointsAtText(this.host, e)
	}
}

/**
 * Whether a pointer event with the pointer tool is over the pages' text, away from shapes and the controls over them
 * (see the file's notes): where a press selects text. False while the page's text is still being read. A finger's
 * long-press asks it too (`touch-text.ts`), as a finger never hovers.
 */
export function pointsAtText(host: TextHoverHost, e: PointerEvent): boolean {
	const opened = host.opened()
	if (!opened || host.session.activeTool !== 'select') return false
	if (!onPages(e.target)) return false
	const world = host.worldAt(e.clientX, e.clientY)
	const at = world ? host.pageAt(world) : null
	if (!world || !at || !onText(opened, at.page, at.point)) return false
	return !elementAt(host.elements(), world, shapeReach / host.session.camera.zoom)
}
