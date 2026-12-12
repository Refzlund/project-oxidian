import type { PdfLayout } from '../../../settings/settings'
import type { ParsedDrawing } from '../../drawings/format'
import type { DrawingElement } from '../../drawings/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import { rectToDisplay } from '../core/coords'
import type { Annotation, Companion, HighlightAnnotation } from '../core/types'
import { hasCovers } from '../render/page-marks'
import { arrange, inkOnCanvas, isInk, pageOfNew, samePages, storedFrom, type Shown } from './canvas-elements'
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

	→ KEY: the editor is given the drawing again (which clears its undo history) only when the ink itself
	  changed elsewhere. When only the pages moved (writing beside a page grew its slot), the editor's elements
	  are moved with them and its history kept (`relocate`).
*/

/** A highlight's box in world units, for arrows to attach to. */
export interface WorldTarget {
	id: string
	x: number
	y: number
	w: number
	h: number
}

/** What the bridge needs from the view. */
export interface EditorBridgeHost {
	session: DrawingSession
	/** The pages' places or paper changed: elements read `paperAt` again, arrows their targets. */
	pagesChanged(): void
	/** Whether some page has cleared areas now (the *Show originals* button). */
	coversChanged(has: boolean): void
	/** How the pages are laid out: the view's turn, the layout and *Room to write*. */
	layoutOptions(): { rotation: number; mode: PdfLayout; roomToWrite: number }
	/** *Room to write* this device keeps while the PDF has no note (moved into the note on its first save). */
	deviceRoom(): number | undefined
	/** A change was taken back: the note can't be changed now (`why`: it waits for its PDF, or pages are being read). */
	refused(why: 'waiting' | 'measuring'): void
}

export class EditorBridge {
	/** What the editor was given for each ink annotation (`canvas-elements.ts`). */
	#shown = new Map<string, Shown>()

	constructor(private host: EditorBridgeHost) {}

	/** Gives the editor the companion's ink (its undo history starts afresh), and the page layer its own kinds. */
	show(opened: OpenedPdf): void {
		const { companion } = opened.store
		const { elements, shown } = inkOnCanvas(companion.annotations, opened.arrangement)
		this.#shown = shown
		this.host.session.drawing = { version: 1, elements }
		this.#showPageMarks(opened, companion)
	}

	/** The PDF closed: what the editor was given is forgotten. */
	forget(): void {
		this.#shown = new Map()
	}

	/** The companion changed elsewhere (on disk, another pane, a tool): the pages and the editor follow. */
	storeChanged(opened: OpenedPdf): void {
		const { companion } = opened.store
		const moved = this.arrange(opened)
		// Only when the ink itself changed is the editor given the drawing again, which clears its undo
		// history: a highlight added by a tool leaves the editor as it is.
		const ink = companion.annotations.filter((a) => isInk(a) && !a.unplaced && a.page <= opened.geometries.length)
		const sameInk = ink.length === this.#shown.size && ink.every((a) => sameStored(this.#shown.get(a.id)?.stored, a))
		if (!sameInk) {
			this.show(opened)
			return
		}
		// (The note read again from disk has new objects for the same ink: they stand for it from now on.)
		for (const a of ink) this.#shown.get(a.id)!.stored = a as Shown['stored']
		if (moved) this.#relocate(opened)
		this.#showPageMarks(opened, companion)
	}

	/** The editor changed its elements: back into the companion, in each page's user space. */
	changed(opened: OpenedPdf, drawing: ParsedDrawing): void {
		const { store } = opened
		const room = this.host.deviceRoom()
		const accepted = store.change((companion) => {
			const annotations = storedFrom(drawing.elements, companion.annotations, this.#shown, opened.arrangement, companion.header.pageMap)
			// *Room to write* moves from this device's memory into the note it now has (design → A PDF without a companion note).
			const header = !store.exists && room && companion.header.roomToWrite === undefined ? { ...companion.header, roomToWrite: room } : companion.header
			return { ...companion, header, annotations }
		}, opened)
		if (!accepted) {
			// Read-only (waiting for the PDF the note belongs to): the change is taken back.
			this.show(opened)
			this.host.refused('waiting')
			return
		}
		// Writing beside a page may have grown its slot: neighbours make room.
		if (this.arrange(opened)) this.#relocate(opened)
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
			if (annotation.type !== 'highlight' || annotation.unplaced) continue
			const slot = slots[annotation.page - 1]
			const matrix = matrices[annotation.page - 1]
			const box = slot && matrix ? boxAround((annotation as HighlightAnnotation).quads.map((quad) => rectToDisplay(matrix, quad))) : null
			if (box) targets.push({ id: annotation.id, x: slot.page.x + box.x, y: slot.page.y + box.y, w: box.w, h: box.h })
		}
		return targets
	}

	/**
	 * Places the pages for the layout, the view's turn, *Room to write* and the writing beside them.
	 * @returns whether any page moved (the editor's elements must move with them)
	 */
	arrange(opened: OpenedPdf): boolean {
		if (!opened.geometries.length) return false
		const before = opened.arrangement
		const { rotation, mode, roomToWrite } = this.host.layoutOptions()
		// (The same geometries and turn keep their matrices, so the outside boxes measured with them are reused.)
		const reuse = before.matrices.length === opened.geometries.length && opened.rotation === rotation ? before.matrices : undefined
		opened.arrangement = arrange(opened.geometries, rotation, { mode, roomToWrite }, opened.store.companion.annotations, reuse)
		opened.rotation = rotation
		const moved = !samePages(before.slots, opened.arrangement.slots)
		if (moved) {
			opened.layer.setLayout(
				opened.arrangement.slots.map((s) => s.page),
				opened.geometries.map(() => rotation),
				opened.geometries
			)
			this.host.pagesChanged()
		}
		return moved
	}

	/** Places the pages afresh (the PDF's pages read, the layout or the turn changed); the editor's elements follow. */
	layout(opened: OpenedPdf): void {
		// New page sizes may leave every page where it was but change a page's matrix: always set again.
		opened.arrangement = { slots: [], matrices: [] }
		if (this.arrange(opened) && this.host.session.file === opened.file.path) this.show(opened)
	}

	#showPageMarks(opened: OpenedPdf, companion: Companion): void {
		opened.layer.setAnnotations(companion.annotations)
		this.host.coversChanged(hasCovers(companion.annotations))
		// (Highlights are arrows' targets: they're asked for again.)
		this.host.pagesChanged()
	}

	/** The pages moved and the ink didn't: the editor is shown it afresh. */
	#relocate(opened: OpenedPdf): void {
		this.show(opened)
	}
}

/** Whether two stored annotations are the same: the same object, or the same JSON (the note read again). */
function sameStored(a: unknown, b: Annotation): boolean {
	return a === b || (a !== undefined && JSON.stringify(a) === JSON.stringify(b))
}
