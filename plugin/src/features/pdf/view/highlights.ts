import { isShownHighlight, type Annotation, type Companion, type HighlightAnnotation, type TextMarkStyle, type UserPoint } from '../core/types'
import type { PdfTextSelection } from './text-selection'

/*
	──────────────────────────────
	   Highlights from selections
	──────────────────────────────
	What a colour picked over selected text does to the companion note (design → Text highlights): one
	`highlight` per page the selection touches, stored as user-space rectangles per line, with its quote and
	Obsidian's `selection=` numbers. Pure, so it's tested without the view.

	→ KEY: marking text that is already highlighted exactly (same page, same `selection=`) changes that
	  highlight's colour and style rather than stacking a second one on it.
	→ NOTE: `style` is written only when it isn't a plain highlight, as the design's companion note shows.
*/

/** A highlight's fields from a colour and a style. */
const look = (colour: string, style: TextMarkStyle) => ({ color: colour, ...(style === 'highlight' ? {} : { style }) })

/** Whether two `selection=` number lists are the same. */
const sameNumbers = (a: readonly number[] | undefined, b: readonly number[]) => !!a && a.length === b.length && a.every((n, i) => n === b[i])

/**
 * The companion with a selection marked: a highlight per page part, or the existing exact highlight restyled.
 * @param newId - makes ids for new highlights
 * @returns the new companion, and the ids of the highlights marked (made or restyled), in page order
 */
export function markSelection(companion: Companion, selection: PdfTextSelection, colour: string, style: TextMarkStyle, newId: () => string): { companion: Companion; ids: string[] } {
	const ids: string[] = []
	let annotations: Annotation[] = companion.annotations
	for (const part of selection.parts) {
		const existing = annotations.find((a): a is HighlightAnnotation => a.type === 'highlight' && !a.unplaced && a.page === part.page && !!part.selection && sameNumbers((a as HighlightAnnotation).selection, part.selection))
		if (existing) {
			ids.push(existing.id)
			annotations = annotations.map((a) => {
				if (a !== existing) return a
				const { style: _old, ...rest } = existing
				return { ...rest, ...look(colour, style) } as HighlightAnnotation
			})
			continue
		}
		const highlight: HighlightAnnotation = { id: newId(), type: 'highlight', page: part.page, map: companion.header.pageMap, ...look(colour, style), quads: part.quads, quote: part.quote, ...(part.selection ? { selection: part.selection } : {}) }
		ids.push(highlight.id)
		annotations = [...annotations, highlight]
	}
	return { companion: annotations === companion.annotations ? companion : { ...companion, annotations }, ids }
}

/** How far outside its lines a click still hits a highlight (points). */
const reach = 1

/**
 * The highlight under a user-space point on a page: the last drawn (topmost) whose lines hold it; null when none.
 * A comment's highlight (`isCommentMark`) is never one: nobody sees it, so a click there is the comment's (its card
 * opens, `comments/hosts/pdf-host.ts` `clickComment`), never a highlight pop-up for something invisible.
 */
export function highlightAt(annotations: readonly Annotation[], page: number, point: UserPoint): HighlightAnnotation | null {
	for (let i = annotations.length - 1; i >= 0; i--) {
		const a = annotations[i]
		if (!isShownHighlight(a) || a.page !== page || a.unplaced) continue
		const hit = (a as HighlightAnnotation).quads.some(([l, b, r, t]) => point.x >= l - reach && point.x <= r + reach && point.y >= b - reach && point.y <= t + reach)
		if (hit) return a as HighlightAnnotation
	}
	return null
}

/** A highlight as the selection pop-up's items get it: one part, its words, the highlight itself. */
export function highlightSelection(highlight: HighlightAnnotation): PdfTextSelection {
	return {
		parts: [{ page: highlight.page, ...(highlight.selection ? { selection: highlight.selection } : {}), quads: highlight.quads, quote: highlight.quote }],
		text: highlight.quote.exact,
		highlight
	}
}
