import { rectToDisplay, type DisplayBox, type Matrix } from '../core/coords'
import type { Annotation, CoverAnnotation, HighlightAnnotation, TextMarkStyle } from '../core/types'

/*
	──────────────────────────────
	   Annotations drawn on pages
	──────────────────────────────
	The companion note's own kinds that the page layer draws (`page-layer.ts`), as boxes in a page's display
	space: highlights (one box per line of text) and cleared areas. The drawing editor draws ink; quotes,
	bookmarks, redaction marks and form values have no look yet and are kept untouched (their tools come later).
*/

/** One highlight box (a line of a highlight, underline, strikethrough or squiggle). */
export interface HighlightMark {
	kind: 'highlight'
	id: string
	box: DisplayBox
	style: TextMarkStyle
	/** A colour name (`shared/colors.ts`) or `#rrggbb`. */
	color: string
	/** Re-placed by fuzzy matching: it wants a look (*Check this*). */
	unverified: boolean
}

/** A cleared area: drawn in the paper colour it was made on, which the page's look then recolours. */
export interface CoverMark {
	kind: 'cover'
	id: string
	box: DisplayBox
	/** `#rrggbb`. */
	paper: string
}

export type PageMarkShape = HighlightMark | CoverMark

/**
 * The boxes to draw on one page, covers first (they sit on the page), then highlights over them.
 * @param annotations - placed annotations (any kinds; others are skipped)
 * @param page - the 1-based page
 * @param matrix - the page's `displayMatrix` (its `/Rotate` and the view's turn)
 */
export function pageMarkShapes(annotations: readonly Annotation[], page: number, matrix: Matrix): PageMarkShape[] {
	const covers: CoverMark[] = []
	const highlights: HighlightMark[] = []
	for (const annotation of annotations) {
		if (annotation.page !== page || annotation.unplaced) continue
		if (annotation.type === 'cover') {
			const cover = annotation as CoverAnnotation
			covers.push({ kind: 'cover', id: cover.id, box: rectToDisplay(matrix, cover.rect), paper: cover.paper })
		} else if (annotation.type === 'highlight') {
			const highlight = annotation as HighlightAnnotation
			for (const quad of highlight.quads) {
				highlights.push({ kind: 'highlight', id: highlight.id, box: rectToDisplay(matrix, quad), style: highlight.style ?? 'highlight', color: highlight.color, unverified: !!highlight.unverified })
			}
		}
	}
	return [...covers, ...highlights]
}

/** Whether any placed annotation clears an area (the *Show originals* button and the held U appear then). */
export const hasCovers = (annotations: readonly Annotation[]): boolean => annotations.some((a) => a.type === 'cover' && !a.unplaced)
