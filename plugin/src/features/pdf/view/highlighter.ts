import type { App, Component } from 'obsidian'
import { mount, unmount } from 'svelte'
import { newId } from '@oxidian/drawing/model'
import type { HostStep } from '../../drawings/edit'
import { elementAt } from '../../drawings/geometry'
import { isPiece, type DrawingElement } from '../../drawings/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import type { DisplayBox, DisplayPoint } from '../core/coords'
import type { Annotation, Companion, CoverAnnotation, HighlightAnnotation, RedactionAnnotation, TextMarkStyle, UserRect } from '../core/types'
import type { PageText } from '../render/page-text'
import { textDraft, type PdfHostDraft } from './peer-drafts'
import { areaSeenAt, clearAreaToolId, coversTouched, movedArea, redactToolId, type AreaAnnotation, type AreaSeen } from './area-marks'
import { AreaSelection } from './area-selection.svelte'
import { selectionItemsFor, type PdfSelectionItem, type PdfViewContext } from './extensions'
import { popupColours, readColourMemory, withRecent, type ColourMemory } from './highlight-colours'
import { exactMarks, highlightAt, highlightSelection, markSelection, marksOn, marksSelection, stretchMates } from './highlights'
import { markStyleOf, selectsText } from './host-tools'
import type { KeyCapture } from './keys-capture'
import { withMarkResized, type Stretch } from './mark-ends'
import { MarkHandles } from './mark-handles'
import { changeMarks, finishStep, type MarkChange } from './mark-history'
import type { OpenedPdf } from './opened-pdf.svelte'
import type { PagePointer } from './page-pointer'
import { popupKey, pressEndsSelection } from './popup-input'
import type { Edges } from './popup-place'
import { RectHandles, type PageRect } from './rect-handles'
import SelectionPopup from './SelectionPopup.svelte'
import { readSelection } from './selection-reader'
import { copyRegionItemId } from './selection-items'
import { SelectionPopupState } from './selection-popup.svelte'
import type { PdfTextSelection } from './text-selection'
import { watch } from './watch.svelte'
import { WordSelection } from './word-select'

/*
	──────────────────────────────
	   Highlighting selected text
	──────────────────────────────
	The selection pop-up and what it does (design → Text highlights): text selected on the pages (with the
	pointer over text, *Select text*, or a text-marking tool) is read in Obsidian's numbering; a colour, a style
	or 1–6 marks it (`highlights.ts`); a text-marking tool marks each selection as soon as it's made. Clicking a
	highlight selects it: the pop-up then recolours, restyles or deletes it (Delete and Backspace too), and its
	items act on it. Clicking a cleared area or a redaction mark selects it the same way, to delete it. Arrows
	attach to highlights through the editor's `attachTargets` (`editor-bridge.ts`).

	Cleared areas are selected beside the editor's elements too (`DrawingHost.marks`): Select's marquee takes
	those it touches, Shift and a click adds one or lets it go, and Delete, Backspace or the editor's *Delete*
	deletes them with the elements selected, as ONE undo step (`History.pushStep`'s `joined`). Only their gutter
	markers and their outline show them selected: the pop-up is for one clicked alone.

	→ KEY: what the pop-up acts on is read when it opens and kept: pressing a button in it neither moves the
	  focus nor clears the selection, but even a selection that changes meanwhile can't change what is marked.
	→ NOTE: the colour picked last (and the custom colours used lately) are this device's, for every PDF.
	→ KEY: what the pop-up shows picked is what the words have now (`SelectionPopupState.refresh`), never a colour
	  or style picked for other text: a lit style button means the words have a mark in that style.
	→ KEY: several marks on the same words (design → Text highlights, "Several marks on the same words"): the
	  pop-up stays open after each change, on the marks it made (`focus`, outlined, with handles), so another
	  can be added without selecting the text again. A colour colours the marks it is on; over selected text, it
	  highlights it. A style button not lit adds a mark in that style over the same words, in the colour
	  ringed (or the colour picked last). A lit one takes that style off (its marks covering the words, whole):
	  the pop-up then stays on the words' other marks, and closes when none is left.
	→ KEY: each change made here (marked, recoloured, restyled, resized, deleted) is one step of the editor's
	  undo (`mark-history.ts`), in one order with ink.
	→ KEY: a highlight clicked has a handle at each end (`mark-handles.ts`): dragging one moves that end over the
	  page's text, with every other mark on exactly those words (`stretchMates`), and the pop-up stays out of the
	  way until it's let go. A cleared area or redaction mark clicked is moved and resized the same way
	  (`rect-handles.ts`): with Select, a press on it (not on a shape over it) moves it. A cleared area moved
	  takes the paper's colour around its new place, sampled as a new one's is, once it's there. A redaction
	  mark made from text keeps its shape: its words are what the redacted copy checks are gone.
	→ KEY: with the pointer tool, a shape over a highlight or area is the editor's: clicking it selects the
	  shape, never what's under it, or Delete would delete what the person doesn't see selected. A press
	  elsewhere lets go of what was clicked, for the same reason.
*/

/** How far past a shape's outline a click is still the shape's (screen pixels), as `text-hover.ts`. */
const shapeReach = 14

/** The rectangles of a highlight (its lines), a cleared area or a redaction mark (user space); none for other kinds. */
function rectsOf(a: Annotation): UserRect[] {
	if (a.type === 'highlight') return (a as HighlightAnnotation).quads
	if (a.type === 'cover') return [(a as { rect: UserRect }).rect]
	if (a.type === 'redaction') return (a as { rects: UserRect[] }).rects
	return []
}

/** Where this device keeps the pop-up's colours. */
const colourMemoryKey = 'oxidian-pdf-highlight-colours'

/** What the highlighter needs from the view. */
export interface HighlighterHost {
	app: App
	opened(): OpenedPdf | null
	session: DrawingSession
	/** The element around the editor: the pop-up's container. */
	el: HTMLElement
	context: PdfViewContext
	/** The editor's elements as it shows them (world units): a click on one is the editor's. */
	elements(): readonly DrawingElement[]
	/**
	 * Whether the view hides a mark now (`PdfViewContext.hide`): a hidden one can't be clicked, and a clicked one
	 * is let go when it's hidden. Reads `$state`.
	 */
	hides(mark: Annotation): boolean
	/** A change was refused: the note waits for its PDF. */
	refused(): void
}

/** A DOM rectangle as edges in a container's pixels. */
const edgesIn = (rect: { left: number; top: number; right: number; bottom: number }, container: DOMRect): Edges => ({
	left: rect.left - container.left,
	top: rect.top - container.top,
	right: rect.right - container.left,
	bottom: rect.bottom - container.top
})

/** A marquee smaller than this on screen (pixels) is a click, which the click selects with (`clicked`). */
const clickSlop = 4

export class Highlighter {
	readonly popup: SelectionPopupState
	/** The cleared areas and redaction marks selected now: one clicked, or cleared areas a marquee or Shift took. */
	readonly areas = new AreaSelection()
	#memory: ColourMemory
	/** Where the open pop-up points, in client pixels, asked again whenever the camera moves. */
	#anchor: (() => { left: number; top: number; right: number; bottom: number } | null) | null = null
	/**
	 * Whether the pop-up is on words whose last mark just went (a lit style taken off, or Delete): it stays on
	 * them, pointing where the marks were, so another colour or style can be picked, until a press elsewhere,
	 * Escape, or a new selection. The page's text selection was let go when it moved onto the marks, so the
	 * selection's own "it went" (`#selectionChanged`) must not close it.
	 */
	#onBareWords = false
	/** The PDF's companion store now (asked again when a change made here is undone: `changeMarks`). */
	readonly #store = () => this.host.opened()?.store
	/** Says an undo or redo of a change made here was turned away (`changeMarks`). */
	readonly #refused = () => this.host.refused()
	/** Counts reads of the native selection, so a slow one that's been overtaken is dropped. */
	#reads = 0
	/** The text being selected with a text-marking tool, as the others are shown it (`#shareSelection`); null when none. */
	#sharing: PdfHostDraft | null = null
	/** The handles on the highlight clicked; made when the view listens. */
	#handles: MarkHandles | null = null
	/** One of them is held: the pop-up isn't placed meanwhile. */
	#resizing = false
	/** The handles on a cleared area or redaction mark clicked; made when the view listens. */
	#areaHandles: RectHandles | null = null
	/** Keeps a double-click's selection to its words (`word-select.ts`). */
	readonly #words = new WordSelection()

	constructor(private host: HighlighterHost) {
		this.#memory = readColourMemory(host.app.loadLocalStorage(colourMemoryKey))
		this.popup = new SelectionPopupState({
			pickColour: (colour) => this.#pickColour(colour),
			pickStyle: (style) => this.#pickStyle(style),
			run: (item) => this.#run(item),
			remove: () => this.#remove()
		})
	}

	/** What the pop-up acts on now: text selected on the pages, or a highlight clicked. */
	get selection(): PdfTextSelection | null {
		return this.popup.selection
	}

	/** Mounts the pop-up and starts listening, for as long as `owner` is loaded. */
	listen(owner: Component, keys: KeyCapture, pointer: PagePointer): void {
		const { el, session } = this.host
		const shown = mount(SelectionPopup, { target: el, props: { popup: this.popup } })
		owner.register(() => void unmount(shown))
		// (After the press ends the selection is final; the browser updates it after the event. A double-click's is
		// kept to its words first: the clicks are counted by `mouseup`, which comes after `pointerup`.)
		owner.registerDomEvent(el, 'pointerdown', (e) => {
			if (pressEndsSelection(e.target)) this.#words.pressed(e)
		})
		owner.registerDomEvent(el, 'mouseup', (e) => this.#words.released(e))
		owner.registerDomEvent(el, 'pointerup', (e) => {
			if (!pressEndsSelection(e.target)) return
			window.setTimeout(() => {
				// (The pop-up opens whatever became of keeping the words: a failure there leaves the browser's selection.)
				try {
					this.#settleWords()
				} catch (error) {
					console.error('[Oxidian] PDFs: could not keep the selection to its words', error)
				}
				void this.#readNative()
			}, 0)
		})
		owner.registerDomEvent(el.ownerDocument, 'selectionchange', () => this.#selectionChanged())
		owner.registerDomEvent(el, 'pointerdown', (e) => this.pressed(e), { capture: true })
		owner.register(keys.add((e, down) => this.key(e, down)))
		owner.register(pointer.add({ hover: (_e, world) => !!this.#markUnder(world), click: (e, world) => this.clicked(e, world) }))
		this.#handles = new MarkHandles({
			el,
			selected: () => this.#clickedHighlight(),
			opened: () => this.host.opened(),
			camera: () => session.camera,
			pagesPlaced: () => this.host.context.pagesPlaced,
			worldAt: (x, y) => this.host.context.worldAt(x, y),
			pan: (dx, dy) => this.#pan(dx, dy),
			dragging: (on) => this.#holdPopup(on),
			resize: (id, text, stretch) => this.resizeMark(id, text, stretch),
			mates: (mark) => stretchMates(this.#shownAnnotations(), mark)
		})
		this.#handles.listen(owner)
		this.#areaHandles = new RectHandles({
			el,
			target: () => this.#movableArea(),
			camera: () => session.camera,
			pagesPlaced: () => this.host.context.pagesPlaced,
			page: (page) => {
				const arrangement = this.host.opened()?.arrangement
				const slot = arrangement?.slots[page - 1]?.page
				const matrix = arrangement?.matrices[page - 1]
				return slot && matrix ? { slot, matrix } : null
			},
			worldAt: (x, y) => this.host.context.worldAt(x, y),
			pan: (dx, dy) => this.#pan(dx, dy),
			preview: (target, rect) => this.#previewArea(target, rect),
			moved: (target, rect) => {
				if (target.id) void this.moveArea(target.id, rect)
			}
		})
		owner.register(this.#areaHandles.listen())
		// (After `pressed`, which keeps the area selected for a press on it.)
		owner.registerDomEvent(el, 'pointerdown', (e) => this.#pressedOnArea(e), { capture: true })
		owner.register(watch(() => session.camera, () => this.#place()))
		// A selected highlight changed or went elsewhere (undo in another pane, the note edited): the pop-up follows.
		owner.register(watch(() => this.host.opened()?.store.companion, () => this.#follow()))
		// A clicked mark hidden (a *Show* toggle turned off) is let go: Delete never deletes what can't be seen.
		owner.register(
			watch(
				() => this.#clickedHidden(),
				(hidden) => {
					if (hidden) this.close()
				}
			)
		)
		// What's selected is outlined on the pages: the text marks the pop-up is on, else the areas.
		owner.register(watch(() => (this.popup.focus.length ? this.popup.focus.map((mark) => mark.id) : this.areas.ids), (ids) => this.host.opened()?.layer.setSelected(ids)))
	}

	/**
	 * Moves a text mark's ends over other words of its page (its handles dragged), with every other mark shown on
	 * exactly its words (`stretchMates`: a highlight and an underline made together stay together), as one undo
	 * step; their ids, colours, styles and comments stay (`mark-ends.ts` `withMarkResized`). Says so when the
	 * note refuses it.
	 * @param text - the mark's page's text, as the stretch was found in
	 */
	resizeMark(id: string, text: PageText, stretch: Stretch): void {
		const store = this.host.opened()?.store
		const mark = store?.companion.annotations.find((a): a is HighlightAnnotation => a.id === id && a.type === 'highlight')
		if (!store || !mark) return
		const ids = [id, ...stretchMates(this.#shownAnnotations(), mark).map((mate) => mate.id)]
		if (!changeMarks(this.#store, this.host.session, (companion) => ids.reduce((c, each) => withMarkResized(c, each, text, stretch), companion), this.#refused)) this.host.refused()
		this.#follow()
	}

	/** The highlight clicked, while it's shown: the one whose ends have handles. Reads `$state`. */
	#clickedHighlight(): HighlightAnnotation | null {
		const highlight = this.popup.selection?.highlight
		return highlight && !this.host.hides(highlight) ? highlight : null
	}

	/** Moves the view by screen pixels, the zoom kept, through the editor's camera (the view's limits apply). */
	#pan(dx: number, dy: number): void {
		const { x, y, zoom } = this.host.session.camera
		this.host.session.setCamera?.({ x: x + dx, y: y + dy, zoom })
	}

	/**
	 * A handle is held (the pop-up hides, so it covers no text the end could go to) or let go (it comes back): a
	 * mark's, an area's, or a finger's selection's (`touch-text.ts`).
	 */
	holdPopup(on: boolean): void {
		this.#holdPopup(on)
	}

	/**
	 * Reads the text selected on the pages, as at the end of a press, and opens the pop-up on it (or marks it, with
	 * a text-marking tool): a finger's selection, made when no press ended over it (`touch-text.ts`).
	 */
	readSelection(): void {
		void this.#readNative()
	}

	#holdPopup(on: boolean): void {
		this.#resizing = on
		if (on) this.popup.anchor = null
		else this.#place()
	}

	/* ── Areas moved and resized (their handles, `rect-handles.ts`) ───────── */

	/**
	 * Moves or resizes a cleared area or redaction mark to a rectangle on its page, as one undo step. A cleared
	 * area then takes the paper's colour around its new place, once sampled, as part of that same step
	 * (`finishStep`); not when it has changed again by then. Says so when the note refuses it.
	 * @returns once the paper is sampled (a test waits for it); the move itself is made at once
	 */
	async moveArea(id: string, rect: UserRect): Promise<void> {
		const pdf = this.host.opened()
		const area = pdf?.store.companion.annotations.find((a) => a.id === id && !a.unplaced)
		if (!pdf || !area) return
		let step: MarkChange[] = []
		const edit = (companion: Companion) => ({ ...companion, annotations: companion.annotations.map((a) => (a.id === id ? movedArea(a, rect, null) : a)) })
		if (!changeMarks(this.#store, this.host.session, edit, this.#refused, (changes) => (step = changes))) {
			this.host.refused()
			return
		}
		if (area.type !== 'cover') return
		const paper = await pdf.layer.paperAround(area.page, rect).catch((error: unknown) => {
			console.error('[Oxidian] PDFs: couldn’t sample the paper’s colour around a cleared area moved; it keeps its own', error)
			return null
		})
		const moved = step.find((change) => change.id === id)?.after
		if (paper && moved && this.host.opened() === pdf) finishStep(pdf.store, step, movedArea(moved, rect, paper))
	}

	/**
	 * The cleared area or redaction mark clicked (its pop-up open), shown, while it can be moved: every cleared
	 * area, and a redaction mark of one rectangle not made from text. Reads `$state`.
	 * → NOTE: not areas a marquee or Shift took: the editor's own elements may be selected with them, and only the
	 *   editor moves those.
	 */
	#movableArea(): PageRect | null {
		const id = this.popup.area?.id
		const area = id ? this.host.opened()?.store.companion.annotations.find((a) => a.id === id && !a.unplaced) : null
		if (!area || this.host.hides(area)) return null
		if (area.type === 'cover') return { id: area.id, page: area.page, rect: (area as CoverAnnotation).rect }
		const mark = area as RedactionAnnotation
		if (area.type === 'redaction' && mark.rects.length === 1 && !mark.text) return { id: area.id, page: area.page, rect: mark.rects[0] }
		return null
	}

	/** An area being dragged is drawn where it would go (null: as the note has it), and the pop-up keeps out of the way. */
	#previewArea(target: PageRect, rect: UserRect | null): void {
		const area = this.host.opened()?.store.companion.annotations.find((a) => a.id === target.id)
		this.host.opened()?.layer.setStandIn(rect && area ? movedArea(area, rect, null) : null)
		this.#holdPopup(!!rect)
	}

	/**
	 * A press with Select on the editor's canvas over the area clicked (not on a shape over it): the area's handles
	 * take it, to move it (with Shift, along a line), and the editor never hears it. A click, Shift's too, is still
	 * the pages' (`clicked`).
	 */
	#pressedOnArea(e: PointerEvent): void {
		const target = this.#movableArea()
		const onCanvas = (e.target as Element | null)?.closest?.('.oxidian-drawing-canvas, .oxidian-drawing-background')
		if (!target || !onCanvas || this.host.session.activeTool !== 'select') return
		const world = this.host.context.worldAt(e.clientX, e.clientY)
		if (!world || this.#markUnder(world)?.id !== target.id) return
		if (this.#areaHandles?.pressInside(e)) e.stopPropagation()
	}

	/** Closes the pop-up and lets go of a selected highlight or areas; `clearText` also clears the selected text. */
	close(clearText = false): void {
		this.popup.close()
		this.#anchor = null
		this.#onBareWords = false
		this.areas.set([])
		this.host.opened()?.layer.setSelected(null)
		if (clearText) this.#letGoOfPageText()
	}

	/* ── Areas selected beside the editor's elements (`DrawingHost.marks`) ──── */

	/**
	 * Select's marquee ended over a world box: the cleared areas shown that it touches are selected (with those
	 * before, `add`). A marquee too small to be one is the click's, which selects as a click does (`clicked`).
	 */
	marqueed(box: DisplayBox, add: boolean): void {
		const zoom = this.host.session.camera.zoom
		if (box.w * zoom < clickSlop && box.h * zoom < clickSlop) return
		const touched = coversTouched(this.#shownAnnotations(), box, (page, rect) => this.host.context.worldBox(page, rect)).map((cover) => cover.id)
		// (The pop-up is for one area clicked alone, or text: a marquee's selection has none.)
		if (this.popup.selection || this.popup.area) this.#closePopup()
		this.areas.set(touched, add)
	}

	/**
	 * Deletes the areas selected (their originals come back) as one change to the note, and lets them go.
	 * @returns the step that takes it back, for the editor to keep with its own deletion; null when none were
	 *   selected or the note refused it (said so)
	 */
	deleteAreas(): HostStep | null {
		const ids = new Set(this.areas.ids)
		if (!ids.size) return null
		let step: HostStep | null = null
		this.#removeIds(ids, { recordStep: (made) => (step = made) })
		this.close()
		return step
	}

	/**
	 * Selects an area as a click on it does (its pop-up opens), from outside the pages (its gutter marker).
	 * Nothing when it's hidden or gone.
	 */
	selectArea(id: string): void {
		const area = this.#shownAnnotations().find((a): a is AreaAnnotation => a.id === id && (a.type === 'cover' || a.type === 'redaction') && !a.unplaced)
		if (!area) return
		this.#letGoOfPageText()
		this.areas.set([area.id])
		this.#openArea(area)
	}

	/** Closes the pop-up alone, the areas selected staying. */
	#closePopup(): void {
		this.popup.close()
		this.#anchor = null
	}

	/* ── Reading what's selected ─────────────────────────────────────────── */

	/**
	 * Lets go of text selected on this view's pages. A selection anywhere else stays: the companion note open in
	 * the next pane, where the person may be typing while the pop-up follows its marks (`#follow`).
	 */
	#letGoOfPageText(): void {
		const native = this.host.el.ownerDocument.getSelection()
		const pages = this.host.el.querySelector('.oxidian-pdf-pages')
		if (!native?.rangeCount || !pages?.contains(native.getRangeAt(0).commonAncestorContainer)) return
		native.removeAllRanges()
	}

	/** A press ended: a double-click's selection is kept to its words, a Shift-click after one extends it by words. */
	#settleWords(): void {
		const native = this.host.el.ownerDocument.getSelection()
		const pages = this.host.el.querySelector('.oxidian-pdf-pages')
		if (native && pages) this.#words.settle(native, pages)
	}

	/** A press ended: text selected on the pages opens the pop-up, or is marked at once by a text-marking tool. */
	async #readNative(): Promise<void> {
		const opened = this.host.opened()
		const native = this.host.el.ownerDocument.getSelection()
		const pages = this.host.el.querySelector('.oxidian-pdf-pages')
		if (!opened || !native || native.isCollapsed || !native.rangeCount || !pages) return
		const range = native.getRangeAt(0)
		if (!pages.contains(range.commonAncestorContainer)) return
		const read = ++this.#reads
		const selection = await readSelection(range, pages, opened.texts)
		if (read !== this.#reads || this.host.opened() !== opened || !selection) return
		const style = markStyleOf(this.host.session.activeTool)
		if (style) {
			const shared = this.#sharing
			this.#sharing = null
			const marked = this.#mark(selection, this.#memory.last, style)
			// (The others saw it being selected: kept until the mark reaches them, or gone when it wasn't made.)
			if (shared && marked) this.host.session.hostDraft?.drop(shared)
			else if (shared) this.host.session.hostDraft?.cancel()
			native.removeAllRanges()
			return
		}
		this.host.opened()?.layer.setSelected(null)
		this.#open(selection, () => {
			const rect = range.getBoundingClientRect()
			return rect.width || rect.height ? rect : null
		})
	}

	/** The selected text went (a click elsewhere): its pop-up closes. A pop-up on text marks stays. */
	#selectionChanged(): void {
		this.#shareSelection()
		if (!this.popup.selection || this.popup.focus.length || this.#onBareWords) return
		const native = this.host.el.ownerDocument.getSelection()
		if (!native || native.isCollapsed) this.close()
	}

	/**
	 * While text is being selected with a text-marking tool, the others (bound live) see it grow in this person's
	 * colour, on its pages (`peer-drafts.ts`); a selection let go of unmarked is taken back from them.
	 */
	#shareSelection(): void {
		const channel = this.host.session.hostDraft
		const style = markStyleOf(this.host.session.activeTool)
		const opened = this.host.opened()
		const native = this.host.el.ownerDocument.getSelection()
		const pages = this.host.el.querySelector('.oxidian-pdf-pages')
		const range = native && !native.isCollapsed && native.rangeCount ? native.getRangeAt(0) : null
		const body = channel && style && opened && range && pages?.contains(range.commonAncestorContainer) ? textDraft(style, this.#memory.last, this.#worldBoxes(range), opened.arrangement) : null
		if (body) {
			this.#sharing = body
			channel!.hold(body)
			return
		}
		if (!this.#sharing) return
		this.#sharing = null
		channel?.cancel()
	}

	/** A range's boxes on screen, in world units (the pages' text is laid out in the world, turned with its page). */
	#worldBoxes(range: Range): DisplayBox[] {
		const boxes: DisplayBox[] = []
		for (const rect of range.getClientRects()) {
			if (!rect.width || !rect.height) continue
			const a = this.host.context.worldAt(rect.left, rect.top)
			const b = this.host.context.worldAt(rect.right, rect.bottom)
			if (a && b) boxes.push({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) })
		}
		return boxes
	}

	/* ── The pop-up ──────────────────────────────────────────────────────── */

	/**
	 * Opens the pop-up on selected text, or on text marks (`focus`; by default the selection's highlight).
	 * @param anchor - where it points, asked again whenever the camera moves
	 */
	#open(selection: PdfTextSelection, anchor: () => { left: number; top: number; right: number; bottom: number } | null, focus?: readonly HighlightAnnotation[]): void {
		this.#anchor = anchor
		this.#onBareWords = false
		this.areas.set([])
		this.popup.show(selection, { items: selectionItemsFor(selection, this.host.context), colours: popupColours(this.#memory.recent), annotations: this.#shownAnnotations(), ...(focus ? { focus } : {}) })
		this.#place()
	}

	/**
	 * Moves the pop-up onto text marks (one per page), as after marking selected text: the text is let go, so the
	 * marks show in their colours, outlined; a single one gets its handles.
	 * @param text - the words as quoted, kept from the selection they were made from (else their quotes')
	 */
	#onMarks(marks: readonly HighlightAnnotation[], text?: string): void {
		this.#letGoOfPageText()
		const ids = marks.map((mark) => mark.id)
		this.#open({ ...marksSelection(marks), ...(text !== undefined ? { text } : {}) }, () => this.#clientBox(ids), marks)
	}

	/**
	 * Opens the pop-up over a cleared area or redaction mark clicked: it can be deleted.
	 * @param onPart - where it was clicked on a moved part, which may be far from its own place; null there
	 */
	#openArea(area: AreaAnnotation, onPart: AreaSeen['onPart'] = null): void {
		this.#anchor = () => (onPart ? this.#boxAround(onPart.page, onPart.rects) : this.#clientBox([area.id]))
		const { popup } = this
		popup.selection = null
		popup.items = []
		popup.area = area
		this.#place()
	}

	/** Points the open pop-up at what it acts on (again, after the camera moved). */
	#place(): void {
		if (this.#resizing || !this.#anchor || (!this.popup.selection && !this.popup.area)) return
		const rect = this.#anchor()
		if (!rect) {
			// (Nowhere to point: the pop-up closes, the areas selected stay selected.)
			this.#closePopup()
			return
		}
		const box = this.host.el.getBoundingClientRect()
		this.popup.bounds = { w: box.width, h: box.height }
		this.popup.anchor = edgesIn(rect, box)
	}

	/**
	 * A colour (design → Text highlights): it colours the marks the pop-up is on; over selected text, it
	 * highlights the text (recolouring a highlight exactly there), and the pop-up is then on that highlight.
	 * Either way it is the colour ringed, which the style buttons mark in next.
	 */
	#pickColour(colour: string): void {
		const selection = this.popup.selection
		if (!selection) return
		this.#remember(colour)
		const focus = new Set(this.popup.focus.map((mark) => mark.id))
		if (focus.size) {
			this.#recolour(focus, colour)
			this.#follow()
			return
		}
		this.#markAndStay(selection, colour, 'highlight')
	}

	/**
	 * A style (design → Text highlights): not lit, it adds a mark in it over the same words, in the colour ringed
	 * (or, with none, the colour picked last), and the pop-up is then on it. Lit, it takes the style off.
	 */
	#pickStyle(style: TextMarkStyle): void {
		const selection = this.popup.selection
		if (!selection) return
		// (Lit, picked again, is taken off, as a toggle; marks are stacked in other styles only.)
		if (style in this.popup.styles) {
			this.#unmark(selection, style)
			return
		}
		this.#markAndStay(selection, this.popup.colour ?? this.#memory.last, style)
	}

	/**
	 * Marks the words the pop-up is on (`markSelection`, one undo step) and keeps it open, on the marks made, so
	 * another can be added there.
	 */
	#markAndStay(selection: PdfTextSelection, colour: string, style: TextMarkStyle): void {
		const store = this.host.opened()?.store
		if (!store) return
		let ids: string[] = []
		const edit = (companion: Companion) => {
			const marked = markSelection(companion, selection, colour, style, newId)
			ids = marked.ids
			return marked.companion
		}
		if (!changeMarks(this.#store, this.host.session, edit, this.#refused)) {
			this.host.refused()
			return
		}
		const annotations = this.host.opened()?.store.companion.annotations ?? []
		const marks = ids.map((id) => annotations.find((a): a is HighlightAnnotation => a.id === id && a.type === 'highlight')).filter((mark) => !!mark)
		if (marks.length) this.#onMarks(marks, selection.text)
		else this.close(true)
	}

	/**
	 * Takes a style off: every shown mark in it on the words (`marksOn`), whole, as one step. A mark running past
	 * the words goes whole too: a mark is never cut. The pop-up stays (`#follow`).
	 */
	#unmark(selection: PdfTextSelection, style: TextMarkStyle): void {
		this.#removeIds(new Set(marksOn(this.#shownAnnotations(), selection, style).map((mark) => mark.id)))
		this.#follow()
	}

	#run(item: PdfSelectionItem): void {
		const selection = this.popup.selection
		if (!selection) return
		this.close()
		Promise.resolve(item.run(selection, this.host.context)).catch((error: unknown) => console.error(`[Oxidian] PDFs: “${item.label}” failed`, error))
	}

	/**
	 * Deletes what the pop-up is on: its text marks (it then stays on the words' other marks, `#follow`), or a
	 * cleared area (its original comes back) or redaction mark.
	 */
	#remove(): void {
		const focus = this.popup.focus.map((mark) => mark.id)
		if (focus.length) {
			this.#removeIds(new Set(focus))
			this.#follow()
			return
		}
		const ids = this.areas.ids.length ? this.areas.ids : this.popup.area ? [this.popup.area.id] : []
		if (!ids.length) return
		this.#removeIds(new Set(ids))
		this.close()
	}

	/**
	 * Deletes annotations from the note, as one undo step (`changeMarks`); nothing when none are given.
	 * @param history - what takes the step: the editor's history (by default), or a caller that keeps it
	 */
	#removeIds(ids: ReadonlySet<string>, history: Pick<DrawingSession, 'recordStep'> = this.host.session): void {
		const store = this.host.opened()?.store
		if (!ids.size || !store) return
		const kept = (list: readonly Annotation[] | undefined) => (list ?? []).filter((a) => !ids.has(a.id))
		if (!changeMarks(this.#store, history, (c) => ({ ...c, annotations: kept(c.annotations), unplaced: kept(c.unplaced) }), this.#refused)) this.host.refused()
	}

	/** The companion's annotations the person can see now (the view hides none of them). */
	#shownAnnotations(): Annotation[] {
		return (this.host.opened()?.store.companion.annotations ?? []).filter((a) => !this.host.hides(a))
	}

	/** The colour picked: the highlight tools' colour from now on, and a custom one is kept among the recent. */
	#remember(colour: string): void {
		this.#memory = { last: colour, recent: withRecent(this.#memory.recent, colour) }
		this.host.app.saveLocalStorage(colourMemoryKey, this.#memory)
		this.popup.colour = colour
		this.popup.colours = popupColours(this.#memory.recent)
	}

	/* ── Changing the note ───────────────────────────────────────────────── */

	/** Marks a selection in the companion note (`markSelection`); whether it was marked. */
	#mark(selection: PdfTextSelection, colour: string, style: TextMarkStyle): boolean {
		const store = this.host.opened()?.store
		if (!store) return false
		if (changeMarks(this.#store, this.host.session, (companion) => markSelection(companion, selection, colour, style, newId).companion, this.#refused)) return true
		this.host.refused()
		return false
	}

	/** Recolours text marks, as one undo step. */
	#recolour(ids: ReadonlySet<string>, colour: string): void {
		const store = this.host.opened()?.store
		if (!store) return
		const accepted = changeMarks(this.#store, this.host.session, (companion) => ({ ...companion, annotations: companion.annotations.map((a) => (ids.has(a.id) && a.type === 'highlight' ? ({ ...a, color: colour } as HighlightAnnotation) : a)) }), this.#refused)
		if (!accepted) this.host.refused()
	}

	/**
	 * What the pop-up is on changed in the note (a change made here, undo in another pane, the note edited): it
	 * shows it as it is now. Text marks of it gone, it moves to the other marks on exactly its words
	 * (`exactMarks`), or closes when none is left; over selected text, it shows lit what the text has now.
	 */
	#follow(): void {
		const annotations = this.host.opened()?.store.companion.annotations ?? []
		this.areas.keep((id) => annotations.some((a) => a.id === id && !a.unplaced))
		const area = this.popup.area
		if (area) {
			const now = annotations.find((a) => a.id === area.id) as AreaAnnotation | undefined
			if (!now || now.unplaced) this.close()
			else if (now !== area) {
				this.popup.area = now
				// (Moved or resized: the pop-up points at it again.)
				this.#place()
			}
			return
		}
		const { selection, focus } = this.popup
		if (!selection) return
		const shown = this.#shownAnnotations()
		if (!focus.length) {
			this.popup.refresh(shown)
			return
		}
		const now = focus.map((mark) => shown.find((a): a is HighlightAnnotation => a.id === mark.id && a.type === 'highlight' && !a.unplaced)).filter((mark) => !!mark)
		if (now.length === focus.length && now.every((mark, i) => mark === focus[i])) {
			this.popup.refresh(shown)
			return
		}
		const next = now.length ? now : (exactMarks(shown, selection) ?? [])
		if (!next.length) {
			this.#stayOnBareWords(focus)
			return
		}
		// (The words unchanged, as quoted from the selection they were made from, are kept.)
		const same = next.length === selection.parts.length && next.every((mark, i) => mark.quote.exact === selection.parts[i]?.quote.exact)
		// (Resized, its lines moved: the pop-up points at them again.)
		this.#onMarks(next, same ? selection.text : undefined)
	}

	/**
	 * The pop-up's last marks on its words went: it stays on the words, as over selected text (nothing lit), so
	 * another colour or style can be picked (2026-12-16, Arthur: "keep the menu open until user clicks away"). It
	 * points where the marks were, from their lines as they were (they're gone from the note).
	 * @param gone - the marks the pop-up was on, as they were before they went
	 */
	#stayOnBareWords(gone: readonly HighlightAnnotation[]): void {
		this.#anchor = () => this.#boxOf(gone)
		// The selection forgets the mark it was made from: with it, the handles would stay on a mark that's gone,
		// and Copy link / quote / footnote would anchor to its id instead of making a new anchor.
		const selection = this.popup.selection
		if (selection?.highlight) {
			const { highlight: _gone, ...bare } = selection
			this.popup.selection = bare
			this.popup.items = selectionItemsFor(bare, this.host.context)
		}
		this.popup.focus = []
		this.popup.refresh(this.#shownAnnotations())
		this.#onBareWords = true
		this.#place()
	}

	/** Whether the highlight, cleared area or redaction mark clicked, or an area selected, is hidden now. */
	#clickedHidden(): boolean {
		const marks = this.popup.area ? [this.popup.area] : this.popup.focus
		if (marks.some((mark) => this.host.hides(mark))) return true
		if (!this.areas.ids.length) return false
		const annotations = this.host.opened()?.store.companion.annotations ?? []
		return annotations.some((a) => this.areas.has(a.id) && this.host.hides(a))
	}

	/* ── Highlights, cleared areas and redaction marks on the pages ────────── */

	/**
	 * The highlight (else the cleared area or redaction mark) under a world point, while a tool that selects, or
	 * selects text, or makes areas, is in use; null over a shape, which is the editor's (see the file's notes).
	 * Marks the view hides aren't under it.
	 */
	#markUnder(world: DisplayPoint): HighlightAnnotation | AreaAnnotation | null {
		return this.#seenUnder(world)?.mark ?? null
	}

	/** `#markUnder`, with where it's seen when that's on a moved part (`AreaSeen`). */
	#seenUnder(world: DisplayPoint): { mark: HighlightAnnotation | AreaAnnotation; onPart: AreaSeen['onPart'] } | null {
		const tool = this.host.session.activeTool
		if (tool !== 'select' && tool !== 'hand' && tool !== clearAreaToolId && tool !== redactToolId && !selectsText(tool)) return null
		const over = tool === 'select' ? elementAt(this.host.elements(), world, shapeReach / this.host.session.camera.zoom) : null
		// (A moved part of a page is words as the page's are: a highlight on them is clicked through it, an area isn't.)
		if (over && !isPiece(over)) return null
		const at = this.host.context.pageAt(world)
		const opened = this.host.opened()
		if (!at || !opened) return null
		const annotations = opened.store.companion.annotations.filter((a) => !this.host.hides(a))
		const highlight = highlightAt(annotations, at.page, at.point)
		if (highlight) return { mark: highlight, onPart: null }
		const seen = over ? null : areaSeenAt(annotations, at.page, at.point)
		return seen && { mark: seen.area, onPart: seen.onPart }
	}

	/**
	 * A click on a highlight, cleared area or redaction mark selects it (outlined, with its pop-up); a click
	 * elsewhere lets a selected one go.
	 */
	clicked(e: Pick<MouseEvent, 'shiftKey'>, world: DisplayPoint): boolean {
		const seen = this.#seenUnder(world)
		const mark = seen?.mark
		const adding = e.shiftKey && this.host.session.activeTool === 'select'
		if (!mark) {
			// (Shift and a click with Select keeps the selection, as the editor keeps its own.)
			if (adding && !this.popup.area && !this.popup.selection) return false
			if (this.popup.selection?.highlight || this.popup.area || this.areas.ids.length || this.#onBareWords) this.close()
			return false
		}
		this.#letGoOfPageText()
		// Shift and a click with Select: a cleared area joins the areas selected beside the elements, or leaves them.
		if (adding && mark.type === 'cover') {
			this.#closePopup()
			this.areas.toggle(mark.id)
			return true
		}
		if (mark.type === 'highlight') {
			this.#open(highlightSelection(mark), () => this.#clientBox([mark.id]))
			return true
		}
		this.areas.set([mark.id])
		this.#openArea(mark, seen.onPart)
		return true
	}

	/**
	 * A press on the element around the editor (heard first, in the capture phase: `listen`). Away from what's
	 * selected (a marquee, a stroke, another tool's press) it lets go of it. With Select and Shift, the areas
	 * selected stay: the press adds to the selection. A finger's with Select or the hand doesn't (see inside).
	 */
	pressed(e: PointerEvent): void {
		// (A finger with the pointer or hand tool pans: the pages move under what's selected, which stays, as on a
		// phone's pages. Its tap elsewhere lets go, as a click does: `clicked`.)
		const tool = this.host.session.activeTool
		if (e.pointerType === 'touch' && (tool === 'select' || tool === 'hand')) return
		const clicked = this.popup.area ? [this.popup.area.id] : this.popup.focus.map((mark) => mark.id)
		if ((!clicked.length && !this.areas.ids.length && !this.#onBareWords) || !pressEndsSelection(e.target)) return
		if (e.shiftKey && !clicked.length && this.host.session.activeTool === 'select') return
		const world = this.host.context.worldAt(e.clientX, e.clientY)
		const under = world && this.#markUnder(world)?.id
		if (under && (clicked.includes(under) || (!clicked.length && this.areas.has(under)))) return
		this.close()
	}

	/** Text marks' lines (or an area's rectangles), together, in client pixels; null when none is placed. */
	#clientBox(ids: readonly string[]): { left: number; top: number; right: number; bottom: number } | null {
		return this.#boxOf((this.host.opened()?.store.companion.annotations ?? []).filter((a) => ids.includes(a.id)))
	}

	/** Annotations' lines (or rectangles), together, in client pixels; null when none is placed. */
	#boxOf(marked: readonly Annotation[]): { left: number; top: number; right: number; bottom: number } | null {
		return this.#clientBoxOf(marked.flatMap((mark) => rectsOf(mark).flatMap((rect) => this.host.context.worldBox(mark.page, rect) ?? [])))
	}

	/** Rectangles on a page (user space), together, in client pixels; null when the page isn't placed. */
	#boxAround(page: number, rects: readonly UserRect[]): { left: number; top: number; right: number; bottom: number } | null {
		return this.#clientBoxOf(rects.flatMap((rect) => this.host.context.worldBox(page, rect) ?? []))
	}

	/** Boxes in the world, together, in client pixels; null for none. */
	#clientBoxOf(boxes: readonly DisplayBox[]): { left: number; top: number; right: number; bottom: number } | null {
		const background = this.host.el.querySelector('.oxidian-drawing-background')?.getBoundingClientRect()
		if (!boxes.length || !background) return null
		const { x, y, zoom } = this.host.session.camera
		const left = Math.min(...boxes.map((b) => b.x))
		const top = Math.min(...boxes.map((b) => b.y))
		const right = Math.max(...boxes.map((b) => b.x + b.w))
		const bottom = Math.max(...boxes.map((b) => b.y + b.h))
		return { left: background.left + x + left * zoom, top: background.top + y + top * zoom, right: background.left + x + right * zoom, bottom: background.top + y + bottom * zoom }
	}

	/* ── Keys ────────────────────────────────────────────────────────────── */

	/**
	 * The pop-up's keys (`popup-input.ts`): 1–6 pick a colour, Delete removes a selected highlight, Escape closes,
	 * Ctrl/Cmd+Shift+C copies an embed of the selection's region. Areas selected without the pop-up (a marquee's)
	 * are deleted by the editor's Delete, with its own selection (`DrawingHost.marks`); Escape lets them go,
	 * and the editor's own selection with them, and stops there.
	 * @returns whether the key was taken (it goes no further, to the editor)
	 */
	key(e: KeyboardEvent, down: boolean): boolean {
		// (Escape while a handle is held puts the mark back as it was, and goes no further.)
		if (down && e.key === 'Escape' && (this.#handles?.cancel() || this.#areaHandles?.cancel())) return true
		if (down && e.key === 'Escape' && !this.popup.selection && !this.popup.area && this.areas.ids.length) {
			this.close()
			// (Taken, so the editor's own selection is let go here. Passed on, an editor with nothing of its own
			// selected takes the same Escape as *Done*, and an embed edited in place would close with the areas.)
			this.host.session.select?.([])
			return true
		}
		if (!down || (!this.popup.selection && !this.popup.area)) return false
		const action = popupKey(e, { colours: !!this.popup.selection, deletes: this.popup.focus.length > 0 || !!this.popup.area })
		if (!action) return false
		if (action.kind === 'copy-embed') {
			const copy = this.popup.items.find((item) => item.id === copyRegionItemId)
			if (!copy) return false
			if (!e.repeat) this.#run(copy)
		} else if (action.kind === 'colour') {
			if (!e.repeat) this.#pickColour(action.colour)
		} else if (action.kind === 'delete') this.#remove()
		else this.close(true)
		return true
	}
}
