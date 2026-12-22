/*
	──────────────────────────────
	   Marks painted into pictures
	──────────────────────────────
	What `annotation-painter.ts` paints over a page rendered by PDF.js (*PDF to images* with annotations, tool
	previews): the embeds' marks (`embed/layers.ts`), placed by the PDF.js viewport the page was drawn with,
	and split into the passes a canvas needs to blend them as the view does.

	→ KEY: highlights and highlighter strokes multiply with the page under them. Inside a picture of the marks
	  alone there is no page to multiply with, so they get their own pass, drawn onto the page with the
	  canvas's own `multiply`; covers go first (they hide the page), everything else last.
	→ NOTE: bookmarks and comments aren't painted: a picture of a page has no edge to flag or pin to open.
*/

import { isPiece, type PieceElement } from '@oxidian/drawing/model'
import { displaySize, type DisplayBox } from '../core/coords'
import type { EmbedLayer, PageGeometry } from '../core/types'
import type { PageMarks } from '../embed/layers'

/** The layers a picture of a page shows. */
export const paintedLayers: ReadonlySet<EmbedLayer> = new Set(['highlights', 'ink', 'shapes', 'text', 'covers'])

/** A PDF.js viewport, as far as the painter reads it. */
export interface ViewportShape {
	/** Its turn in degrees: the page's `/Rotate` plus any extra turn. */
	rotation: number
	/** The drawn page's size in canvas pixels. */
	width: number
	height: number
	/** A canvas point back in the page's user space. */
	convertToPdfPoint(x: number, y: number): number[]
}

/**
 * The page geometry a viewport was drawn from, with the whole turn as the page's own: what `pageMarks`
 * needs to put marks where PDF.js put the page. The visible box is read back from the canvas's corners,
 * which the viewport maps exactly onto it.
 */
export function viewportGeometry(viewport: ViewportShape): PageGeometry {
	const [ax, ay] = viewport.convertToPdfPoint(0, 0)
	const [bx, by] = viewport.convertToPdfPoint(viewport.width, viewport.height)
	const box: [number, number, number, number] = [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)]
	return { mediaBox: box, cropBox: box, rotate: ((((Math.round(viewport.rotation / 90) * 90) % 360) + 360) % 360) as PageGeometry['rotate'] }
}

/**
 * The drawn page in display points (the marks' space): the overlay's view box. By the page's own box, as the marks are:
 * a page with a `/UserUnit` is drawn that many times larger by PDF.js (`render/point-viewport.ts`).
 */
export function shownBox(viewport: ViewportShape): DisplayBox {
	return { x: 0, y: 0, ...displaySize(viewportGeometry(viewport)) }
}

/** Marks with nothing in them, to fill in. */
const noMarks = (): PageMarks => ({ highlights: [], covers: [], elements: [], bookmarks: [] })

/** A page's marks in the order and blend they are painted in (see the file's notes). */
export interface PaintPasses {
	/** Covers, drawn over the page as they are. */
	under: PageMarks
	/** Highlights and highlighter strokes, multiplied with the page. */
	blended: PageMarks
	/** The parts of pages moved onto this one, under the other elements: drawn from the PDF, not as marks. */
	pieces: PieceElement[]
	/** The other drawing elements, drawn over everything. */
	over: PageMarks
}

/** Splits a page's marks into the passes they're painted in; bookmarks are left out. */
export function paintPasses(marks: PageMarks): PaintPasses {
	const passes: PaintPasses = { under: noMarks(), blended: noMarks(), pieces: marks.elements.filter(isPiece), over: noMarks() }
	passes.under.covers = [...marks.covers]
	passes.blended.highlights = [...marks.highlights]
	for (const element of marks.elements) if (!isPiece(element)) (element.type === 'stroke' && element.highlighter ? passes.blended : passes.over).elements.push(element)
	return passes
}
