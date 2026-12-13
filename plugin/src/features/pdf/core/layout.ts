import type { DisplayBox, DisplayPoint } from './coords'

/*
	──────────────────────────────
	        Page slots
	──────────────────────────────
	Where each page sits on the canvas (world space: points, y down; see `coords.ts`). A layout only places
	slots; it never changes a stored annotation. Each slot is the page plus the writing outside it plus *Room
	to write*, and slots never overlap, so a page with notes in its margin pushes its neighbours aside instead
	of being drawn over (design → Pinned to pages, even outside them).

	→ NOTE: rows of pages (spread, grid, row) align their pages' TOP edges, as a book's facing pages do; a
	  column centres pages on one vertical axis, as PDF readers do.
	→ NOTE: a spread's spine is x = 0, the cover of `spread-cover` sits right of it, and the gap is split
	  either side of it, so facing pages line up from row to row whatever writing they carry.
*/

/** How pages are arranged. */
export type LayoutMode = 'column' | 'spread' | 'spread-cover' | 'row' | 'grid'

/** One page as the layout needs it. */
export interface LayoutPage {
	/** Shown width in points (`displaySize`, after `/Rotate` and the view's rotation). */
	w: number
	/** Shown height in points. */
	h: number
	/**
	 * The union of this page's elements that reach outside it, in the page's display space (origin at its
	 * shown top-left, y down); null or missing when nothing does. Inside parts don't matter: only the
	 * union with the page box counts.
	 */
	outside?: DisplayBox | null
}

/** Layout settings. */
export interface LayoutOptions {
	mode: LayoutMode
	/** Space between slots, in points. */
	gap?: number
	/** *Room to write*: an empty margin right of every page, as a share of its shown width (0, 0.5, 1). */
	roomToWrite?: number
	/** Pages per row in `grid` mode. */
	columns?: number
	/**
	 * Only these pages are shown (1-based, in this order), laid out as if the PDF had no others: the rest are
	 * put far off to the right and below, out of sight, and marked `hidden` (an embed's pages edited in
	 * place). All when missing.
	 */
	only?: readonly number[]
}

/** Where one page sits. */
export interface PageSlot {
	/** The page itself, in world space: its display space starts at (`page.x`, `page.y`). */
	page: DisplayBox
	/** The page with its outside writing and room to write: what neighbours keep clear of. */
	extent: DisplayBox
	/** Not one of the pages shown (`LayoutOptions.only`): placed out of sight, and never a new element's page. */
	hidden?: true
}

/**
 * How far right of and below the shown pages the others are put, in points (about 350 m: 100,000 pixels away
 * at the editor's smallest zoom). Below too, so no hidden page shares a row's heights with a shown one: code
 * that gathers a row by height (a fit's width) never takes one in.
 */
export const offstage = 1_000_000

/** The default gap between slots, in points. */
export const defaultGap = 16

/** The default number of pages per row in a grid. */
export const defaultColumns = 3

/** A slot's extent relative to its page's top-left corner: how far it reaches each way. */
interface Reach {
	left: number
	top: number
	right: number
	bottom: number
}

/** How far a page's slot reaches from its top-left corner: page, outside writing, room to write. */
function reachOf(page: LayoutPage, room: number): Reach {
	const reach = { left: 0, top: 0, right: page.w + room * page.w, bottom: page.h }
	const out = page.outside
	if (out && Number.isFinite(out.x) && Number.isFinite(out.y) && out.w >= 0 && out.h >= 0) {
		reach.left = Math.min(reach.left, out.x)
		reach.top = Math.min(reach.top, out.y)
		reach.right = Math.max(reach.right, out.x + out.w)
		reach.bottom = Math.max(reach.bottom, out.y + out.h)
	}
	return reach
}

/** A slot from its page corner and reach. */
const slotAt = (x: number, y: number, page: LayoutPage, reach: Reach): PageSlot => ({
	page: { x, y, w: page.w, h: page.h },
	extent: { x: x + reach.left, y: y + reach.top, w: reach.right - reach.left, h: reach.bottom - reach.top }
})

/** Which pages share each row (indices), for every mode. */
function rowsOf(count: number, mode: LayoutMode, columns: number): number[][] {
	const rows: number[][] = []
	const perRow = mode === 'column' ? 1 : mode === 'row' ? Math.max(count, 1) : mode === 'grid' ? columns : 2
	let i = 0
	// The cover sits alone on its first row.
	if (mode === 'spread-cover' && count) rows.push([i++])
	while (i < count) {
		rows.push(Array.from({ length: Math.min(perRow, count - i) }, (_, k) => i + k))
		i += perRow
	}
	return rows
}

/**
 * The x of each page's top-left corner in a row, by mode: a column centres the page on x = 0, a spread puts
 * the spine at x = 0, a grid centres each slot in shared column cells, a row runs right from x = 0.
 * @param isCoverRow - the first row of `spread-cover`, whose lone page sits right of the spine
 * @param grid - the grid's column edges and widths (grid mode only)
 */
function pageXs(row: number[], reaches: Reach[], pages: LayoutPage[], mode: LayoutMode, gap: number, isCoverRow: boolean, grid: { left: number[]; width: number[] } | null): number[] {
	if (mode === 'column') return row.map((i) => -pages[i].w / 2)
	if (mode === 'spread' || mode === 'spread-cover') {
		// Left page's slot ends gap/2 left of the spine, right page's slot starts gap/2 right of it.
		const xs: number[] = []
		row.forEach((i, k) => {
			const onRight = isCoverRow || k === 1
			xs.push(onRight ? gap / 2 - reaches[i].left : -gap / 2 - reaches[i].right)
		})
		return xs
	}
	if (mode === 'grid' && grid) {
		return row.map((i, k) => {
			const span = reaches[i].right - reaches[i].left
			return grid.left[k] + (grid.width[k] - span) / 2 - reaches[i].left
		})
	}
	const xs: number[] = []
	let cursor = 0
	for (const i of row) {
		xs.push(cursor - reaches[i].left)
		cursor += reaches[i].right - reaches[i].left + gap
	}
	return xs
}

/**
 * Places every page's slot on the canvas.
 * @param pages - in page order (index 0 = page 1), shown sizes in points
 * @returns one slot per page, in the same order; the first row's slots start at y = 0
 * @example layoutPages([{ w: 612, h: 792 }], { mode: 'column' })[0].page // { x: -306, y: 0, w: 612, h: 792 }
 */
export function layoutPages(pages: readonly LayoutPage[], options: LayoutOptions): PageSlot[] {
	const shown = [...new Set(options.only ?? [])].filter((page) => Number.isInteger(page) && page >= 1 && page <= pages.length)
	const everyInOrder = shown.length === pages.length && shown.every((page, i) => page === i + 1)
	if (!shown.length || everyInOrder) return placeSlots(pages, options)

	const slots: PageSlot[] = new Array(pages.length)
	const placed = placeSlots(
		shown.map((page) => pages[page - 1]),
		options
	)
	shown.forEach((page, k) => (slots[page - 1] = placed[k]))

	// The others in a column of their own, far right of and below the shown pages' extents.
	const rest = pages.map((_, i) => i).filter((i) => !slots[i])
	if (!rest.length) return slots
	const aside = placeSlots(
		rest.map((i) => pages[i]),
		{ ...options, mode: 'column' }
	)
	const shownBox = layoutBounds(placed)!
	const asideBox = layoutBounds(aside)!
	const dx = shownBox.x + shownBox.w + offstage - asideBox.x
	const dy = shownBox.y + shownBox.h + offstage - asideBox.y
	rest.forEach((i, k) => {
		const { page, extent } = aside[k]
		slots[i] = { page: { ...page, x: page.x + dx, y: page.y + dy }, extent: { ...extent, x: extent.x + dx, y: extent.y + dy }, hidden: true }
	})
	return slots
}

/** Places every slot of `pages` as `options` lay them out (`only` aside). */
function placeSlots(pages: readonly LayoutPage[], options: LayoutOptions): PageSlot[] {
	const gap = options.gap ?? defaultGap
	const room = Math.max(0, options.roomToWrite ?? 0)
	const columns = Math.max(1, Math.floor(options.columns ?? defaultColumns))
	const list = pages as LayoutPage[]
	const reaches = list.map((page) => reachOf(page, room))
	const rows = rowsOf(list.length, options.mode, columns)
	const grid = options.mode === 'grid' ? gridColumns(rows, reaches, columns, gap) : null

	const slots: PageSlot[] = new Array(list.length)
	let rowTop = 0
	rows.forEach((row, r) => {
		const xs = pageXs(row, reaches, list, options.mode, gap, options.mode === 'spread-cover' && r === 0, grid)
		// Tops of the pages in a row line up; the row starts where its highest-reaching slot starts.
		const reachUp = Math.max(...row.map((i) => -reaches[i].top))
		const pageTop = rowTop + reachUp
		let rowBottom = rowTop
		row.forEach((i, k) => {
			slots[i] = slotAt(xs[k], pageTop, list[i], reaches[i])
			rowBottom = Math.max(rowBottom, pageTop + reaches[i].bottom)
		})
		rowTop = rowBottom + gap
	})
	return slots
}

/** A grid's column edges: each column as wide as its widest slot, the whole grid centred on x = 0. */
function gridColumns(rows: number[][], reaches: Reach[], columns: number, gap: number): { left: number[]; width: number[] } {
	const width = new Array<number>(columns).fill(0)
	for (const row of rows) row.forEach((i, k) => (width[k] = Math.max(width[k], reaches[i].right - reaches[i].left)))
	const total = width.reduce((sum, w) => sum + w, 0) + gap * (columns - 1)
	const left: number[] = []
	let cursor = -total / 2
	for (const w of width) {
		left.push(cursor)
		cursor += w + gap
	}
	return { left, width }
}

/** Distance from a point to a box (0 inside it). */
function distanceTo(box: DisplayBox, p: DisplayPoint): number {
	const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.w))
	const dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.h))
	return Math.hypot(dx, dy)
}

/**
 * The page a point belongs to: the slot whose extent holds it, else the slot nearest to it (ties: the page
 * box nearest, then the earlier page). New elements belong to the page nearest where drawing started.
 * Hidden slots (`LayoutOptions.only`) are never chosen.
 * @returns the slot's index (0 = page 1), or -1 when there are no slots shown
 */
export function nearestPage(slots: readonly PageSlot[], point: DisplayPoint): number {
	let best = -1
	let bestExtent = Infinity
	let bestPage = Infinity
	for (let i = 0; i < slots.length; i++) {
		if (slots[i].hidden) continue
		const toExtent = distanceTo(slots[i].extent, point)
		if (toExtent > bestExtent) continue
		const toPage = distanceTo(slots[i].page, point)
		if (toExtent < bestExtent || toPage < bestPage) {
			best = i
			bestExtent = toExtent
			bestPage = toPage
		}
	}
	return best
}

/** The world box holding every slot, or null when there are none (for fitting the whole document). */
export function layoutBounds(slots: readonly PageSlot[]): DisplayBox | null {
	if (!slots.length) return null
	let left = Infinity
	let top = Infinity
	let right = -Infinity
	let bottom = -Infinity
	for (const { extent } of slots) {
		left = Math.min(left, extent.x)
		top = Math.min(top, extent.y)
		right = Math.max(right, extent.x + extent.w)
		bottom = Math.max(bottom, extent.y + extent.h)
	}
	return { x: left, y: top, w: right - left, h: bottom - top }
}
