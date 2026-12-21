import { isPiece, type DrawingElement } from '@oxidian/drawing/model'
import { displayMatrix, elementToCanvas, rectToDisplay, toDisplay, visibleBox, type DisplayBox } from '../core/coords'
import { coversOriginal, sourceOf, type PieceAnnotation, type PieceSource } from '../core/pieces'
import { applyRemaps } from '../core/remap'
import { isCommentMark, isPdfKind, type Annotation, type Companion, type EmbedLayer, type PageGeometry, type PageNumber, type TextMarkStyle } from '../core/types'

/*
	──────────────────────────────
	   Annotations shown in embeds
	──────────────────────────────
	Which of a companion note's annotations an embed draws, and where on the page as shown (display space:
	points, y down from the shown page's top-left), sorted into the embed layers of `&annotations=`.

	→ KEY: drawing elements (strokes, shapes, text boxes, snippets) are turned into display space as rigid
	  shapes by `core/coords.ts` (`elementToCanvas` with the page at the origin), so an embed draws them exactly
	  where the view does.
	→ KEY: annotations made against an older page numbering are brought forward through the note's remaps
	  first (`core/remap.ts`); one whose page is gone isn't drawn anywhere.
	→ KEY: a part of a page moved elsewhere (`core/pieces.ts`) is on the cleared areas' layer, with its covered
	  original: without that layer the page is as printed.
	→ NOTE: `quote` anchors, redaction marks and form values have no embed layer and are never drawn here.
	  Comments belong to the shared comments system: an embed leaves them to `CommentLayer` (nothing yet).
*/

/** A highlight's line on the page as shown. */
export interface HighlightMark {
	id: string
	box: DisplayBox
	/** A colour name (`shared/colors.ts`) or `#rrggbb`. */
	color: string
	style: TextMarkStyle
}

/** A cleared area (or the covered original of a part moved elsewhere) as shown, in the paper colour it was made on. */
export interface CoverMark {
	id: string
	box: DisplayBox
	paper: string
}

/**
 * A bookmark's flag: where its height on the page meets the page's edge as shown. On an upright (or upside
 * down) page that height is a line across, flagged at the right edge; on a page turned a quarter it runs up
 * and down the screen, flagged at the top edge.
 */
export interface BookmarkMark {
	id: string
	name: string
	edge: 'right' | 'top'
	/** Display space: the flag's y at the right edge, or its x at the top edge. */
	at: number
}

/** What one page of an embed draws over the page, by layer. */
export interface PageMarks {
	highlights: HighlightMark[]
	covers: CoverMark[]
	/** Strokes, shapes, text boxes, snippets and moved parts of pages, in display space (y down), in the note's order. */
	elements: DrawingElement[]
	/** What each moved part among `elements` shows, by its id; missing when there are none. */
	pieces?: ReadonlyMap<string, PieceSource>
	bookmarks: BookmarkMark[]
}

/** Drawing elements that are shapes (the rest of the drawing kinds are `shapes` too, but these by name). */
const textKinds = new Set(['text', 'image', 'icon'])

/**
 * The embed layer an annotation belongs to, or null when embeds never draw it.
 * @example layerOf({ type: 'stroke', … }) === 'ink'
 */
export function layerOf(annotation: Annotation): EmbedLayer | null {
	if (isPdfKind(annotation)) {
		switch (annotation.type) {
			case 'highlight':
				return isCommentMark(annotation) ? null : 'highlights'
			case 'bookmark':
				return 'bookmarks'
			case 'cover':
				return 'covers'
			default:
				return null
		}
	}
	if (annotation.type === 'stroke') return 'ink'
	if (isPiece(annotation)) return 'covers'
	return textKinds.has(annotation.type) ? 'text' : 'shapes'
}

/**
 * The annotations an embed of this companion may draw: placed on a page in the note's current numbering
 * (older ones brought forward; those whose page is gone left out).
 */
export function placedAnnotations(companion: Pick<Companion, 'header' | 'annotations'>): Annotation[] {
	const { pageMap, remaps } = companion.header
	const placed: Annotation[] = []
	for (const annotation of companion.annotations) {
		if (annotation.map === pageMap) {
			placed.push(annotation)
			continue
		}
		const outcome = applyRemaps(annotation, remaps, pageMap)
		if (outcome.status === 'placed') placed.push(outcome.annotation)
	}
	return placed
}

/**
 * What a page shows of the given layers, in display space.
 * @param annotations - placed annotations (`placedAnnotations`), any page
 * @param viewRotate - an extra turn (embeds use none)
 */
export function pageMarks(annotations: readonly Annotation[], page: PageNumber, geometry: PageGeometry, layers: ReadonlySet<EmbedLayer>, viewRotate = 0): PageMarks {
	const pieces = new Map<string, PieceSource>()
	const marks: PageMarks = { highlights: [], covers: [], elements: [], bookmarks: [] }
	if (!layers.size) return marks
	const matrix = displayMatrix(geometry, viewRotate)
	const [left, , right] = visibleBox(geometry)
	for (const annotation of annotations) {
		const layer = layerOf(annotation)
		if (!layer || !layers.has(layer)) continue
		if (isPiece(annotation)) {
			const piece = annotation as PieceAnnotation
			if (piece.from.page === page && coversOriginal(piece)) marks.covers.push({ id: piece.id, box: rectToDisplay(matrix, piece.from.rect), paper: piece.paper })
			if (piece.page === page) pieces.set(piece.id, sourceOf(piece, annotations))
		}
		if (annotation.page !== page) continue
		if (!isPdfKind(annotation)) {
			marks.elements.push(elementToCanvas(annotation as DrawingElement, { x: 0, y: 0 }, matrix))
			continue
		}
		switch (annotation.type) {
			case 'highlight':
				for (const quad of annotation.quads) marks.highlights.push({ id: annotation.id, box: rectToDisplay(matrix, quad), color: annotation.color, style: annotation.style ?? 'highlight' })
				break
			case 'cover':
				marks.covers.push({ id: annotation.id, box: rectToDisplay(matrix, annotation.rect), paper: annotation.paper })
				break
			case 'bookmark': {
				const start = toDisplay(matrix, { x: left, y: annotation.y })
				const end = toDisplay(matrix, { x: right, y: annotation.y })
				const across = Math.abs(start.y - end.y) < 1e-6
				marks.bookmarks.push({ id: annotation.id, name: annotation.name, edge: across ? 'right' : 'top', at: across ? start.y : start.x })
				break
			}
		}
	}
	if (pieces.size) marks.pieces = pieces
	return marks
}

/** Whether a page has anything to draw (so an empty overlay isn't made). */
export const hasMarks = (marks: PageMarks): boolean => !!(marks.highlights.length || marks.covers.length || marks.elements.length || marks.bookmarks.length)

/**
 * Where the comments system draws its pins in an embed (design: comments in embeds are the shared pins,
 * opening a pop-over). Owned by the comments feature; until it registers one, embeds draw no comments.
 * @param page - 1-based
 * @param el - an element over the page as shown, in display points (its viewBox), to draw pins into
 * @returns a cleanup
 */
export type CommentLayer = (pdfPath: string, page: PageNumber, el: SVGGElement) => () => void
