import { normalizeRect, rectToUser, type DisplayBox, type DisplayPoint, type Matrix } from '../core/coords'
import type { UserPoint, UserRect } from '../core/types'

/*
	──────────────────────────────
	   Regions and pictures, placed
	──────────────────────────────
	The geometry behind the *Region* tool (design → Rectangles, pages and page ranges; Quotes → Images): a
	dragged rectangle as a `rect=` on one page, and the picture under a click. Pure: the tool (`region-tool.ts`)
	gives it the page's slot and matrix from the view's arrangement.

	→ KEY: a dragged region is rounded OUTWARDS to whole points (as the pop-up's *Copy region* does,
	  `selection-items.ts` `regionOf`), so it never cuts what was dragged around; a picture's box is kept exact
	  (to a hundredth of a point), since *Copy image* promises the picture's own box.
*/

/** One page as the view places it: its slot in the world (points, y down) and its user-to-display matrix. */
export interface PlacedPage {
	/** 1-based. */
	page: number
	/** Where the page's shown top-left sits in the world, and its shown size. */
	slot: DisplayBox
	/** The page's `displayMatrix` (user space to the shown page, origin at its top-left). */
	matrix: Matrix
	/** The part of the page shown (`visibleBox`), in user space: regions are clipped to it. */
	visible: UserRect
}

/** A region of one page, in its user space: what `#page=N&rect=l,b,r,t` names. */
export interface PageRegion {
	page: number
	rect: UserRect
}

/** A region narrower or lower than this (points) is a slip, not a region. */
const minRegion = 1

/** The overlap of two user-space rectangles; null when they don't overlap. */
function clip(a: UserRect, b: UserRect): UserRect | null {
	const rect: UserRect = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]
	return rect[0] < rect[2] && rect[1] < rect[3] ? rect : null
}

/** The world box between two corners, whichever way they were dragged. */
export const boxBetween = (a: DisplayPoint, b: DisplayPoint): DisplayBox => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) })

/** The page whose slot holds a world point; null beside every page. */
export const placedAt = (pages: readonly PlacedPage[], world: DisplayPoint): PlacedPage | null =>
	pages.find(({ slot }) => world.x >= slot.x && world.x <= slot.x + slot.w && world.y >= slot.y && world.y <= slot.y + slot.h) ?? null

/** How much of a world box lies on a page's slot (square points). */
function overlap(box: DisplayBox, { slot }: PlacedPage): number {
	const w = Math.min(box.x + box.w, slot.x + slot.w) - Math.max(box.x, slot.x)
	const h = Math.min(box.y + box.h, slot.y + slot.h) - Math.max(box.y, slot.y)
	return w > 0 && h > 0 ? w * h : 0
}

/**
 * The region a drag made: the dragged box on the page the drag started on (else the one it ended on, else the
 * one it covers most: a drag from margin to margin around a page), in that page's user space, clipped to the
 * shown page and rounded outwards to whole points. The part over other pages or the gaps is left out: a
 * `rect=` names one page.
 * @returns null when the drag is on no page, or covers less than a point across or down of it
 */
export function regionFromDrag(pages: readonly PlacedPage[], from: DisplayPoint, to: DisplayPoint): PageRegion | null {
	const box = boxBetween(from, to)
	let on = placedAt(pages, from) ?? placedAt(pages, to)
	for (const page of on ? [] : pages) if (overlap(box, page) > (on ? overlap(box, on) : 0)) on = page
	if (!on) return null
	const user = normalizeRect(rectToUser(on.matrix, { x: box.x - on.slot.x, y: box.y - on.slot.y, w: box.w, h: box.h }))
	const shown = clip(user, on.visible)
	if (!shown || shown[2] - shown[0] < minRegion || shown[3] - shown[1] < minRegion) return null
	return { page: on.page, rect: [Math.floor(shown[0]), Math.floor(shown[1]), Math.ceil(shown[2]), Math.ceil(shown[3])] }
}

/** Pictures smaller than this across or down (points) are dots and rules, not pictures to take. */
export const minPicture = 4

/** A number to a hundredth, without the float noise a matrix product leaves (`72.00000000001`). */
const hundredth = (n: number) => Math.round(n * 100) / 100 || 0

/**
 * The picture under a point on a page: of those holding it, the smallest (a photo over a page-wide background
 * picture is the photo), clipped to the shown page, to a hundredth of a point.
 * @param pictures - the page's picture boxes (`render/pictures.ts` `pictureRects`), in user space
 * @param point - in the page's user space
 * @param visible - the shown part of the page (`visibleBox`)
 * @returns null when no picture of at least `minPicture` points each way holds the point
 */
export function pictureAt(pictures: readonly UserRect[], point: UserPoint, visible: UserRect): UserRect | null {
	let best: UserRect | null = null
	let bestArea = Number.POSITIVE_INFINITY
	for (const picture of pictures) {
		const shown = clip(normalizeRect(picture), visible)
		if (!shown || shown[2] - shown[0] < minPicture || shown[3] - shown[1] < minPicture) continue
		if (point.x < shown[0] || point.x > shown[2] || point.y < shown[1] || point.y > shown[3]) continue
		const area = (shown[2] - shown[0]) * (shown[3] - shown[1])
		if (area < bestArea) [best, bestArea] = [shown, area]
	}
	return best && [hundredth(best[0]), hundredth(best[1]), hundredth(best[2]), hundredth(best[3])]
}
