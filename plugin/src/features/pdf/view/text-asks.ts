import type { Component } from 'obsidian'
import { longPressDelay } from '../../../shared/long-press'
import { tapReach } from '../../drawings/finger-pan'
import type { DisplayBox, DisplayPoint } from '../core/coords'
import type { UserPoint, UserRect } from '../core/types'
import { minDrag, selectsText } from './host-tools'
import { onPages } from './on-pages'

/*
	──────────────────────────────
	   Trying to select text
	──────────────────────────────
	Hears a person trying to select text on the pages, whatever comes of it: a drag or a double-click with *Select
	text* or a text-marking tool, a double-click with the pointer tool, a finger's long-press with either, and a
	marquee drawn with the pointer tool that caught nothing (where pages have text, that drag selects it:
	`text-hover.ts`). On a page with text they select it and nothing more happens; on one without,
	`recognition.svelte.ts` may offer to recognise it.

	→ KEY: with the pointer tool, letters must be where the person pressed (`nearby`) or dragged: elsewhere the same
	  press means something else (the editor's menu, a shape's selection). A text tool can mean nothing else.
	→ KEY: only listens. No press is taken or changed, so the tools work as if this weren't here.
	→ NOTE: never for a drawing tool: a freehand highlighter's stroke is a drawing, though it can snap to text.
*/

/** What it needs from the view. */
export interface TextAsksHost {
	/** The tool in use. */
	tool(): string
	worldAt(clientX: number, clientY: number): DisplayPoint | null
	/** The page under a world point and the point in its user space. */
	pageAt(world: DisplayPoint): { page: number; point: UserPoint } | null
	/** Whether a shape is under a world point (its click, or long-press, is the editor's). */
	onShape(world: DisplayPoint): boolean
	/** Whether a world box touches a shape or a cleared area (a marquee over it was drawn to select it). */
	touchesShape(box: DisplayBox): boolean
	/** Whether fingers only move the view now (a pen was used: `pen-watch.ts`). */
	fingersOnlyMove(): boolean
	/** The person tried to select text on a page; `area` when it may not have been text they were after (its user space). */
	tried(page: number, area: UserRect | null): void
}

/** How far around a double-click or long-press with the pointer tool letters are looked for (points). */
const nearby = 8

/** A press followed until it's let go. */
interface Press {
	pointer: number
	/** Client pixels. */
	x: number
	y: number
	page: number
	/** Where letters must be for the press to have been for text; null with a text tool. */
	area: UserRect | null
	touch: boolean
	/** It went further than a click does. */
	dragged: boolean
}

export class TextAsks {
	#press: Press | null = null
	#timer: number | null = null

	constructor(
		private el: HTMLElement,
		private host: TextAsksHost
	) {}

	/** Starts listening, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		const win = this.el.ownerDocument.defaultView as Window
		owner.registerDomEvent(this.el, 'pointerdown', (e) => this.#pressed(e), { capture: true })
		owner.registerDomEvent(win, 'pointermove', (e) => this.#moved(e), { capture: true })
		owner.registerDomEvent(win, 'pointerup', (e) => this.#released(e), { capture: true })
		owner.registerDomEvent(win, 'pointercancel', () => this.#drop(), { capture: true })
		owner.registerDomEvent(this.el, 'dblclick', (e) => this.#doubleClicked(e), { capture: true })
		// (Android sends a long-press as this menu, and may take the press away with it.)
		owner.registerDomEvent(this.el, 'contextmenu', () => this.#held(), { capture: true })
		owner.register(() => this.#drop())
	}

	/** Select's marquee ended over a world box: a drag over letters that caught nothing was meant for them. */
	marqueed(box: DisplayBox): void {
		if (this.host.touchesShape(box)) return
		const from = this.host.pageAt({ x: box.x, y: box.y })
		const to = this.host.pageAt({ x: box.x + box.w, y: box.y + box.h })
		// (From one page to another, or into the margin, it was drawn around things.)
		if (!from || from.page !== to?.page) return
		const rect: UserRect = [Math.min(from.point.x, to.point.x), Math.min(from.point.y, to.point.y), Math.max(from.point.x, to.point.x), Math.max(from.point.y, to.point.y)]
		this.host.tried(from.page, rect)
	}

	#pressed(e: PointerEvent): void {
		// (A second finger: a pinch.)
		const pinch = !!this.#press
		this.#drop()
		const touch = e.pointerType === 'touch'
		if (pinch || e.button !== 0 || !onPages(e.target) || (touch && this.host.fingersOnlyMove())) return
		const at = this.#selecting(e)
		if (!at) return
		this.#press = { pointer: e.pointerId, x: e.clientX, y: e.clientY, page: at.page, area: at.area, touch, dragged: false }
		if (touch) this.#timer = this.el.ownerDocument.defaultView?.setTimeout(() => this.#held(), longPressDelay) ?? null
	}

	#moved(e: PointerEvent): void {
		const press = this.#press
		if (!press || e.pointerId !== press.pointer || press.dragged) return
		if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < (press.touch ? tapReach : minDrag)) return
		press.dragged = true
		this.#stopTimer()
	}

	/** A drag let go: with a text tool, it was to select. (The pointer tool's is a marquee, `marqueed`, or a pan.) */
	#released(e: PointerEvent): void {
		const press = this.#press
		if (!press || e.pointerId !== press.pointer) return
		this.#drop()
		if (press.dragged && selectsText(this.host.tool())) this.host.tried(press.page, null)
	}

	/** A finger held still: a long-press. */
	#held(): void {
		const press = this.#press
		if (!press?.touch || press.dragged) return
		this.#drop()
		this.host.tried(press.page, press.area)
	}

	#doubleClicked(e: MouseEvent): void {
		const at = onPages(e.target) ? this.#selecting(e) : null
		if (at) this.host.tried(at.page, at.area)
	}

	/**
	 * The page a press is on, when it would select text there with the tool in use if the page had any, and where
	 * letters must be for it to have been meant so; null beside the pages, on a shape, or with another tool.
	 */
	#selecting(e: MouseEvent): { page: number; area: UserRect | null } | null {
		const world = this.host.worldAt(e.clientX, e.clientY)
		const at = world && this.host.pageAt(world)
		if (!world || !at) return null
		const tool = this.host.tool()
		if (selectsText(tool)) return { page: at.page, area: null }
		if (tool !== 'select' || this.host.onShape(world)) return null
		const { x, y } = at.point
		return { page: at.page, area: [x - nearby, y - nearby, x + nearby, y + nearby] }
	}

	#drop(): void {
		this.#stopTimer()
		this.#press = null
	}

	#stopTimer(): void {
		if (this.#timer !== null) this.el.ownerDocument.defaultView?.clearTimeout(this.#timer)
		this.#timer = null
	}
}
