import { boundsOf } from '../../drawings/geometry'
import type { DrawingElement } from '../../drawings/model'
import { elementToCanvas, rectToDisplay, toDisplay, visibleBox, type DisplayBox, type Matrix } from '../core/coords'
import type { Annotation, PageGeometry, PdfTarget, UserRect } from '../core/types'

/*
	──────────────────────────────
	      Where a link goes
	──────────────────────────────
	A link into a PDF (`#page=3`, `&rect=`, `&id=`, `&selection=`, `core/link.ts`) names a page and perhaps a
	place on it. This finds that place as boxes in the page's display space, for the view to bring into view
	and flash. `selection=` needs the page's text runs, so the view resolves it (`page-text.ts`
	`selectionRange`, `matchRects`) and hands the rectangles in.
*/

/** A place on a page: its 1-based page, and boxes in that page's display space (none: the page itself). */
export interface TargetPlace {
	page: number
	boxes: DisplayBox[]
}

/** The boxes an annotation covers on its page, in display space. */
export function annotationBoxes(annotation: Annotation, matrix: Matrix, geometry: PageGeometry): DisplayBox[] {
	const a = annotation as Record<string, unknown>
	switch (annotation.type) {
		case 'highlight':
		case 'quote':
			return (a.quads as UserRect[]).map((quad) => rectToDisplay(matrix, quad))
		case 'cover':
			return [rectToDisplay(matrix, a.rect as UserRect)]
		case 'redaction':
			return (a.rects as UserRect[]).map((rect) => rectToDisplay(matrix, rect))
		case 'bookmark': {
			// A line across the page at its height.
			const [left, , right] = visibleBox(geometry)
			return [rectToDisplay(matrix, [left, a.y as number, right, a.y as number])]
		}
		case 'field':
			return []
		default:
			return [boundsOf(elementToCanvas(annotation as unknown as DrawingElement, { x: 0, y: 0 }, matrix))]
	}
}

/**
 * Where a link's target is.
 * @param annotations - the companion's placed annotations (for `id=`)
 * @param pageCount - the PDF's pages; a target past them goes to the last page
 * @param selection - the rectangles `selection=` names on its page, when the view could read them
 * @returns null when the target names no page and no annotation this PDF has
 */
export function targetPlace(target: PdfTarget, annotations: readonly Annotation[], geometries: readonly PageGeometry[], matrixOf: (page: number) => Matrix | null, selection: UserRect[] | null = null): TargetPlace | null {
	const count = geometries.length
	const clamp = (page: number) => Math.min(Math.max(1, page), count)
	if (!count) return null
	const byId = target.id ? annotations.find((a) => a.id === target.id && !a.unplaced) : undefined
	if (byId && byId.page <= count) {
		const matrix = matrixOf(byId.page)
		return { page: byId.page, boxes: matrix ? annotationBoxes(byId, matrix, geometries[byId.page - 1]) : [] }
	}
	if (target.page === undefined) return null
	const page = clamp(target.page)
	const matrix = matrixOf(page)
	if (!matrix) return { page, boxes: [] }
	if (target.rect) return { page, boxes: [rectToDisplay(matrix, target.rect)] }
	if (selection?.length) return { page, boxes: selection.map((rect) => rectToDisplay(matrix, rect)) }
	if (target.offset) {
		// Obsidian's `offset=left,top[,zoom]`: a point in user space.
		const at = toDisplay(matrix, { x: target.offset[0], y: target.offset[1] })
		return { page, boxes: [{ x: at.x, y: at.y, w: 0, h: 0 }] }
	}
	return { page, boxes: [] }
}

/** The box around several boxes; null for none. */
export function boxAround(boxes: readonly DisplayBox[]): DisplayBox | null {
	if (!boxes.length) return null
	const x = Math.min(...boxes.map((b) => b.x))
	const y = Math.min(...boxes.map((b) => b.y))
	return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y }
}
