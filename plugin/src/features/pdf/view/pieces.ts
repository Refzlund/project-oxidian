import type { Menu } from 'obsidian'
import { mount, unmount } from 'svelte'
import { boundsOf, unionOf } from '../../drawings/geometry'
import { isPiece, type DrawingElement, type PieceElement } from '../../drawings/model'
import type { HostPieces } from '../../drawings/piece-element'
import type { HostTool } from '../../drawings/session.svelte'
import { themeOf } from '../../drawings/paper-split'
import { elementToCanvas, type DisplayPoint } from '../core/coords'
import { parseLinkText } from '../core/link'
import { gapsIn, liesOn, originalAt, pieceAt, placedPieces, sameSource, type PieceAnnotation } from '../core/pieces'
import type { Annotation } from '../core/types'
import { pieceBlend } from '../render/piece-picture'
import { coverAt, movePartToolId } from './area-marks'
import { areaTool } from './area-tool'
import { holdsToReveal } from './clear-area'
import type { PdfViewContext, PdfViewExtension } from './extensions'
import { pdfLink } from './link-format'
import type { OpenedPdf } from './opened-pdf.svelte'
import { PiecePopupState } from './piece-popup.svelte'
import PiecePopup from './PiecePopup.svelte'
import { PieceView } from './piece-view'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Moving a part of the page
	──────────────────────────────
	Design → Moving a part of a page: drag a rectangle with *Move part of the page* and what's in it becomes a thing of
	its own, selected and ready to be dragged, its original covered in the paper's colour as *Clear area* covers one. It
	is ONE drawing element (`core/pieces.ts`): moving, resizing, copying, deleting and undoing are the editor's. This
	adds the tool, how a part is drawn (`piece-view.ts`), the pop-up by one selected (*Show the original too*, delete),
	and what the pages answer where one is or was. The PDF is untouched.

	→ KEY: a part's words can be selected, found and marked where they are now (`render/piece-text.ts`). So a press on
	  the letters of a part that isn't selected selects text, as on the page; a click selects the part, and once it's
	  selected a press anywhere on it moves it (`withoutOpenPieces`). One without text (letters drawn as shapes) is moved at once.
	→ KEY: whether the original shows is one choice for all the parts made from the same place (a part and its copies):
	  with two answers the note's order would decide.
	→ NOTE: a press held on the empty place a part left shows the original there, as holding a cleared area does.
*/

/** How far over a page's edge a part may reach and still lie on it (points): rounding, and a drag snapped to the edge. */
const edgeSlack = 1

/** How long a click on a part's letters waits for a second one, which selects a word instead (ms). */
const doubleClickWait = 280

/** Room for the handle that turns a selected element, above its box: the pop-up goes over it (screen pixels). */
const turnHandle = 30

/** The moved parts in a PDF's note, placed. */
const piecesOf = (pdf: OpenedPdf) => placedPieces(pdf.store.companion.annotations)

/** *Move part of the page*: what's in the dragged rectangle becomes a part of its own, its original covered. */
function movePartTool(ctx: PdfViewContext): HostTool {
	return areaTool(ctx, { id: movePartToolId, icon: 'lucide-square-dashed-mouse-pointer', label: 'Move part of the page: drag over it', key: '7', cursor: 'crosshair' }, 'cover', async (area, pdf, id) => {
		if (!area.page) return
		const { page, rect } = area.page
		// (On a part moved already, the page under it isn't what's seen: that part is taken hold of.)
		const on = area.parts.filter(({ piece }) => piece.page === page && liesOn(piece, rect)).at(-1)
		if (on) {
			ctx.session.select?.([on.piece.id])
			ctx.session.setTool?.('select')
			return
		}
		const [w, h] = [rect[2] - rect[0], rect[3] - rect[1]]
		// (Thinner than a point there's nothing to show, or to take hold of.)
		if (w < 1 || h < 1) return
		const paper = await pdf.layer.paperAround(page, rect).catch((error: unknown) => {
			// (Recovered: a page that can't be drawn now has its part moved all the same, on white.)
			console.error('[Oxidian] PDFs: couldn’t sample the paper’s colour for a part being moved; it’s white', error)
			return '#ffffff'
		})
		const slot = pdf.arrangement.slots[page - 1]?.page
		const matrix = pdf.arrangement.matrices[page - 1]
		if (ctx.pdf !== pdf || !slot || !matrix) return
		const map = pdf.store.companion.header.pageMap
		const gaps = gapsIn(rect, page, piecesOf(pdf))
		const stored: PieceAnnotation = { id, type: 'piece', page, map, x: rect[0], y: rect[1], w, h, from: { page, map, rect }, paper, ...(gaps.length ? { gaps } : {}) }
		ctx.session.insert?.([elementToCanvas(stored, slot, matrix)], { select: true })
		// (Ready to be dragged: the next press on it is a move, not another area.)
		ctx.session.setTool?.('select')
	})
}

/** The paper a part lies on wholly: null beside the pages, or across a page's edge. */
function paperUnder(el: PieceElement, pdf: OpenedPdf): 'light' | 'dark' | null {
	const { x, y, w, h } = boundsOf(el)
	const area = pdf.layer.paperAreas().find((page) => x >= page.x - edgeSlack && y >= page.y - edgeSlack && x + w <= page.x + page.w + edgeSlack && y + h <= page.y + page.h + edgeSlack)
	return area ? themeOf(area.paper) : null
}

/** What the editor asks of a PDF for its moved parts (`DrawingHost.pieces`). */
export function pdfPieces(ctx: PdfViewContext): HostPieces {
	const blend = (el: PieceElement) => {
		// (Read so it's asked again when the pages move or their paper changes.)
		void ctx.pagesPlaced
		return pieceBlend(el, ctx.pdf && paperUnder(el, ctx.pdf))
	}
	return {
		blend,
		draw: (holders, el) => new PieceView(ctx, holders, el, blend),
		menu: (menu, selected) => addMenuItem(ctx, menu, selected),
		link: (el) => (ctx.file ? pdfLink(ctx.app, ctx.file, { page: el.from.page, rect: el.from.rect, annotations: [] }) : ''),
		isOwn: (link) => {
			const parsed = parseLinkText(link)
			return !!parsed && !!ctx.file && ctx.app.metadataCache.getFirstLinkpathDest(parsed.linkpath, ctx.file.path) === ctx.file
		}
	}
}

/** The parts selected in the editor, as the note has them; none when anything else is selected with them. */
function selectedPieces(ctx: PdfViewContext): PieceAnnotation[] {
	const { selectedIds } = ctx.session
	if (!ctx.pdf || !selectedIds.size) return []
	const pieces = piecesOf(ctx.pdf).filter((piece) => selectedIds.has(piece.id))
	return pieces.length === selectedIds.size ? pieces : []
}

/** Shows the originals of some parts too, or covers them, with those of every part made from the same places. */
function showOriginals(ctx: PdfViewContext, pieces: readonly PieceAnnotation[], on: boolean): void {
	const { pdf } = ctx
	if (!pdf) return
	const all = piecesOf(pdf)
	const ids = new Set(pieces.flatMap((piece) => sameSource(piece, all)).map((piece) => piece.id))
	const changed = all.filter((piece) => ids.has(piece.id) && !!piece.original !== on).map((piece) => piece.id)
	ctx.session.edit?.(changed, (el) => {
		const { original: _was, ...rest } = el
		return (on ? { ...rest, original: true } : rest) as DrawingElement
	})
}

/** The right-click menu's *Show the original too*, for the parts among what's selected. */
function addMenuItem(ctx: PdfViewContext, menu: Menu, selected: readonly DrawingElement[]): void {
	const ids = new Set(selected.filter(isPiece).map((el) => el.id))
	const pieces = ctx.pdf ? piecesOf(ctx.pdf).filter((piece) => ids.has(piece.id)) : []
	if (!pieces.length) return
	const on = pieces.every((piece) => piece.original)
	menu.addItem((item) =>
		item
			.setTitle(pieces.length > 1 ? 'Show the originals too' : 'Show the original too')
			.setIcon('lucide-eye')
			.setChecked(on)
			.onClick(() => showOriginals(ctx, pieces, !on))
	)
}

/** The pop-up by the parts selected with *Select*, away while a press moves or resizes them. */
function mountPopup(ctx: PdfViewContext): () => void {
	const { el, session } = ctx
	const popup = new PiecePopupState({
		showOriginal: (on) => showOriginals(ctx, selectedPieces(ctx), on),
		remove: () => session.edit?.(selectedPieces(ctx).map((piece) => piece.id), () => null)
	})
	const shown = mount(PiecePopup, { target: el, props: { popup } })
	let pressed = false

	const place = () => {
		const pieces = pressed || session.activeTool !== 'select' || ctx.pdf?.store.readOnly ? [] : selectedPieces(ctx)
		const canvas = pieces.length ? el.querySelector('.oxidian-drawing-background')?.getBoundingClientRect() : null
		const world = unionOf(pieces.flatMap((piece) => boundsOnCanvas(ctx, piece) ?? []))
		if (!canvas || !world) {
			popup.anchor = null
			return
		}
		const around = el.getBoundingClientRect()
		const { x, y, zoom } = session.camera
		const [left, top] = [world.x * zoom + x + canvas.left - around.left, world.y * zoom + y + canvas.top - around.top]
		popup.count = pieces.length
		popup.original = pieces.every((piece) => piece.original)
		popup.bounds = { w: around.width, h: around.height }
		popup.anchor = { left, top: top - turnHandle, right: left + world.w * zoom, bottom: top + world.h * zoom }
	}
	const stop = watch(() => ({ camera: session.camera, selected: session.selectedIds, tool: session.activeTool, placed: ctx.pagesPlaced, annotations: ctx.pdf?.store.companion.annotations }), place)

	const press = (e: PointerEvent) => {
		if (!(e.target as Element | null)?.closest?.('.oxidian-drawing-canvas')) return
		pressed = true
		place()
	}
	const release = () => {
		if (!pressed) return
		pressed = false
		// (Once the editor has let go too, and the note has what it did.)
		view.setTimeout(place, 0)
	}
	const view = el.ownerDocument.defaultView ?? window
	el.addEventListener('pointerdown', press, true)
	view.addEventListener('pointerup', release, true)
	view.addEventListener('pointercancel', release, true)
	return () => {
		stop()
		el.removeEventListener('pointerdown', press, true)
		view.removeEventListener('pointerup', release, true)
		view.removeEventListener('pointercancel', release, true)
		void unmount(shown)
	}
}

/** A part's box in the world, turned as it is; null when its page isn't placed. */
function boundsOnCanvas(ctx: PdfViewContext, piece: PieceAnnotation): ReturnType<typeof boundsOf> | null {
	const arrangement = ctx.pdf?.arrangement
	const slot = arrangement?.slots[piece.page - 1]?.page
	const matrix = arrangement?.matrices[piece.page - 1]
	return slot && matrix ? boundsOf(elementToCanvas(piece, slot, matrix)) : null
}

/** Clicks on a part's letters (the editor hears the others), and presses held where a part was taken from. */
function mountClicks(ctx: PdfViewContext): () => void {
	const view = ctx.el.ownerDocument.defaultView ?? window
	let waiting: number | null = null
	const stopWaiting = () => {
		if (waiting !== null) view.clearTimeout(waiting)
		waiting = null
	}
	const under = (world: DisplayPoint, find: typeof pieceAt) => {
		const pdf = ctx.pdf
		const at = pdf && ctx.pageAt(world)
		return at ? find(piecesOf(pdf), at.page, at.point) : null
	}
	const off = ctx.onPagePointer({
		click: (e, world) => {
			stopWaiting()
			// (With Select, on the text layer: a press on the canvas is the editor's, which selects the part itself.)
			if (ctx.session.activeTool !== 'select' || !(e.target as Element | null)?.closest?.('.oxidian-pdf-pages')) return false
			const piece = under(world, pieceAt)
			if (!piece || ctx.session.selectedIds.has(piece.id) || e.detail > 1) return false
			const ids = e.shiftKey ? [...ctx.session.selectedIds, piece.id] : [piece.id]
			waiting = view.setTimeout(() => ctx.session.select?.(ids), doubleClickWait)
			return false
		},
		hold: (_e, world) => {
			const pdf = ctx.pdf
			const at = pdf && ctx.pageAt(world)
			if (!at || !holdsToReveal(ctx.session.activeTool)) return null
			// (A cleared area there is shown by its own hold, `clear-area.ts`; on a part or a shape, the press is its.)
			if (coverAt(pdf.store.companion.annotations, at.page, at.point) || pieceAt(piecesOf(pdf), at.page, at.point)) return null
			const piece = originalAt(piecesOf(pdf), at.page, at.point)
			if (!piece) return null
			pdf.layer.revealCover(piece.id)
			return () => pdf.layer.revealCover(null)
		}
	})
	return () => {
		stopWaiting()
		off()
	}
}

/**
 * The editor's elements a press on text is weighed against (`text-hover.ts`): a part of a page not selected leaves
 * its letters to be selected as text (see the file's notes).
 */
export const withoutOpenPieces = (elements: readonly DrawingElement[], selected: ReadonlySet<string>): DrawingElement[] => elements.filter((el) => !isPiece(el) || selected.has(el.id))

/** What following the moved parts needs of the view. */
export interface PiecesFollower {
	/** *Reactive*: the PDF open now. */
	opened(): OpenedPdf | null
	/** *Reactive*: whether the view hides an annotation. */
	hides(annotation: Annotation): boolean
	/** A page's text, as the view shows it, changed. */
	textChanged(opened: OpenedPdf, page: number): void
}

/**
 * Keeps the pages in step with the moved parts shown on them (none while the view hides them): their originals
 * covered, and the pages' text with them (`PageLayer.setPieces`).
 * @param follow - follows `$state` (a stand-in in tests, where runes aren't compiled)
 * @returns a function that stops it
 */
export function followPieces(host: PiecesFollower, follow: typeof watch = watch): () => void {
	return follow(
		() => {
			const opened = host.opened()
			const annotations = opened?.store.companion.annotations ?? []
			return { opened, annotations, pieces: placedPieces(annotations).filter((piece) => !host.hides(piece)) }
		},
		({ opened, annotations, pieces }) => {
			for (const page of opened?.layer.setPieces(pieces, annotations) ?? []) host.textChanged(opened!, page)
		}
	)
}

/** *Move part of the page* in every PDF view (see the file's notes). */
export const piecesExtension: PdfViewExtension = {
	id: 'pdf-move-part',
	hostTools: (ctx) => [movePartTool(ctx)],
	mount: (ctx) => {
		const cleanups = [mountPopup(ctx), mountClicks(ctx)]
		return () => cleanups.forEach((cleanup) => cleanup())
	}
}
