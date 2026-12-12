import { toUser, type DisplayPoint, type Matrix } from '../core/coords'
import type { PageSlot } from '../core/layout'

/**
 * Where the top of the view is in the PDF, for *Bookmark here*: the page under the view's top middle point
 * (else `fallback`, the page in view), and the user-space height there, clamped to that page.
 * @param top - the world point at the view's top middle (below the controls)
 * @param fallback - the page in view (1-based), used when the point is between or beside pages
 * @returns the 1-based page and its user-space height; null when that page isn't placed
 * → NOTE: a bookmark stores a height (user-space y). On a page turned a quarter, the screen's up and down
 *   run along the page's x, so the height comes from where the view's middle is across the page.
 */
export function placeAtTop(slots: readonly PageSlot[], matrices: readonly Matrix[], top: DisplayPoint, fallback: number): { page: number; y: number } | null {
	const under = slots.findIndex(({ page: s }) => top.x >= s.x && top.x <= s.x + s.w && top.y >= s.y && top.y <= s.y + s.h)
	const index = under >= 0 ? under : fallback - 1
	const slot = slots[index]?.page
	const matrix = matrices[index]
	if (!slot || !matrix) return null
	const x = Math.min(Math.max(0, top.x - slot.x), slot.w)
	const y = Math.min(Math.max(0, top.y - slot.y), slot.h)
	return { page: index + 1, y: Math.round(toUser(matrix, { x, y }).y) }
}
