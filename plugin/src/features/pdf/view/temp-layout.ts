import type { PdfLayout } from '../../../settings/settings'
import type { Box } from '../render/visible'

/*
	→ TODO(pdf-integration): replace with core/layout.ts (pdf-core), which has these signatures and adds
	  room for writing beside pages (`outside`, `roomToWrite`); this stand-in only places the pages.
*/

/** A page to place: its displayed size in points (after `/Rotate` and the view's rotation). */
export interface LayoutPage {
	w: number
	h: number
	/** Writing outside the page (ignored here; pdf-core's layout makes room for it). */
	outside?: Box | null
}

export interface LayoutOptions {
	mode: PdfLayout
	/** Points between pages. */
	gap?: number
	/** Ignored here (pdf-core's layout adds it). */
	roomToWrite?: number
	/** Pages per row in the grid. */
	columns?: number
}

/** Where a page goes on the canvas (world units: points). */
export interface PageSlot {
	/** Where the page is drawn. */
	page: Box
	/** The page with the room around it that belongs to it (here: the page). */
	extent: Box
}

/** Lays pages out: index i is page i + 1. */
export function layoutPages(pages: readonly LayoutPage[], options: LayoutOptions): PageSlot[] {
	const gap = options.gap ?? 16
	const rows = rowsOf(pages.length, options)
	const maxW = Math.max(0, ...pages.map((p) => p.w))
	const boxes: Box[] = new Array(pages.length)

	if (options.mode === 'row') {
		const maxH = Math.max(0, ...pages.map((p) => p.h))
		let x = 0
		pages.forEach((p, i) => {
			boxes[i] = { x, y: (maxH - p.h) / 2, w: p.w, h: p.h }
			x += p.w + gap
		})
	} else {
		const columns = options.mode === 'grid' ? Math.max(1, options.columns ?? 3) : options.mode === 'column' ? 1 : 2
		let y = 0
		for (const row of rows) {
			const height = Math.max(...row.map((i) => pages[i].h))
			row.forEach((i, k) => {
				const p = pages[i]
				// A spread's two pages meet in the middle; a cover sits on the right, where it falls in a book.
				const slot = options.mode === 'spread-cover' && i === 0 ? 1 : k
				const cellX = slot * (maxW + gap)
				const x = columns === 2 ? (slot === 0 ? cellX + maxW - p.w : cellX) : cellX + (maxW - p.w) / 2
				boxes[i] = { x, y: y + (height - p.h) / 2, w: p.w, h: p.h }
			})
			y += height + gap
		}
	}
	return boxes.map((page) => ({ page, extent: { ...page } }))
}

/** The page indices in each row of a layout. */
function rowsOf(count: number, options: LayoutOptions): number[][] {
	const per = options.mode === 'grid' ? Math.max(1, options.columns ?? 3) : options.mode === 'column' ? 1 : 2
	const indices = Array.from({ length: count }, (_, i) => i)
	const rows: number[][] = []
	let start = 0
	if (options.mode === 'spread-cover' && count) {
		rows.push([0])
		start = 1
	}
	for (let i = start; i < count; i += per) rows.push(indices.slice(i, i + per))
	return rows
}

/** The index of the slot nearest a world point (inside one: that one). */
export function nearestPage(slots: readonly PageSlot[], point: { x: number; y: number }): number {
	let best = -1
	let nearest = Number.POSITIVE_INFINITY
	slots.forEach(({ extent: s }, i) => {
		const dx = Math.max(s.x - point.x, 0, point.x - s.x - s.w)
		const dy = Math.max(s.y - point.y, 0, point.y - s.y - s.h)
		const distance = dx * dx + dy * dy
		if (distance < nearest) [best, nearest] = [i, distance]
	})
	return best
}
