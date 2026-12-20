import type { Component } from 'obsidian'
import type { DrawingCamera } from '../../drawings/session.svelte'
import { toDisplay, toUser, type DisplayPoint } from '../core/coords'
import type { HighlightAnnotation, UserPoint } from '../core/types'
import type { PageText } from '../render/page-text'
import { EdgeScroll } from './edge-scroll'
import { canvasBox, fitOverCanvas, handleLayer } from './handle-layer'
import { boundaryNear, draggedEnd, endEdge, markResized, placedText, type MarkEnd, type PlacedText, type Stretch } from './mark-ends'
import type { OpenedPdf } from './opened-pdf.svelte'
import { markStretch } from './text-selection'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Handles on a text mark's ends
	──────────────────────────────
	Design → Text highlights: a text mark clicked (its pop-up open) shows a handle at each end, as text
	selections do on phones. Dragging one moves that end to the character boundary nearest the pointer
	(`mark-ends.ts`), across lines, up to its page's first or last character; the mark is redrawn as it moves
	(`PageLayer.setStandIn`), and on release the note is changed once (`MarkHandlesHost.resize`), which is one
	undo step. Mouse, pen and finger alike (pointer events, captured by the handle). Held near the editor's
	edge, the view moves that way (`edge-scroll.ts`).

	→ KEY: the point matched is the end's edge, not the pointer: a press keeps its distance from the edge's middle
	  as it moves, so a finger on the knob below the line moves the end it holds, not the line under the finger.
	→ KEY: the handles sit in a layer over the editor's canvas, outside the drawing editor: the editor never hears
	  their presses. They are the view's chrome to the pages' clicks (`page-pointer.ts`) and to the end of a text
	  selection (`popup-input.ts`), so pressing one neither lets go of the mark nor opens anything under it.
	→ NOTE: the stand-in is let go right after the note takes the change: the store tells the pages at once
	  (`CompanionStore.change` calls its listeners), so they draw the note's copy before the next frame.
	→ NOTE: a page whose text can't be read gives its marks no handles, and isn't read again for them until
	  another PDF is opened (each redraw, on every camera frame, would read and log it again).
*/

/** What the handles need from the view. */
export interface MarkHandlesHost {
	/** The element around the editor: the handles' layer goes in it. */
	el: HTMLElement
	/** *Reactive*: the text mark selected now, whose ends get handles; null for none. */
	selected(): HighlightAnnotation | null
	/** *Reactive*: the PDF open now; null while none is. */
	opened(): OpenedPdf | null
	/** *Reactive*: the editor's camera. */
	camera(): DrawingCamera
	/** *Reactive*: changes whenever the pages may have moved (`PdfViewContext.pagesPlaced`). */
	pagesPlaced(): number
	/** The world point under client coordinates; null before the pages show. */
	worldAt(clientX: number, clientY: number): DisplayPoint | null
	/** A handle is pressed (true) or let go (false): the pop-up keeps out of the way meanwhile. */
	dragging(on: boolean): void
	/** Moves the view by screen pixels, the zoom kept (a handle held near the edge). */
	pan(dx: number, dy: number): void
	/** An end was dragged and let go somewhere new: the mark is to cover these words of its page, as one undo step. */
	resize(id: string, text: PageText, stretch: Stretch): void
	/**
	 * The other marks on exactly the mark's words, which `resize` moves with it: drawn moving with it meanwhile.
	 * None when not given.
	 */
	mates?(mark: HighlightAnnotation): readonly HighlightAnnotation[]
}

/** A page's text read for the mark selected: which PDF and page it is of. */
interface ReadText {
	pdf: OpenedPdf
	page: number
	text: PageText
	placed: PlacedText
}

/** A handle being dragged. */
interface Drag {
	which: MarkEnd
	pointer: number
	/** The mark as it was when pressed: the one resized. */
	mark: HighlightAnnotation
	/** The other marks on exactly its words then (`MarkHandlesHost.mates`), drawn moving with it. */
	mates: readonly HighlightAnnotation[]
	read: ReadText
	/** Its words when pressed, and now. */
	from: Stretch
	now: Stretch
	/** From the press to the middle of the end's edge (client pixels), kept as the pointer moves. */
	offset: DisplayPoint
}

/** A point in the layer's pixels (which lie over the canvas, whose top-left is the camera's origin). */
type ScreenPoint = DisplayPoint

/**
 * A point in a page's user space, in a handle layer's pixels (`handle-layer.ts`: the camera's origin at its
 * top-left); null when the page isn't placed.
 */
export function layerPoint(pdf: Pick<OpenedPdf, 'arrangement'>, page: number, point: UserPoint, camera: DrawingCamera): ScreenPoint | null {
	const slot = pdf.arrangement.slots[page - 1]?.page
	const matrix = pdf.arrangement.matrices[page - 1]
	if (!slot || !matrix) return null
	const shown = toDisplay(matrix, point)
	return { x: (slot.x + shown.x) * camera.zoom + camera.x, y: (slot.y + shown.y) * camera.zoom + camera.y }
}

/** A world point in a page's user space, even beside the page (an end dragged off it); null when it isn't placed. */
export function pagePoint(pdf: Pick<OpenedPdf, 'arrangement'>, page: number, world: DisplayPoint): UserPoint | null {
	const slot = pdf.arrangement.slots[page - 1]?.page
	const matrix = pdf.arrangement.matrices[page - 1]
	return slot && matrix ? toUser(matrix, { x: world.x - slot.x, y: world.y - slot.y }) : null
}

/** The handles of one view's selected text mark (see the file's notes). */
export class MarkHandles {
	#layer: HTMLDivElement | null = null
	#handles: Partial<Record<MarkEnd, HTMLDivElement>> = {}
	#read: ReadText | null = null
	/** The page text being read (which PDF and page), so it's asked for once. */
	#reading: { pdf: OpenedPdf; page: number } | null = null
	/** Pages whose text couldn't be read, per PDF (see the file's notes). */
	#unread = new WeakMap<OpenedPdf, Set<number>>()
	/** The last mark's words found (`markStretch`, a search of the page when it has no numbers), kept while it's the same. */
	#found: { mark: HighlightAnnotation; text: PageText; stretch: Stretch | null } | null = null
	#drag: Drag | null = null
	#edge: EdgeScroll

	constructor(private host: MarkHandlesHost) {
		this.#edge = new EdgeScroll(
			() => host.el.ownerDocument.defaultView,
			() => canvasBox(host.el),
			(dx, dy) => host.pan(dx, dy),
			(x, y) => this.#follow(x, y)
		)
	}

	/** Shows the handles of the mark selected, following it, the camera and the pages, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		const { layer, remove } = handleLayer(this.host.el)
		this.#layer = layer
		for (const which of ['start', 'end'] as const) this.#handles[which] = this.#make(layer, which)
		owner.register(() => {
			this.cancel()
			remove()
			this.#layer = null
			this.#handles = {}
		})
		owner.register(
			watch(
				() => ({ mark: this.host.selected(), pdf: this.host.opened(), camera: this.host.camera(), placed: this.host.pagesPlaced() }),
				() => this.#draw()
			)
		)
		// (The editor resized without the camera moving: the canvas moved under the layer.)
		const view = this.host.el.ownerDocument.defaultView as (Window & { ResizeObserver?: typeof ResizeObserver }) | null
		if (view?.ResizeObserver) {
			const observer = new view.ResizeObserver(() => this.#draw())
			observer.observe(this.host.el)
			owner.register(() => observer.disconnect())
		}
	}

	/** Whether an end is being dragged. */
	get dragging(): boolean {
		return !!this.#drag
	}

	/**
	 * Stops a drag without changing the note (Escape, the view closing): the mark is drawn as it is again.
	 * @returns whether one was being dragged
	 */
	cancel(): boolean {
		const drag = this.#drag
		if (!drag) return false
		this.#drag = null
		this.#edge.stop()
		this.#handles[drag.which]?.releasePointerCapture?.(drag.pointer)
		drag.read.pdf.layer.setStandIn(null)
		this.#layer?.removeClass('is-dragging')
		this.host.dragging(false)
		this.#draw()
		return true
	}

	/** A handle: a stem along the end's edge and a knob at its foot, which a press drags. */
	#make(layer: HTMLDivElement, which: MarkEnd): HTMLDivElement {
		const handle = layer.createDiv({ cls: ['oxidian-pdf-handle', 'is-text-end', `is-${which}`] })
		handle.createDiv({ cls: 'oxidian-pdf-handle-stem' })
		handle.createDiv({ cls: 'oxidian-pdf-handle-knob' })
		handle.addEventListener('pointerdown', (e) => this.#pressed(which, handle, e))
		handle.addEventListener('pointermove', (e) => this.#moved(e))
		handle.addEventListener('pointerup', (e) => this.#released(e))
		handle.addEventListener('pointercancel', (e) => {
			if (e.pointerId === this.#drag?.pointer) this.cancel()
		})
		// (Its presses are its own: the editor's long-press menu and the browser's own menu stay shut.)
		handle.addEventListener('contextmenu', (e) => e.preventDefault())
		return handle
	}

	/* ── Where the handles stand ─────────────────────────────────────────── */

	/** Places the handles at the ends of the mark selected (as dragged so far), or hides them. */
	#draw(): void {
		const layer = this.#layer
		const drag = this.#drag
		const mark = drag?.mark ?? this.host.selected()
		const pdf = this.host.opened()
		// (The mark let go, or the PDF gone, while dragging: the drag is dropped with it.)
		if (drag && (!pdf || pdf !== drag.read.pdf || this.host.selected()?.id !== drag.mark.id)) return void this.cancel()
		const read = mark && pdf ? this.#textOf(pdf, mark.page) : null
		const stretch = drag?.now ?? (mark && read ? this.#stretchOf(mark, read.text) : null)
		if (!layer || !mark || !read || !stretch || !fitOverCanvas(layer, this.host.el)) return void layer?.removeClass('is-shown')
		layer.addClass('is-shown')
		for (const which of ['start', 'end'] as const) {
			const handle = this.#handles[which]
			const edge = endEdge(read.placed, stretch, which)
			const foot = edge && this.#screen(read.pdf, mark.page, edge.foot)
			const head = edge && this.#screen(read.pdf, mark.page, edge.head)
			if (!handle) continue
			handle.toggleClass('is-hidden', !foot || !head)
			if (!foot || !head) continue
			const [dx, dy] = [head.x - foot.x, head.y - foot.y]
			// Turned so its stem runs from the line's foot to its head, as the page shows the line.
			const turn = Math.atan2(dx, -dy)
			Object.assign(handle.style, { left: `${foot.x}px`, top: `${foot.y}px`, transform: `rotate(${turn}rad)` })
			handle.style.setProperty('--oxidian-pdf-handle-stem', `${Math.hypot(dx, dy)}px`)
			handle.toggleClass('is-dragging', drag?.which === which)
		}
	}

	/** Where a mark's words are in its page's text (`markStretch`), found once while the mark and the text stay. */
	#stretchOf(mark: HighlightAnnotation, text: PageText): Stretch | null {
		const found = this.#found
		if (found?.mark === mark && found.text === text) return found.stretch
		const stretch = markStretch(mark, text)
		this.#found = { mark, text, stretch }
		return stretch
	}

	/**
	 * The page's text and its characters placed, once read; null while it's being read (it draws again then), or
	 * when it couldn't be (see the file's notes).
	 */
	#textOf(pdf: OpenedPdf, page: number): ReadText | null {
		const read = this.#read
		if (read?.pdf === pdf && read.page === page) return read
		if (this.#reading?.pdf === pdf && this.#reading.page === page) return null
		if (this.#unread.get(pdf)?.has(page)) return null
		const reading = { pdf, page }
		this.#reading = reading
		// The glyph-placed text (`placed`), so a handle snaps to the characters as drawn, as a fresh selection does.
		pdf.texts.placed(page).then(
			(text) => {
				if (this.#reading !== reading) return
				this.#reading = null
				this.#read = { pdf, page, text, placed: placedText(text) }
				this.#draw()
			},
			(error: unknown) => {
				if (this.#reading === reading) this.#reading = null
				const unread = this.#unread.get(pdf) ?? new Set<number>()
				unread.add(page)
				this.#unread.set(pdf, unread)
				console.error(`[Oxidian] PDFs: page ${page}’s text could not be read, so its highlights have no handles`, error)
			}
		)
		return null
	}

	/** A point in a page's user space, in the layer's pixels; null when the page isn't placed. */
	#screen(pdf: OpenedPdf, page: number, point: UserPoint): ScreenPoint | null {
		return layerPoint(pdf, page, point, this.host.camera())
	}

	/** A world point in a page's user space, even beside the page (an end dragged off it); null when it isn't placed. */
	#user(pdf: OpenedPdf, page: number, world: DisplayPoint): UserPoint | null {
		return pagePoint(pdf, page, world)
	}

	/* ── Dragging ────────────────────────────────────────────────────────── */

	#pressed(which: MarkEnd, handle: HTMLDivElement, e: PointerEvent): void {
		// (The main button of a mouse; any pen or finger.)
		if (e.pointerType === 'mouse' && e.button !== 0) return
		const mark = this.host.selected()
		const pdf = this.host.opened()
		const read = mark && pdf ? this.#textOf(pdf, mark.page) : null
		const from = mark && read ? this.#stretchOf(mark, read.text) : null
		const edge = read && from ? endEdge(read.placed, from, which) : null
		const foot = edge && pdf && mark ? this.#screen(pdf, mark.page, edge.foot) : null
		const head = edge && pdf && mark ? this.#screen(pdf, mark.page, edge.head) : null
		const layer = this.#layer?.getBoundingClientRect()
		if (!mark || !read || !from || !foot || !head || !layer) return
		e.preventDefault()
		e.stopPropagation()
		this.cancel()
		handle.setPointerCapture?.(e.pointerId)
		const middle = { x: layer.left + (foot.x + head.x) / 2, y: layer.top + (foot.y + head.y) / 2 }
		this.#drag = { which, pointer: e.pointerId, mark, mates: this.host.mates?.(mark) ?? [], read, from, now: from, offset: { x: middle.x - e.clientX, y: middle.y - e.clientY } }
		this.#layer?.addClass('is-dragging')
		this.host.dragging(true)
		this.#draw()
	}

	/** The pointer moved with a handle held: its end follows it, and near the editor's edge the view moves. */
	#moved(e: PointerEvent): void {
		const drag = this.#drag
		if (!drag || e.pointerId !== drag.pointer) return
		e.preventDefault()
		this.#follow(e.clientX, e.clientY)
		this.#edge.moved(e.clientX, e.clientY)
	}

	/** The held end moves to the boundary nearest the edge's middle (the pointer at `clientX`, `clientY`), and the mark is redrawn. */
	#follow(clientX: number, clientY: number): void {
		const drag = this.#drag
		if (!drag) return
		const world = this.host.worldAt(clientX + drag.offset.x, clientY + drag.offset.y)
		const point = world && this.#user(drag.read.pdf, drag.mark.page, world)
		const boundary = point ? boundaryNear(drag.read.placed, point) : null
		if (boundary === null) return
		const now = draggedEnd(drag.read.placed, drag.from, drag.which, boundary)
		if (now.start === drag.now.start && now.end === drag.now.end) return
		drag.now = now
		drag.read.pdf.layer.setStandIn([drag.mark, ...drag.mates].flatMap((mark) => markResized(mark, drag.read.text, now) ?? []))
		this.#draw()
	}

	/** The handle let go: a new place changes the note (one undo step); the stand-in goes once the note's copy is drawn. */
	#released(e: PointerEvent): void {
		const drag = this.#drag
		if (!drag || e.pointerId !== drag.pointer) return
		this.#drag = null
		this.#edge.stop()
		this.#layer?.removeClass('is-dragging')
		const moved = drag.now.start !== drag.from.start || drag.now.end !== drag.from.end
		if (moved) this.host.resize(drag.mark.id, drag.read.text, drag.now)
		this.host.dragging(false)
		// (See the file's notes: the pages already draw the note's copy.)
		drag.read.pdf.layer.setStandIn(null)
		this.#draw()
	}
}
