import { rectToUser, type DisplayBox, type DisplayPoint, type Matrix } from '../core/coords'
import type { PageSlot } from '../core/layout'
import type { PdfSettings } from '../../../settings/settings'
import type { Annotation, CoverAnnotation, RedactionAnnotation, UserPoint, UserRect } from '../core/types'
import { redactionsFromMatches } from '../write/redaction-marks'
import type { PdfTextSelection } from './text-selection'

/*
	──────────────────────────────
	   Areas on the pages
	──────────────────────────────
	What *Clear area* and *Redact* make and find (design → Clear an area, Redact): an area dragged across the
	canvas, as a rectangle on the one page it belongs to; the cleared area or redaction mark under a point;
	one moved or resized; and the redaction marks for selected text, in the look new marks get. Pure:
	`clear-area.ts`, `redact.ts` and `highlighter.ts` act on them.

	→ KEY: an area belongs to the page its drag started on (else the one it ended on), and is clipped to that
	  page: a cover or a mark never reaches past its page, where nothing of the PDF is.
*/

/** *Clear area*'s tool id. */
export const clearAreaToolId = 'pdf-clear-area'

/** *Redact*'s tool id. */
export const redactToolId = 'pdf-redact'

/** *Move part of the page*'s tool id (`pieces.ts`). */
export const movePartToolId = 'pdf-move-part'

/** An area on one page: the 1-based page, and the rectangle in its user space. */
export interface PageArea {
	page: number
	rect: UserRect
}

/** Rounds to a hundredth of a point, so stored rectangles stay short. */
const hundredth = (n: number) => Math.round(n * 100) / 100

/**
 * The area between two world points (a drag's start and end), on the page the start is on (else the end),
 * clipped to that page.
 * @param slots - the pages' places in the world (index i = page i + 1)
 * @param matrices - each page's matrix from user space to its display space
 * @returns null when neither point is on a page, or nothing of the area is
 */
export function areaOnPage(from: DisplayPoint, to: DisplayPoint, slots: readonly PageSlot[], matrices: readonly Matrix[]): PageArea | null {
	const holds = (p: DisplayPoint) => (s: PageSlot) => p.x >= s.page.x && p.x <= s.page.x + s.page.w && p.y >= s.page.y && p.y <= s.page.y + s.page.h
	let index = slots.findIndex(holds(from))
	if (index < 0) index = slots.findIndex(holds(to))
	const slot = slots[index]?.page
	const matrix = matrices[index]
	if (!slot || !matrix) return null

	const left = Math.max(Math.min(from.x, to.x), slot.x)
	const top = Math.max(Math.min(from.y, to.y), slot.y)
	const right = Math.min(Math.max(from.x, to.x), slot.x + slot.w)
	const bottom = Math.min(Math.max(from.y, to.y), slot.y + slot.h)
	if (right <= left || bottom <= top) return null

	const rect = rectToUser(matrix, { x: left - slot.x, y: top - slot.y, w: right - left, h: bottom - top })
	return { page: index + 1, rect: rect.map(hundredth) as UserRect }
}

/** A cleared area or a redaction mark: what the area tools make, and what a click on one selects. */
export type AreaAnnotation = CoverAnnotation | RedactionAnnotation

/** Whether a user-space point is in a rectangle. */
const inRect = (point: UserPoint, [left, bottom, right, top]: UserRect) => point.x >= left && point.x <= right && point.y >= bottom && point.y <= top

/**
 * The cleared area or redaction mark under a user-space point on a page: redaction marks first (they're drawn
 * over everything), then cleared areas, each the last made (topmost) first; null when none.
 */
export function areaAt(annotations: readonly Annotation[], page: number, point: UserPoint): AreaAnnotation | null {
	const placed = annotations.filter((a) => a.page === page && !a.unplaced)
	for (let i = placed.length - 1; i >= 0; i--) {
		const a = placed[i]
		if (a.type === 'redaction' && (a as RedactionAnnotation).rects.some((rect) => inRect(point, rect))) return a as RedactionAnnotation
	}
	return coverAt(placed, page, point)
}

/** The cleared area under a user-space point on a page (the last made first); null when none. */
export function coverAt(annotations: readonly Annotation[], page: number, point: UserPoint): CoverAnnotation | null {
	for (let i = annotations.length - 1; i >= 0; i--) {
		const a = annotations[i]
		if (a.type === 'cover' && a.page === page && !a.unplaced && inRect(point, (a as CoverAnnotation).rect)) return a as CoverAnnotation
	}
	return null
}

/**
 * A cleared area or redaction mark at a new rectangle; a cleared area with the paper sampled there too (null keeps
 * its own). Any other annotation is returned as it is.
 */
export function movedArea(area: Annotation, rect: UserRect, paper: string | null): Annotation {
	if (area.type === 'cover') return { ...(area as CoverAnnotation), rect, ...(paper ? { paper } : {}) }
	if (area.type === 'redaction') return { ...(area as RedactionAnnotation), rects: [rect] }
	return area
}

/**
 * The cleared areas a marquee (a world box, dragged with Select) touches: anything it touches, not only what is
 * wholly in it, as the editor's marquee selects its elements (`drawings/marquee.ts`).
 * @param worldBox - an area's box in the world (`PdfViewContext.worldBox`); null when its page isn't placed
 * @returns in the companion's order; unplaced ones are left out
 */
export function coversTouched(annotations: readonly Annotation[], box: DisplayBox, worldBox: (page: number, rect: UserRect) => DisplayBox | null): CoverAnnotation[] {
	return annotations.filter((a): a is CoverAnnotation => {
		if (a.type !== 'cover' || a.unplaced) return false
		const area = worldBox(a.page, (a as CoverAnnotation).rect)
		return !!area && area.x <= box.x + box.w && box.x <= area.x + area.w && area.y <= box.y + box.h && box.y <= area.y + area.h
	})
}

/**
 * Redaction marks over selected text, one per page it runs over: its lines padded and joined as *Redact every
 * match* marks a match (`write/redaction-marks.ts`), its words kept as `text` for the redacted copy's leak check.
 * @param map - the companion note's current `pageMap` version
 * @param newId - a fresh annotation id each call
 * @param look - the box colour and label the marks get in the redacted copy (`redactionLook`)
 */
export function redactionsFromSelection(selection: PdfTextSelection, map: number, newId: () => string, look: RedactionLook = {}): RedactionAnnotation[] {
	// (The lines reaching the whole type, not a mark's: a mark may leave an accent's top out, a redaction not.)
	const matches = selection.parts.map((part) => ({ page: part.page, rects: part.cover ?? part.quads, text: part.quote.exact }))
	return redactionsFromMatches(matches, { map, newId, ...look })
}

/** How a redaction mark's box looks in the redacted copy: its colour (`#rrggbb`) and its label; each optional. */
export type RedactionLook = Pick<RedactionAnnotation, 'color' | 'label'>

/**
 * The look new redaction marks get (Settings → PDFs → Redaction): the colour always, so a mark keeps the one
 * it was made with when the setting changes; the label when there is one.
 */
export function redactionLook(pdf: Pick<PdfSettings, 'redactColour' | 'redactLabel'>): RedactionLook {
	const label = pdf.redactLabel.trim()
	return { color: pdf.redactColour, ...(label ? { label } : {}) }
}
