import type { Component } from 'obsidian'
import { longPressDelay } from '../../../shared/long-press'
import { tapReach } from '../../drawings/finger-pan'
import type { DrawingCamera, DrawingSession } from '../../drawings/session.svelte'
import type { DisplayPoint } from '../core/coords'
import type { UserPoint } from '../core/types'
import { selectionOf, type PageText } from '../render/page-text'
import { EdgeScroll } from './edge-scroll'
import { canvasBox, fitOverCanvas, handleLayer } from './handle-layer'
import { selectsText } from './host-tools'
import { boundaryNear, draggedEnd, endEdge, placedText, trimmedStretch, type MarkEnd, type PlacedText, type Stretch } from './mark-ends'
import { layerPoint, pagePoint } from './mark-handles'
import { onPages } from './on-pages'
import type { PenWatch } from './pen-watch'
import type { OpenedPdf } from './opened-pdf.svelte'
import { watch } from './watch.svelte'
import { domPoint, wordEdge, type SelectionEnds } from './word-select'

/*
	──────────────────────────────
	   Selecting text with a finger
	──────────────────────────────
	Design → Phones: a finger selects text as a phone's reader does. With the pointer tool a finger drag pans (the
	editor's `fingerPans`), so text is selected by a long-press: the word under the finger is selected, moving the
	finger before letting go extends it, and a handle on each end of the selection drags that end afterwards.
	With *Select text* or a text-marking tool, a finger's drag selects from where it was pressed (Android's own
	selection only starts from a long-press). Either way the selection is the document's, in the pages' text
	layer, so the pop-up reads it as it reads a mouse's (`highlighter.ts`), when the finger lets go or a handle is
	let go.

	→ KEY: the selection is made here, from the page's text placed on its glyphs (`mark-ends.ts`, as a mark's
	  handles find their characters), and never by the browser: a finger's press keeps the browser from starting
	  a selection of its own (`selectstart`), and the long-press's menu, the system's or the editor's
	  (`shared/long-press.ts`), is taken over the text. So Android's own handles and menu never show beside ours.
	→ KEY: the long-press comes from whichever is first: the system's menu (Android sends one as its own
	  long-press fires) or the editor's wait (`longPressDelay`, as iOS sends none). Elsewhere than on text, a
	  long-press is still the editor's menu.
	→ NOTE: a finger's selection stays on the page it began on (as a mark does); a mouse's may cross pages.
	→ NOTE: once palm rejection has seen a pen (`pen-watch.ts`), fingers only move the view: a resting hand
	  selects nothing.
	→ GOTCHA: the long-press drops the editor's press (`DrawingSession.cancelPress`): it had begun a pan, which
	  would otherwise follow the finger extending the selection.
*/

/** How long after a long-press the menu a system sends as it's let go (Windows) is still the long-press's (ms). */
const menuAfter = 1000

/**
 * @description The word under a point of a page (user space), as a long-press picks it: the word holding the
 *   character nearest the point (`boundaryNear`'s), or that character alone when it's in no word (a sign).
 * @returns null when the page draws no text, or only white space is near
 * @example wordAt(placed, inside('report')) // the stretch of "report"
 */
export function wordAt(placed: PlacedText, point: UserPoint): Stretch | null {
	const boundary = boundaryNear(placed, point)
	if (boundary === null) return null
	// The characters either side of the boundary: the one the point is in, or nearer to.
	const near = [placed.byOffset[boundary], placed.byOffset[boundary - 1]].filter((char) => !!char && /\S/.test(placed.text.text[char.at] ?? ''))
	const distance = (box: readonly number[]) => Math.hypot(Math.max(box[0] - point.x, 0, point.x - box[2]), Math.max(box[1] - point.y, 0, point.y - box[3]))
	const char = near.sort((a, b) => distance(a!.box) - distance(b!.box))[0]
	if (!char) return null
	const text = placed.text.text
	return { start: Math.min(char.at, wordEdge(text, char.at, 'start')), end: Math.max(char.end, wordEdge(text, char.end, 'end')) }
}

/**
 * @description A long-pressed word extended to where the finger moved (a boundary): past its end, from its start
 *   to there; before its start, from there to its end; inside it, the word. Ends rest on characters, not white
 *   space, as a mark's dragged ends do (`draggedEnd`).
 */
export function extendedFrom(placed: PlacedText, word: Stretch, boundary: number): Stretch {
	if (boundary > word.end) return draggedEnd(placed, word, 'end', boundary)
	if (boundary < word.start) return draggedEnd(placed, word, 'start', boundary)
	return word
}

/**
 * @description Where a stretch of a page's text is in its text layer (`render/page-layer.ts`): a run is the span
 *   numbered as Obsidian's viewer numbers it (`data-idx`), and a place in it is counted in the run's characters.
 * @param layer - the page's text layer (`.oxidian-pdf-text`)
 * @returns the selection's ends (anchor at the start); null when the layer doesn't hold those runs (not drawn yet)
 */
export function stretchEnds(layer: Element, text: PageText, stretch: Stretch): SelectionEnds | null {
	const numbers = selectionOf(text, stretch.start, stretch.end)
	if (!numbers) return null
	const first = layer.querySelector(`span[data-idx="${numbers[0]}"]`)
	const last = layer.querySelector(`span[data-idx="${numbers[2]}"]`)
	if (!first || !last) return null
	return { anchor: domPoint({ run: first, offset: numbers[1] }), focus: domPoint({ run: last, offset: numbers[3] }) }
}

/** What the finger's selection needs from the view. */
export interface TouchTextHost {
	/** The element around the editor: presses are heard on it, and the handles' layer goes in it. */
	el: HTMLElement
	session: DrawingSession
	/** *Reactive*: the PDF open now; null while none is. */
	opened(): OpenedPdf | null
	/** *Reactive*: the editor's camera. */
	camera(): DrawingCamera
	/** *Reactive*: changes whenever the pages may have moved (`PdfViewContext.pagesPlaced`). */
	pagesPlaced(): number
	/** The world point under client coordinates; null before the pages show. */
	worldAt(clientX: number, clientY: number): DisplayPoint | null
	/** The page under a world point and the point in its user space. */
	pageAt(world: DisplayPoint): { page: number; point: UserPoint } | null
	/** Whether a press with the pointer tool is on the pages' text, away from shapes (`text-hover.ts` `pointsAtText`). */
	onText(e: PointerEvent): boolean
	/** A handle is held (the pop-up keeps out of the way: true) or let go (false). */
	holdPopup(on: boolean): void
	/** Reads the pages' selection again, opening the pop-up on it (`Highlighter.readSelection`). */
	readSelection(): void
	/** Moves the view by screen pixels, the zoom kept (a finger held near the edge while selecting). */
	pan(dx: number, dy: number): void
	/** The pens on the view, for palm rejection (shared with `touch-input.ts`). */
	pens: Pick<PenWatch, 'fingersOnlyMove'>
}

/** A page's text as read for a finger's selection. */
interface ReadPage {
	pdf: OpenedPdf
	page: number
	text: PageText
	placed: PlacedText
}

/** A finger's press followed here (see the file's notes). */
interface Press {
	pointer: number
	x: number
	y: number
	/** Where it is now (client pixels): a selection extended before the page's text was read catches up with it. */
	last: { x: number; y: number }
	/** `pointer`: the pointer tool's, whose long-press on text selects a word; `text`: a text tool's, whose drag selects. */
	kind: 'pointer' | 'text'
	/** Its first event, asked whether it's on the pages' text (`onText`) when it's held. */
	event: PointerEvent
	/** It went past a tap's reach: a pan (the pointer tool's, until it's a long-press) or a selection dragged. */
	moved: boolean
	/** It was held still long enough: a word was asked for, and moving extends it. */
	long: boolean
	/** The page under it, once read. */
	read: ReadPage | null
	/** The selection's fixed part: the word long-pressed, or the boundary a text tool's drag began at. */
	from: Stretch | number | null
}

/** A selection made by a finger, while it's the document's: its ends have handles. */
interface Made extends ReadPage {
	stretch: Stretch
	/** The ends as they were set, to tell when something else changed the selection. */
	ends: SelectionEnds
}

/** A handle being dragged. */
interface Drag {
	which: MarkEnd
	pointer: number
	/** From the press to the middle of the end's edge (client pixels), kept as the pointer moves. */
	offset: DisplayPoint
}

/** A finger's text selection in one view (see the file's notes). */
export class TouchText {
	#press: Press | null = null
	#timer: number | null = null
	#made: Made | null = null
	#drag: Drag | null = null
	#layer: HTMLDivElement | null = null
	#handles: Partial<Record<MarkEnd, HTMLDivElement>> = {}
	/**
	 * Until when (`performance.now()`) the click that may follow lifting a long-press is no tap: while it's held,
	 * and `menuAfter` after (Android often sends no click at all, and a later one is pressed anew).
	 */
	#clickUntil = 0
	/** Until when a menu is still the last long-press's (a system that sends it as the finger lifts). */
	#menuUntil = 0
	/** Setting the selection here: a `selectionchange` told at once (not every browser waits) is ours. */
	#setting = false
	#edge: EdgeScroll

	constructor(private host: TouchTextHost) {
		this.#edge = new EdgeScroll(
			() => host.el.ownerDocument.defaultView,
			() => canvasBox(host.el),
			(dx, dy) => host.pan(dx, dy),
			(x, y) => this.#follow(x, y)
		)
	}

	/** Starts listening, and shows the handles of a finger's selection, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		const { el } = this.host
		const win = el.ownerDocument.defaultView as Window
		// (Captured, and before the pages' clicks (`page-pointer.ts`): a long-press's lift is nobody's click.)
		owner.registerDomEvent(el, 'pointerdown', (e) => this.#pressed(e), { capture: true })
		owner.registerDomEvent(el, 'pointermove', (e) => this.#moved(e), { capture: true })
		owner.registerDomEvent(win, 'pointerup', (e) => this.#released(e, false), { capture: true })
		owner.registerDomEvent(win, 'pointercancel', (e) => this.#released(e, true), { capture: true })
		owner.registerDomEvent(el, 'contextmenu', (e) => this.#menu(e), { capture: true })
		owner.registerDomEvent(el, 'selectstart', (e) => this.#selectStart(e), { capture: true })
		owner.registerDomEvent(el, 'click', (e) => this.#clickCaptured(e), { capture: true })
		// (Bubbling: a click a link or a mark took never comes here.)
		owner.registerDomEvent(el, 'click', (e) => this.#tappedAway(e))
		owner.registerDomEvent(el.ownerDocument, 'selectionchange', () => this.#selectionChanged())

		const { layer, remove } = handleLayer(el, ['is-touch-selection'])
		this.#layer = layer
		for (const which of ['start', 'end'] as const) this.#handles[which] = this.#makeHandle(layer, which)
		owner.register(() => {
			this.#drop()
			this.#edge.stop()
			remove()
			this.#layer = null
			this.#handles = {}
		})
		owner.register(watch(() => ({ pdf: this.host.opened(), camera: this.host.camera(), placed: this.host.pagesPlaced() }), () => this.#draw()))
	}

	/* ── A finger's press ────────────────────────────────────────────────── */

	/**
	 * A press on the view: a finger's with the pointer tool waits to be held (a long-press on text), a text tool's on
	 * the pages starts a drag that selects; a second finger lets go of the first's (a pinch).
	 */
	#pressed(e: PointerEvent): void {
		this.#clickUntil = 0
		if (e.pointerType !== 'touch') return
		// (A second finger: a pinch. What this press began is let go.)
		if (this.#press) {
			this.#endPress()
			return
		}
		// (Palm rejection: once a pen has been used, a finger only moves the view, `pen-watch.ts`.)
		if (this.host.pens.fingersOnlyMove) return
		// (A control over the pages keeps its own presses: `on-pages.ts`.)
		if (!onPages(e.target)) return
		const target = e.target as Element
		const tool = this.host.session.activeTool
		const press: Press = { pointer: e.pointerId, x: e.clientX, y: e.clientY, last: { x: e.clientX, y: e.clientY }, kind: 'pointer', event: e, moved: false, long: false, read: null, from: null }
		if (tool === 'select') {
			this.#press = press
			// (Asked now too, so a page's text is being read by the time the press is held: `pointsAtText` says no
			// until it's read.)
			this.host.onText(e)
			const win = this.host.el.ownerDocument.defaultView
			this.#timer = win?.setTimeout(() => this.#longPress(), longPressDelay) ?? null
			return
		}
		if (!selectsText(tool) || !target.closest('.oxidian-drawing-background')) return
		press.kind = 'text'
		this.#press = press
		// (A drag quicker than the page's text is read selects once it's read.)
		void this.#read(press).then((read) => {
			if (read && press.moved) this.#caughtUp(press)
		})
	}

	/** The finger moved: past a tap's reach it's no long-press; a long-press or a text tool's drag extends the selection. */
	#moved(e: PointerEvent): void {
		const press = this.#press
		if (!press || e.pointerId !== press.pointer) return
		press.last = { x: e.clientX, y: e.clientY }
		if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= tapReach) {
			press.moved = true
			// (The pointer tool's press that moves before it's held long enough is a pan: no long-press.)
			if (!press.long) this.#stopTimer()
		}
		if (!press.long && !(press.kind === 'text' && press.moved)) return
		this.#follow(e.clientX, e.clientY)
		this.#edge.moved(e.clientX, e.clientY)
	}

	/** The finger lifted, or the system took it: a selection it made gets its handles, and the pop-up reads it. */
	#released(e: PointerEvent, cancelled: boolean): void {
		const press = this.#press
		if (!press || e.pointerId !== press.pointer) return
		const selecting = press.long || (press.kind === 'text' && press.moved)
		this.#endPress()
		if (press.long) this.#menuUntil = this.#clickUntil = performance.now() + menuAfter
		if (!selecting) return
		this.#draw()
		// (A lift is read by the pop-up itself, on the pages; a press the system took isn't.)
		if (cancelled) this.host.readSelection()
	}

	/** The press is over: its wait for a long-press and its scrolling at the edge stop. */
	#endPress(): void {
		this.#stopTimer()
		this.#edge.stop()
		this.#press = null
	}

	/** The wait for a long-press stops. */
	#stopTimer(): void {
		if (this.#timer !== null) this.host.el.ownerDocument.defaultView?.clearTimeout(this.#timer)
		this.#timer = null
	}

	/** Held still long enough on text (the wait, or the system's menu): the word under the finger is selected. */
	#longPress(): void {
		const press = this.#press
		this.#stopTimer()
		if (!press || press.long || press.moved || press.kind !== 'pointer' || !this.host.onText(press.event)) return
		press.long = true
		this.#clickUntil = Number.POSITIVE_INFINITY
		// (The editor began a pan with this press: it would follow the finger extending the word.)
		this.host.session.cancelPress?.()
		void this.#read(press).then((read) => {
			const point = read && this.#pointOn(read, press.x, press.y)
			const word = read && point ? wordAt(read.placed, point) : null
			if (!read || !word) return
			press.from = word
			this.#show(read, word)
			// (The finger moved on while the text was read: the word is extended to it.)
			this.#caughtUp(press)
		})
	}

	/**
	 * The page's text was read after the press moved: the selection is extended to where the finger is (or was let
	 * go); after a lift, the pop-up reads it now, as its own read at the lift found nothing yet.
	 */
	#caughtUp(press: Press): void {
		if (press.last.x !== press.x || press.last.y !== press.y) this.#extend(press, press.last.x, press.last.y)
		if (this.#press === press) return
		this.#draw()
		this.host.readSelection()
	}

	/** A menu over the pages during a finger's press on text: its long-press, never a menu. */
	#menu(e: MouseEvent): void {
		const press = this.#press
		const ours = press ? press.kind === 'text' || press.long || (!press.moved && this.host.onText(press.event)) : performance.now() < this.#menuUntil
		if (!ours) return
		e.preventDefault()
		e.stopPropagation()
		if (press?.kind === 'pointer') this.#longPress()
	}

	/** The browser starting a selection of its own while a finger is down: never (see the file's notes). */
	#selectStart(e: Event): void {
		if (this.#press) e.preventDefault()
	}

	/** The click that may follow lifting a long-press goes nowhere (see `#clickUntil`). */
	#clickCaptured(e: MouseEvent): void {
		if (performance.now() > this.#clickUntil) return
		this.#clickUntil = 0
		e.preventDefault()
		// (Immediate: the pages' own click listener, `page-pointer.ts`, is on this element too, after this one.)
		e.stopImmediatePropagation()
	}

	/**
	 * A finger's tap that nothing on the pages took (a link, a mark): the pages' text selected is let go, which
	 * closes its pop-up, as a phone's reader does.
	 */
	#tappedAway(e: MouseEvent): void {
		if ((e as PointerEvent).pointerType !== 'touch' || !onPages(e.target)) return
		const native = this.host.el.ownerDocument.getSelection()
		const pages = this.host.el.querySelector('.oxidian-pdf-pages')
		if (!native?.rangeCount || native.isCollapsed || !pages?.contains(native.getRangeAt(0).commonAncestorContainer)) return
		native.removeAllRanges()
	}

	/* ── The selection ───────────────────────────────────────────────────── */

	/** The page under a press and its text placed on its glyphs (kept on the press); null off the pages, or unread. */
	async #read(press: Press): Promise<ReadPage | null> {
		if (press.read) return press.read
		const pdf = this.host.opened()
		const world = this.host.worldAt(press.x, press.y)
		const at = world && this.host.pageAt(world)
		if (!pdf || !at) return null
		const text = await pdf.texts.placed(at.page).catch((error: unknown) => {
			console.error(`[Oxidian] PDFs: page ${at.page}’s text could not be read to select it with a finger`, error)
			return null
		})
		if (!text || this.host.opened() !== pdf) return null
		const read = { pdf, page: at.page, text, placed: placedText(text) }
		press.read = read
		// (A text tool's drag is anchored where it began.)
		if (press.kind === 'text') press.from = boundaryNear(read.placed, at.point)
		return read
	}

	/** A client point in a read page's user space (beside the page too); null when the page isn't placed. */
	#pointOn(read: ReadPage, clientX: number, clientY: number): UserPoint | null {
		const world = this.host.worldAt(clientX, clientY)
		return world && pagePoint(read.pdf, read.page, world)
	}

	/** The selection follows a finger (client pixels): the press's extending it, or a handle's end. */
	#follow(clientX: number, clientY: number): void {
		const drag = this.#drag
		const made = this.#made
		if (drag && made) {
			const point = this.#pointOn(made, clientX + drag.offset.x, clientY + drag.offset.y)
			const boundary = point && boundaryNear(made.placed, point)
			if (boundary !== null && boundary !== undefined) this.#show(made, draggedEnd(made.placed, made.stretch, drag.which, boundary))
			return
		}
		if (this.#press) this.#extend(this.#press, clientX, clientY)
	}

	/** A press's selection extended to a finger's place (client pixels): from the word long-pressed, or where a text tool's drag began. */
	#extend(press: Press, clientX: number, clientY: number): void {
		const read = press.read
		if (!read || press.from === null) return
		const point = this.#pointOn(read, clientX, clientY)
		const boundary = point && boundaryNear(read.placed, point)
		if (boundary === null || boundary === undefined) return
		const stretch = typeof press.from === 'number' ? trimmedStretch(read.placed, press.from, boundary) : extendedFrom(read.placed, press.from, boundary)
		if (stretch) this.#show(read, stretch)
		else this.#clear()
	}

	/** Selects a stretch of a page's text in its text layer, its handles following; nothing when the layer isn't drawn. */
	#show(read: ReadPage, stretch: Stretch): void {
		const native = this.host.el.ownerDocument.getSelection()
		const layer = this.host.el.querySelector(`.oxidian-pdf-page[data-page="${read.page}"] .oxidian-pdf-text`)
		const ends = layer && stretchEnds(layer, read.text, stretch)
		if (!native || !ends) return
		this.#setting = true
		try {
			native.setBaseAndExtent(ends.anchor.node, ends.anchor.offset, ends.focus.node, ends.focus.offset)
		} finally {
			this.#setting = false
		}
		// (The ends as the selection holds them, which may be other nodes for the same places: compared as such.)
		this.#made = { ...read, stretch, ends: { anchor: { node: native.anchorNode!, offset: native.anchorOffset }, focus: { node: native.focusNode!, offset: native.focusOffset } } }
		this.#draw()
	}

	/** Lets go of the finger's selection (a text tool's drag back over nothing). */
	#clear(): void {
		if (!this.#made) return
		this.#made = null
		this.host.el.ownerDocument.getSelection()?.removeAllRanges()
		this.#draw()
	}

	/**
	 * The selection changed: when something else changed it (a tap elsewhere, a mouse, a mark made), the handles go.
	 * (Chrome tells it a moment after the change, so a change made here is compared too, and is the same.)
	 */
	#selectionChanged(): void {
		const made = this.#made
		if (!made || this.#setting) return
		const native = this.host.el.ownerDocument.getSelection()
		const same = !!native && native.anchorNode === made.ends.anchor.node && native.anchorOffset === made.ends.anchor.offset && native.focusNode === made.ends.focus.node && native.focusOffset === made.ends.focus.offset
		if (same) return
		this.#made = null
		this.#cancelDrag()
		this.#draw()
	}

	/** Lets go of everything: the press, a handle held, the selection's handles (the view closing). */
	#drop(): void {
		this.#endPress()
		this.#cancelDrag()
		this.#made = null
	}

	/* ── The handles ─────────────────────────────────────────────────────── */

	/** A handle: a stem along the end's edge and a knob at its foot, as a mark's (`mark-handles.ts`). */
	#makeHandle(layer: HTMLDivElement, which: MarkEnd): HTMLDivElement {
		const handle = layer.createDiv({ cls: ['oxidian-pdf-handle', 'is-text-end', `is-${which}`] })
		handle.createDiv({ cls: 'oxidian-pdf-handle-stem' })
		handle.createDiv({ cls: 'oxidian-pdf-handle-knob' })
		handle.addEventListener('pointerdown', (e) => this.#handlePressed(which, handle, e))
		handle.addEventListener('pointermove', (e) => {
			if (e.pointerId !== this.#drag?.pointer) return
			e.preventDefault()
			this.#follow(e.clientX, e.clientY)
			this.#edge.moved(e.clientX, e.clientY)
		})
		handle.addEventListener('pointerup', (e) => this.#handleReleased(e))
		handle.addEventListener('pointercancel', (e) => this.#handleReleased(e))
		// (Its presses are its own: neither the editor's long-press menu nor the browser's opens.)
		handle.addEventListener('contextmenu', (e) => e.preventDefault())
		return handle
	}

	/** Places the handles at the selection's ends, or hides them. */
	#draw(): void {
		const layer = this.#layer
		const made = this.#made
		if (!layer) return
		if (!made || this.host.opened() !== made.pdf || !fitOverCanvas(layer, this.host.el)) return void layer.removeClass('is-shown')
		layer.addClass('is-shown')
		const camera = this.host.camera()
		for (const which of ['start', 'end'] as const) {
			const handle = this.#handles[which]
			const edge = endEdge(made.placed, made.stretch, which)
			const foot = edge && layerPoint(made.pdf, made.page, edge.foot, camera)
			const head = edge && layerPoint(made.pdf, made.page, edge.head, camera)
			if (!handle) continue
			handle.toggleClass('is-hidden', !foot || !head)
			if (!foot || !head) continue
			const [dx, dy] = [head.x - foot.x, head.y - foot.y]
			// Turned so its stem runs from the line's foot to its head, as the page shows the line.
			Object.assign(handle.style, { left: `${foot.x}px`, top: `${foot.y}px`, transform: `rotate(${Math.atan2(dx, -dy)}rad)` })
			handle.style.setProperty('--oxidian-pdf-handle-stem', `${Math.hypot(dx, dy)}px`)
			handle.toggleClass('is-dragging', this.#drag?.which === which)
		}
	}

	/** A handle pressed: it's held, keeping the press's distance from its end's edge, and the pop-up keeps out of the way. */
	#handlePressed(which: MarkEnd, handle: HTMLDivElement, e: PointerEvent): void {
		if (e.pointerType === 'mouse' && e.button !== 0) return
		const made = this.#made
		const edge = made && endEdge(made.placed, made.stretch, which)
		const camera = this.host.camera()
		const foot = edge && made && layerPoint(made.pdf, made.page, edge.foot, camera)
		const head = edge && made && layerPoint(made.pdf, made.page, edge.head, camera)
		const layer = this.#layer?.getBoundingClientRect()
		if (!foot || !head || !layer) return
		e.preventDefault()
		e.stopPropagation()
		handle.setPointerCapture?.(e.pointerId)
		const middle = { x: layer.left + (foot.x + head.x) / 2, y: layer.top + (foot.y + head.y) / 2 }
		this.#drag = { which, pointer: e.pointerId, offset: { x: middle.x - e.clientX, y: middle.y - e.clientY } }
		this.#layer?.addClass('is-dragging')
		this.host.holdPopup(true)
		this.#draw()
	}

	/** A handle let go: the pop-up reads the selection where it ends now. */
	#handleReleased(e: PointerEvent): void {
		if (e.pointerId !== this.#drag?.pointer) return
		this.#cancelDrag()
		this.host.readSelection()
	}

	/** A handle let go (or the drag dropped): the pop-up comes back. */
	#cancelDrag(): void {
		const drag = this.#drag
		if (!drag) return
		this.#drag = null
		this.#edge.stop()
		this.#handles[drag.which]?.releasePointerCapture?.(drag.pointer)
		this.#layer?.removeClass('is-dragging')
		this.host.holdPopup(false)
		this.#draw()
	}
}
