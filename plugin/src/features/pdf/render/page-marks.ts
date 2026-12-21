import { isPiece } from '@oxidian/drawing/model'
import { rectToDisplay, toDisplay, type DisplayBox, type Matrix } from '../core/coords'
import { coversOriginal } from '../core/pieces'
import { isShownHighlight, type Annotation, type CoverAnnotation, type HighlightAnnotation, type QuoteAnnotation, type RedactionAnnotation, type TextMarkStyle, type UserRect } from '../core/types'

/*
	──────────────────────────────
	   Annotations drawn on pages
	──────────────────────────────
	The companion note's own kinds that the page layer draws (`page-layer.ts`), as boxes in a page's display
	space: highlights (one box per line of text, and for underlines, strikethroughs and squiggles the line
	itself), cleared areas (and the covered originals of parts moved elsewhere, `core/pieces.ts`, drawn the same),
	passages quoted in notes (a faint underline, and a *quoted in* badge beside the page), and areas marked for redaction (hatched outlines over the content, which stays readable). The
	drawing editor draws ink; bookmarks and form values have no look here.

	→ KEY: a text line's rectangle (`render/page-text.ts` `matchRects`) runs from its font's descent to its
	  ascent, about a fifth of the type's height below the baseline and four fifths above (marks made before
	  that ran from a quarter below to the type's top). Either way the baseline sits about a fifth of the way
	  up, so underline, strikethrough and squiggle are placed at shares of its height, in user space, then
	  turned into display space with the page: on a turned page they stay under (or through) the text.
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
	/** An underline's, strikethrough's or squiggle's line (none for a highlight). */
	line?: MarkLine
}

/** A line drawn along a line of text: an SVG path in the page's display space, and its width (points). */
export interface MarkLine {
	d: string
	width: number
}

/** A passage quoted in notes: drawn faintly underlined. */
export interface QuoteMark {
	kind: 'quote'
	id: string
	box: DisplayBox
	line: MarkLine
}

/**
 * A cleared area, or the covered original of a part moved elsewhere: drawn in the paper colour it was made on,
 * which the page's look then recolours.
 */
export interface CoverMark {
	kind: 'cover'
	/** The cleared area's; for a moved part's original, the part's. */
	id: string
	box: DisplayBox
	/** `#rrggbb`. */
	paper: string
}

export type PageMarkShape = HighlightMark | CoverMark

/**
 * An area marked for redaction: a hatched outline, the content under it still readable (only *Save a redacted
 * copy* removes it). Kept out of `PageMarkShape`, whose readers draw every shape they're given.
 */
export interface RedactionMark {
	kind: 'redaction'
	id: string
	box: DisplayBox
}

/** Where lines go across a line of text, in shares of its rectangle's height from the bottom. */
const underlineAt = 0.13
const strikeAt = 0.45
const squiggleAt = 0.1
/** A squiggle's wave: its height and its length, in shares of the type's height. */
const waveHeight = 0.09
const waveLength = 0.4

/** Rounds to a hundredth of a point, for short paths. */
const r = (n: number) => Math.round(n * 100) / 100

/**
 * The line an underline, strikethrough or squiggle draws along one line of text (`quad`, user space), in the
 * page's display space; null for a highlight, which is the box itself.
 */
export function markLine(style: TextMarkStyle, quad: UserRect, matrix: Matrix): MarkLine | null {
	if (style === 'highlight') return null
	const [left, bottom, right, top] = quad
	// (The type's height as the older rectangles had it, 1.25 times: on a font's own box the lines come out a
	// little thinner, which reads the same. See the file's notes.)
	const type = (top - bottom) / 1.25
	const width = Math.max(0.6, type * 0.07)
	const at = bottom + (top - bottom) * (style === 'strike' ? strikeAt : style === 'squiggly' ? squiggleAt : underlineAt)
	const p = (x: number, y: number) => {
		const d = toDisplay(matrix, { x, y })
		return `${r(d.x)} ${r(d.y)}`
	}
	if (style !== 'squiggly') return { d: `M${p(left, at)} L${p(right, at)}`, width }
	// Half waves along the line, alternately above and below it.
	const half = (type * waveLength) / 2
	const count = Math.max(1, Math.round((right - left) / half))
	const step = (right - left) / count
	const amplitude = type * waveHeight
	let d = `M${p(left, at)}`
	for (let i = 0; i < count; i++) {
		const x = left + i * step
		d += ` Q${p(x + step / 2, at + (i % 2 ? -amplitude : amplitude) * 2)} ${p(x + step, at)}`
	}
	return { d, width }
}

/**
 * The boxes to draw on one page, covers first (they sit on the page), then highlights over them, then the
 * underlines, strikethroughs and squiggles: a line on words that are highlighted too stays over the highlight
 * whichever was made first (the page layer draws the lines in one layer, placed where the first comes).
 * @param annotations - placed annotations (any kinds; others are skipped)
 * @param page - the 1-based page
 * @param matrix - the page's `displayMatrix` (its `/Rotate` and the view's turn)
 */
export function pageMarkShapes(annotations: readonly Annotation[], page: number, matrix: Matrix): PageMarkShape[] {
	const covers: CoverMark[] = []
	const highlights: HighlightMark[] = []
	const lines: HighlightMark[] = []
	for (const annotation of annotations) {
		if (annotation.unplaced) continue
		// (A moved part covers its original on the page it came from, whichever page it's on now.)
		if (isPiece(annotation) && annotation.from.page === page && coversOriginal(annotation)) covers.push({ kind: 'cover', id: annotation.id, box: rectToDisplay(matrix, annotation.from.rect), paper: annotation.paper })
		if (annotation.page !== page) continue
		if (annotation.type === 'cover') {
			const cover = annotation as CoverAnnotation
			covers.push({ kind: 'cover', id: cover.id, box: rectToDisplay(matrix, cover.rect), paper: cover.paper })
		} else if (isShownHighlight(annotation)) {
			const highlight = annotation
			const style = highlight.style ?? 'highlight'
			for (const quad of highlight.quads) {
				const line = markLine(style, quad, matrix)
				const shape: HighlightMark = { kind: 'highlight', id: highlight.id, box: rectToDisplay(matrix, quad), style, color: highlight.color, unverified: !!highlight.unverified, ...(line ? { line } : {}) }
				if (line) lines.push(shape)
				else highlights.push(shape)
			}
		}
	}
	return [...covers, ...highlights, ...lines]
}

/** The areas of one page marked for redaction, one box per rectangle. */
export function redactionMarks(annotations: readonly Annotation[], page: number, matrix: Matrix): RedactionMark[] {
	return annotations
		.filter((a): a is RedactionAnnotation => a.type === 'redaction' && a.page === page && !a.unplaced)
		.flatMap((redaction) => redaction.rects.map((rect) => ({ kind: 'redaction' as const, id: redaction.id, box: rectToDisplay(matrix, rect) })))
}

/** How many notes quote an anchor: its own count, or for a passage's later page the count of its first page's anchor. */
const quotedCount = (anchor: QuoteAnnotation, quoted: ReadonlyMap<string, number>) => quoted.get(anchor.id) ?? (anchor.continues ? quoted.get(anchor.continues) : undefined) ?? 0

/**
 * The passages of one page quoted in notes: quote anchors quoted at least once, as faint underlines. A passage
 * running over pages is underlined on each (its later pages' anchors are quoted through its first's).
 * @param quoted - how many notes quote each annotation, by id
 */
export function quoteMarks(annotations: readonly Annotation[], page: number, matrix: Matrix, quoted: ReadonlyMap<string, number>): QuoteMark[] {
	const marks: QuoteMark[] = []
	for (const annotation of annotations) {
		if (annotation.type !== 'quote' || annotation.page !== page || annotation.unplaced || !quotedCount(annotation as QuoteAnnotation, quoted)) continue
		for (const quad of (annotation as QuoteAnnotation).quads) marks.push({ kind: 'quote', id: annotation.id, box: rectToDisplay(matrix, quad), line: markLine('underline', quad, matrix)! })
	}
	return marks
}

/** A *quoted in N notes* badge beside a page. */
export interface QuoteBadge {
	/** The annotation quoted (a quote anchor or a highlight). */
	id: string
	/** How many notes quote it. */
	count: number
	/** Its place in the page's display space (right of the page, level with the passage's first line). */
	box: DisplayBox
}

/** A badge's size and its gap from the page's edge and from the badge above (points). */
export const badgeSize = { w: 30, h: 13, gap: 4 }

/**
 * The *quoted in* badges beside one page: one per annotation quoted in at least one note, right of the page
 * as shown, level with the passage's top; badges that would overlap are pushed down.
 * @param pageWidth - the page's width as shown (display space)
 */
export function quoteBadges(annotations: readonly Annotation[], page: number, matrix: Matrix, pageWidth: number, quoted: ReadonlyMap<string, number>): QuoteBadge[] {
	const placed: QuoteBadge[] = []
	const wanted = annotations
		.filter((a) => a.page === page && !a.unplaced && (a.type === 'quote' || isShownHighlight(a)) && (quoted.get(a.id) ?? 0) > 0)
		.map((a) => {
			const boxes = (a as HighlightAnnotation | QuoteAnnotation).quads.map((quad) => rectToDisplay(matrix, quad))
			return { id: a.id, count: quoted.get(a.id)!, top: boxes.length ? Math.min(...boxes.map((b) => b.y)) : 0 }
		})
		.sort((a, b) => a.top - b.top)
	let free = Number.NEGATIVE_INFINITY
	for (const { id, count, top } of wanted) {
		const y = Math.max(top, free)
		placed.push({ id, count, box: { x: pageWidth + badgeSize.gap, y, w: badgeSize.w, h: badgeSize.h } })
		free = y + badgeSize.h + 2
	}
	return placed
}

/** Whether any placed annotation covers a part of a page (the *Show originals* button and the held U appear then). */
export const hasCovers = (annotations: readonly Annotation[]): boolean => annotations.some((a) => !a.unplaced && (a.type === 'cover' || (isPiece(a) && coversOriginal(a))))
