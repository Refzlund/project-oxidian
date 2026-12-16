import type { PdfLayout, PdfThemeMode } from '../../../settings/settings'
import type { ParsedDrawing } from '../../drawings/format'
import type { DrawingElement } from '../../drawings/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import { rectToDisplay } from '../core/coords'
import { isShownHighlight, type Annotation, type Companion, type CompanionHeader, type HighlightAnnotation } from '../core/types'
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
	/** *Room to write* this device keeps while the PDF has no note (moved into the note on its first save). */
	deviceRoom(): number | undefined
	/** The page look this device keeps while the PDF has no note (moved into the note on its first save, as the room is). */
	deviceLook(): PdfThemeMode | undefined
	/** A change was taken back: the note can't be changed now (`why`: it waits for its PDF, or pages are being read). */
	refused(why: 'waiting' | 'measuring'): void
}

/**
 * A new companion note's header with what this device kept for the PDF while it had no note (design → A PDF
 * without a companion note): *Room to write* and the page look move into the note, for every device. Anything
 * the header already holds stays.
 * @param device - this device's room (0 or missing for none) and look (missing for none)
 */
export function withDeviceChoices(header: CompanionHeader, device: { room?: number; look?: PdfThemeMode }): CompanionHeader {
	const moved = { ...header }
	if (device.room && header.roomToWrite === undefined) moved.roomToWrite = device.room
	if (device.look && header.look === undefined) moved.look = device.look
	return moved
}

export class EditorBridge {
	/** What the editor was given for each ink annotation (`canvas-elements.ts`). */
	#shown = new Map<string, Shown>()

	constructor(private host: EditorBridgeHost) {}

	/**
	 * Gives the editor the companion's ink, and the page layer its own kinds. The editor takes it as a change made
	 * elsewhere: for the same PDF (a reload in this pane included) its undo history is KEPT, its steps rebased onto
	 * it; only another PDF's starts it afresh (`Drawing.svelte` `takeElsewhere` / `showOtherNote`).
	 */
	show(opened: OpenedPdf): void {
		const { companion } = opened.store
		const { elements, shown } = inkOnCanvas(companion.annotations, opened.arrangement)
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
	}

	/** The companion changed elsewhere (on disk, another pane, a tool): the pages and the editor follow. */
	storeChanged(opened: OpenedPdf): void {
		const { companion } = opened.store
		const placed = this.arrange(opened)
		// Only when the ink itself changed is the editor given the drawing again (its undo history kept and
		// rebased, as `show` says): a highlight added by a tool leaves the editor as it is.
		const ink = companion.annotations.filter((a) => isInk(a) && !a.unplaced && a.page <= opened.geometries.length && !opened.arrangement.slots[a.page - 1]?.hidden)
		const sameInk = ink.length === this.#shown.size && ink.every((a) => sameStored(this.#shown.get(a.id)?.stored, a))
		if (!sameInk) {
			this.show(opened)
			return
		}
		// (The note read again from disk has new objects for the same ink: they stand for it from now on.)
		for (const a of ink) this.#shown.get(a.id)!.stored = a as Shown['stored']
		if (placed) this.#relocate(opened, placed)
		this.#showPageMarks(opened, companion)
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
		const device = { room: this.host.deviceRoom(), look: this.host.deviceLook() }
		const accepted = store.change((companion) => {
			const annotations = storedFrom(drawing.elements, companion.annotations, this.#shown, opened.arrangement, companion.header.pageMap)
			const header = store.exists ? companion.header : withDeviceChoices(companion.header, device)
			return { ...companion, header, annotations }
		}, opened)
		if (!accepted) {
			// Read-only (waiting for the PDF the note belongs to): the change is taken back.
			this.show(opened)
			this.host.refused('waiting')
			return
		}
		// Writing beside a page may have grown its slot: neighbours make room, and the editor's elements move with them.
		const placed = this.arrange(opened)
		if (placed) this.#relocate(opened, placed)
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
		if (measured) this.show(opened)
		else this.#relocate(opened, placed)
	}

	#showPageMarks(opened: OpenedPdf, companion: Companion): void {
		opened.layer.setAnnotations(companion.annotations)
		this.host.coversChanged(hasCovers(companion.annotations))
		// (Highlights are arrows' targets: they're asked for again.)
		this.host.pagesChanged()
	}

	/**
	 * The pages moved: the editor's elements move with their pages, and its undo history is kept
	 * (`DrawingSession.relocate`). Where the pages also turned, or the editor can't move them, it's given the
	 * drawing again.
	 */
	#relocate(opened: OpenedPdf, placed: Placed): void {
		const relocate = this.host.session.relocate
		if (!relocate || !placed.kept) {
			this.show(opened)
			return
		}
		const moves = pageMoves(placed.before, opened.arrangement.slots)
		if (!moves.size) return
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
		})
	}
}

/** Whether two stored annotations are the same: the same object, or the same JSON (the note read again). */
function sameStored(a: unknown, b: Annotation): boolean {
	return a === b || (a !== undefined && JSON.stringify(a) === JSON.stringify(b))
}
