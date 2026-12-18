import type { Point } from '../../drawings/geometry'
import type { DrawingElement } from '../../drawings/model'
import { elementToCanvas, elementToUser, toDisplay, toUser } from '../core/coords'
import { nearestPage } from '../core/layout'
import type { Arrangement } from './canvas-elements'
import { pageOfNew } from './canvas-elements'

/*
	──────────────────────────────
	   A PDF's pages, as shared live
	──────────────────────────────
	What the drawing editor sends to the others while it edits a PDF (its pointer, what's in hand: `DrawingHost.shared`)
	goes in each PAGE's user space (PDF points, y up, `core/coords.ts`), never in world coordinates: each device lays
	the pages out its own way (one column or spreads, its own turn of each page, room to write beside them), so a
	world point means another place on another device. The receiver maps it back through its own arrangement.

	→ KEY: a point is `[page, x, y]`, the page first (1-based): the editor starts a new run of motion when it
	  changes, so a pointer crossing from one page to the next is never drawn sliding between two pages' spaces.
	→ KEY: an element goes as it's stored (its page's user space) with `page` set: the same form `canvas-elements.ts`
	  saves, so a preview lands exactly where the committed annotation will.
	→ NOTE: a page the receiver doesn't show (an embed's other pages, a page the PDF there doesn't have) isn't
	  drawn there: null for a point, the element left out.
*/

/** The kind a PDF's place and drafts are sent as (`Place['kind']`, `Draft['kind']`). */
export const pdfKind = 'pdf'

/** Hundredths of a point: finer than any screen shows, and short in JSON. */
const round = (n: number) => Math.round(n * 100) / 100

/** Whether `page` is one of the arrangement's pages that's shown. */
function shownPage(arrangement: Arrangement, page: unknown): page is number {
	return Number.isInteger(page) && (page as number) >= 1 && (page as number) <= arrangement.slots.length && !arrangement.slots[(page as number) - 1].hidden
}

/**
 * @description A world point as sent: `[page, x, y]` in the user space of the page nearest it (beside a page, in
 *   its margin, counts as on it); null where there are no pages.
 */
export function pointOut(arrangement: Arrangement, p: Point): number[] | null {
	const i = nearestPage(arrangement.slots, p)
	if (i < 0) return null
	const slot = arrangement.slots[i].page
	const user = toUser(arrangement.matrices[i], { x: p.x - slot.x, y: p.y - slot.y })
	return [i + 1, round(user.x), round(user.y)]
}

/** @description A point another device sent (`pointOut`), in this device's world; null where it isn't shown here. */
export function pointIn(arrangement: Arrangement, values: readonly number[]): Point | null {
	const [page, x, y] = values
	if (!shownPage(arrangement, page) || !Number.isFinite(x) || !Number.isFinite(y)) return null
	const slot = arrangement.slots[page - 1].page
	const shown = toDisplay(arrangement.matrices[page - 1], { x, y })
	return { x: shown.x + slot.x, y: shown.y + slot.y }
}

/** Numbers in a stroke's points rounded (`round`): its long arrays are most of what a draft weighs. */
function roundedPoints(points: unknown): unknown {
	return Array.isArray(points) ? points.map((p) => (Array.isArray(p) ? p.map((n) => (typeof n === 'number' ? round(n) : n)) : p)) : points
}

/** The shown page whose box holds a world point (1-based), or null between and beside pages. */
function pageUnder(arrangement: Arrangement, p: Point): number | null {
	const i = arrangement.slots.findIndex(({ page: s, hidden }) => !hidden && p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h)
	return i < 0 ? null : i + 1
}

/** The page an element (as it is in the editor) belongs to: its own `page` (stored, or stamped as it was made). */
export function ownPage(el: DrawingElement): number | null {
	const page = (el as { page?: unknown }).page
	return Number.isInteger(page) ? (page as number) : null
}

/**
 * @description Elements in hand (world) as sent: each in the user space of its page, with `page` set. That's the
 *   page under its centre, as a move dropped there makes it (`canvas-elements.ts` `pinOf`); beside or between pages,
 *   the page it belongs to (`pageOf`), else the one nearest where it starts, as a new element's.
 */
export function elementsOut(arrangement: Arrangement, elements: readonly DrawingElement[], pageOf: (el: DrawingElement) => number | null = ownPage): DrawingElement[] {
	const out: DrawingElement[] = []
	for (const el of elements) {
		const own = pageOf(el)
		const under = pageUnder(arrangement, { x: el.x + el.w / 2, y: el.y + el.h / 2 })
		const page = under ?? own ?? pageOfNew(el, arrangement.slots)
		if (!shownPage(arrangement, page)) continue
		const user = elementToUser(el, arrangement.slots[page - 1].page, arrangement.matrices[page - 1])
		const sent: Record<string, unknown> = { ...user, page, x: round(user.x), y: round(user.y), w: round(user.w), h: round(user.h) }
		if ('points' in user) sent.points = roundedPoints(user.points)
		out.push(sent as DrawingElement)
	}
	return out
}

/**
 * @description Elements another device sent (`elementsOut`) in this device's world; null when it isn't a list.
 *   One on a page not shown here, or without a box, is left out (the editor checks the rest: `isElement`).
 */
export function elementsIn(arrangement: Arrangement, sent: unknown): DrawingElement[] | null {
	if (!Array.isArray(sent)) return null
	const out: DrawingElement[] = []
	for (const item of sent.slice(0, maxSentElements)) {
		// (Checked as far as turning it needs, before it's turned: its page, box, angle and points. The editor checks
		// every other field after, `isDraftElement`.)
		if (!placeable(item) || !shownPage(arrangement, item.page)) continue
		out.push(elementToCanvas(item, arrangement.slots[item.page - 1].page, arrangement.matrices[item.page - 1]))
	}
	return out
}

/** Most elements one draft's body is read for (the editor keeps far fewer). */
const maxSentElements = 200
/** Most points an element's line is read for. */
const maxSentPoints = 5000

/** Whether a value another device sent is an element turning needs nothing more of: id, page, box, angle, points. */
function placeable(item: unknown): item is DrawingElement & { page: number } {
	if (!item || typeof item !== 'object' || Array.isArray(item)) return false
	const el = item as Record<string, unknown>
	const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
	if (typeof el.id !== 'string' || typeof el.type !== 'string') return false
	if (!Number.isInteger(el.page) || (el.page as number) < 1) return false
	if (![el.x, el.y, el.w, el.h].every(finite)) return false
	if (el.angle !== undefined && !finite(el.angle)) return false
	if (el.points === undefined) return true
	return Array.isArray(el.points) && el.points.length <= maxSentPoints && el.points.every((p) => Array.isArray(p) && p.length >= 2 && p.every(finite))
}
