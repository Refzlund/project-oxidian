import type { PdfLayout } from '../../../settings/settings'
import type { ParsedDrawing } from '../../drawings/format'
import { isPiece, type DrawingElement } from '../../drawings/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import { annotationLine } from '../core/companion'
import { rectToDisplay } from '../core/coords'
import { placedPieces } from '../core/pieces'
import { withCurrentSource } from '../core/remap'
import { isShownHighlight, type Annotation, type Companion, type HighlightAnnotation } from '../core/types'
import { hasCovers } from '../render/page-marks'
import type { PageSlot } from '../core/layout'
import { arrange, inkOnCanvas, isInk, movedWith, pageMoves, pageOfNew, samePages, storedFrom, type Shown } from './canvas-elements'
import type { OpenedPdf } from './opened-pdf.svelte'
import { boxAround } from './targets'

/*
	──────────────────────────────
	   The companion note ↔ the editor
	──────────────────────────────
	Keeps the drawing editor and the PDF's companion note in step: the note's ink goes to the editor in world
	coordinates (`canvas-elements.ts`), the editor's changes come back in each page's user space, the page
	layer draws the PDF's own kinds (highlights, cleared areas), and the pages make room for the writing beside
	them.

	→ KEY: the editor is given the drawing again only when the ink itself changed elsewhere (it rebases its
	  undo history onto it, and keeps it across a reload of the same PDF). When only the pages moved (writing
	  beside a page grew its slot), the editor's elements are moved with them (`relocate`).
	→ KEY: while this person has elements in hand (a drag, the eraser), what others write moves no page: the
	  gesture is worked out from where things were as it began. The pages move once it has ended (`afterHold`).
*/

/** A highlight's box in world units, for arrows to attach to. */
export interface WorldTarget {
	id: string
	x: number
	y: number
	w: number
	h: number
}

/** Pages placed again: where they were, and whether their matrices stayed (only their places changed). */
interface Placed {
	before: PageSlot[]
	kept: boolean
}

/** What the bridge needs from the view. */
export interface EditorBridgeHost {
	session: DrawingSession
	/** The pages' places or paper changed: elements read `paperAt` again, arrows their targets. */
	pagesChanged(): void
	/** Whether some page has cleared areas now (the *Show originals* button). */
	coversChanged(has: boolean): void
	/**
	 * How the pages are laid out: the view's turn (of every page, or of each: index 0 = page 1), the layout,
	 * *Room to write*, and the pages shown (an embed's).
	 */
	layoutOptions(): { rotation: number | readonly number[]; mode: PdfLayout; roomToWrite: number; only?: readonly number[] }
	/** A change was taken back: the note can't be changed now (`why`: it waits for its PDF, or pages are being read). */
	refused(why: 'waiting' | 'measuring'): void
}

export class EditorBridge {
	/** What the editor was given for each ink annotation (`canvas-elements.ts`). */
	#shown = new Map<string, Shown>()
	/** The ink deleted in the editor since the PDF was opened, as it was last: undo brings it back on the page it had. */
	#gone = new Map<string, Shown>()
	/** The PDF whose pages wait for the gesture in this person's hand to end; null: none. */
	#waiting: OpenedPdf | null = null

	constructor(private host: EditorBridgeHost) {}

	/**
	 * Gives the editor the companion's ink, and the page layer its own kinds. The editor takes it as a change made
	 * elsewhere: for the same PDF (a reload in this pane included) its undo history is KEPT, its steps rebased onto
	 * it; only another PDF's starts it afresh (`Drawing.svelte` `takeElsewhere` / `showOtherNote`).
	 * @param inPlace - the editor's elements are where their pages are: it keeps those of unchanged ink. (Worked out again from
	 *   the rounded note, a stroke of this person's would be a hair off, so changed elsewhere: undo no longer took it back.)
	 */
	show(opened: OpenedPdf, inPlace = false): void {
		const { companion } = opened.store
		const held = this.#shown
		const { elements, shown } = inkOnCanvas(companion.annotations, opened.arrangement, (stored) => {
			const entry = inPlace ? held.get(stored.id) : undefined
			return entry && sameStored(entry.stored, stored) ? entry.canvas : undefined
		})
		this.#shown = shown
		this.host.session.drawing = { version: 1, elements }
		this.#showPageMarks(opened, companion)
	}

	/** The editor's elements as it last handed them over (world units). */
	canvasElements(): DrawingElement[] {
		return [...this.#shown.values()].map((entry) => entry.canvas)
	}

	/** The PDF closed: what the editor was given is forgotten. */
	forget(): void {
		this.#shown = new Map()
		this.#gone.clear()
		this.#waiting = null
	}

	/** The companion changed elsewhere (on disk, another pane, a tool): the pages and the editor follow. */
	storeChanged(opened: OpenedPdf): void {
		const { companion } = opened.store
		const placed = this.#waitsForHold(opened) ? null : this.arrange(opened)
		// Only when the ink itself changed is the editor given the drawing again (its undo history kept and
		// rebased, as `show` says): a highlight added by a tool leaves the editor as it is.
		const ink = companion.annotations.filter((a) => isInk(a) && !a.unplaced && a.page <= opened.geometries.length && !opened.arrangement.slots[a.page - 1]?.hidden)
		// (Its order too: the editor's order is what its next change writes, so an old one moved every line back.)
		const order = [...this.#shown.keys()]
		const sameInk = ink.length === order.length && ink.every((a, i) => a.id === order[i] && sameStored(this.#shown.get(a.id)?.stored, a))
		if (!sameInk) {
			// (Pages moved by what arrived: what the editor holds goes with them first.)
			this.show(opened, !placed || this.#relocate(opened, placed, true))
			return
		}
		// (The note read again from disk has new objects for the same ink: they stand for it from now on.)
		for (const a of ink) this.#shown.get(a.id)!.stored = a as Shown['stored']
		if (placed && !this.#relocate(opened, placed)) this.show(opened)
		this.#showPageMarks(opened, companion)
	}

	/** Whether this person is changing elements now: the pages are then placed again once they let go. */
	#waitsForHold(opened: OpenedPdf): boolean {
		const waits = !!this.host.session.afterHold?.(() => {
			if (this.#waiting === opened) this.layout(opened, false)
			this.#waiting = null
		})
		this.#waiting = waits ? opened : null
		return waits
	}

	/** The editor changed its elements: back into the companion, in each page's user space. */
	changed(opened: OpenedPdf, drawing: ParsedDrawing): void {
		if (opened.measuring) {
			// The pages' sizes are still being read: the change can't be placed on its page yet.
			this.show(opened)
			this.host.refused('measuring')
			return
		}
		const { store } = opened
		const pieces = placedPieces(store.companion.annotations)
		// (What this device kept while the PDF had no note goes into the first one the store makes: `deviceChoices`.)
		const accepted = store.change((companion) => {
			const { pageMap, remaps } = companion.header
			const annotations = storedFrom(drawing.elements, companion.annotations, this.#shown, opened.arrangement, pageMap, this.#gone, (made) => withCurrentSource(made, remaps, pageMap))
			return { ...companion, annotations }
		}, opened)
		if (!accepted) {
			// Read-only (waiting for the PDF the note belongs to): the change is taken back.
			this.show(opened)
			this.host.refused('waiting')
			return
		}
		// A part of a page that is gone (pasted, or undone, after the pages were organised) has nothing to show.
		if (drawing.elements.some((el) => isPiece(el) && !this.#shown.has(el.id))) return this.show(opened)
		// A part of a page moved, or put back: the pages cover its original, or show it again.
		const now = placedPieces(store.companion.annotations)
		if (now.length !== pieces.length || now.some((piece, i) => piece !== pieces[i])) this.#showPageMarks(opened, store.companion)
		// Writing beside a page may have grown its slot: neighbours make room, and the editor's elements move with them.
		const placed = this.arrange(opened)
		if (placed && !this.#relocate(opened, placed)) this.show(opened)
	}

	/** A new element belongs to the page nearest where it started, in the note's current numbering. */
	created(opened: OpenedPdf | null, el: DrawingElement): DrawingElement {
		const page = opened ? pageOfNew(el, opened.arrangement.slots) : null
		if (!opened || page === null) return el
		return { ...el, page, map: opened.store.companion.header.pageMap } as DrawingElement
	}

	/** Highlights, as world boxes, for arrows to attach to. */
	attachTargets(opened: OpenedPdf | null): WorldTarget[] {
		if (!opened) return []
		const { slots, matrices } = opened.arrangement
		const targets: WorldTarget[] = []
		for (const annotation of opened.store.companion.annotations) {
			if (!isShownHighlight(annotation) || annotation.unplaced) continue
			const slot = slots[annotation.page - 1]
			const matrix = matrices[annotation.page - 1]
			const box = slot && matrix ? boxAround((annotation as HighlightAnnotation).quads.map((quad) => rectToDisplay(matrix, quad))) : null
			if (box) targets.push({ id: annotation.id, x: slot.page.x + box.x, y: slot.page.y + box.y, w: box.w, h: box.h })
		}
		return targets
	}

	/**
	 * Places the pages for the layout, the view's turn, *Room to write* and the writing beside them.
	 * @returns null when no page moved; else the slots before, and whether every page kept its matrix (the
	 *   same geometries and turn: the elements then only need moving, `#relocate`)
	 */
	arrange(opened: OpenedPdf): Placed | null {
		if (!opened.geometries.length) return null
		const before = opened.arrangement
		const { rotation, mode, roomToWrite, only } = this.host.layoutOptions()
		const turns = opened.geometries.map((_, i) => (typeof rotation === 'number' ? rotation : (rotation[i] ?? 0)))
		// (The same geometries and turns keep their matrices, so the outside boxes measured with them are reused.)
		const sameTurns = opened.turns?.length === turns.length && turns.every((turn, i) => opened.turns![i] === turn)
		const reuse = before.matrices.length === opened.geometries.length && sameTurns ? before.matrices : undefined
		opened.arrangement = arrange(opened.geometries, turns, { mode, roomToWrite, only }, opened.store.companion.annotations, reuse)
		opened.turns = turns
		opened.rotation = turns.every((turn) => turn === turns[0]) ? turns[0] : undefined
		// (A page turned upside down, or a square one turned, keeps its slot: its matrix still changed.)
		if (sameTurns && samePages(before.slots, opened.arrangement.slots)) return null
		opened.layer.setLayout(
			opened.arrangement.slots.map((s) => s.page),
			turns,
			opened.geometries
		)
		this.host.pagesChanged()
		return { before: before.slots, kept: !!reuse }
	}

	/**
	 * Places the pages again, the editor's elements with them.
	 * @param measured - the pages' sizes were (re)read: every matrix is made afresh and the editor is given the
	 *   drawing again; otherwise (the layout, *Room to write*, the turn) the elements are moved where they can be
	 */
	layout(opened: OpenedPdf, measured = true): void {
		// New page sizes may leave every page where it was but change a page's matrix: always set again.
		if (measured) opened.arrangement = { slots: [], matrices: [] }
		const placed = this.arrange(opened)
		if (!placed || this.host.session.file !== opened.file.path) return
		if (measured || !this.#relocate(opened, placed)) this.show(opened)
	}

	#showPageMarks(opened: OpenedPdf, companion: Companion): void {
		opened.layer.setAnnotations(companion.annotations)
		this.host.coversChanged(hasCovers(companion.annotations))
		// (Highlights are arrows' targets: they're asked for again.)
		this.host.pagesChanged()
	}

	/**
	 * The pages moved: the editor's elements move with their pages, and its undo history is kept
	 * (`DrawingSession.relocate`, whose `carryOn` this is too).
	 * @returns false where the pages also turned, or there is no editor to move them: it's to be given the drawing again
	 */
	#relocate(opened: OpenedPdf, placed: Placed, carryOn = false): boolean {
		const relocate = this.host.session.relocate
		if (!relocate || !placed.kept) return false
		const moves = pageMoves(placed.before, opened.arrangement.slots)
		if (!moves.size) return true
		const byCanvas = new Map<DrawingElement, Shown>()
		for (const entry of this.#shown.values()) byCanvas.set(entry.canvas, entry)
		// (One element is often held by several of the history's states: it's moved once, and stays one object.)
		const done = new Map<DrawingElement, DrawingElement>()
		relocate((el) => {
			const known = done.get(el)
			if (known) return known
			const entry = byCanvas.get(el)
			// A copy held for undo is on the page it was where the pages were: its own \`page\` is the one it was
			// read or made with, and an element moved to another page since keeps that stale one.
			const page = entry?.stored.page ?? pageOfNew(el, placed.before) ?? undefined
			const moved = movedWith(el, page, moves)
			done.set(el, moved)
			// The moved element stands for the same stored form (it didn't move in its page's user space), so an
			// unchanged element is still saved exactly as it was read.
			if (entry && moved !== el) entry.canvas = moved
			return moved
		}, carryOn)
		return true
	}
}

/** Whether two stored annotations are the same: the same object, or the same line in the note (read again, its fields come in another order). */
function sameStored(a: Annotation | undefined, b: Annotation): boolean {
	return a === b || (a !== undefined && annotationLine(a) === annotationLine(b))
}
