/*
	──────────────────────────────
	  Moving pages in the Pages tab
	──────────────────────────────
	Which pages a drag (or Alt+Up/Down) in the Pages tab moves, and the page they go next to, as page numbers of
	the PDF the tab shows. What moves them is registered (`registry.svelte.ts` `PageMover`): organising collects
	it into the *Organise pages* grid, where *Apply* or *Save as new PDF* writes it (design → The sidebar, Pages).

	→ KEY: a place is a page and a side (before or after it), never a slot: changes collected but not applied yet
	  may have put that page elsewhere in the grid, and the pages go beside it there.
	→ NOTE: pure; `PagesTab.svelte` wires it to the rows.
*/

import type { PagePlace } from './registry.svelte'
import type { PageSelection } from './selection'

/** The pages a drag of `page` moves: the selection when the page is in it, else that page alone; sorted. */
export function movedPages(selection: PageSelection, page: number): number[] {
	return selection.pages.includes(page) ? [...selection.pages].sort((a, b) => a - b) : [page]
}

/**
 * The pages a drop moves, from the rows its own data carries (`list-drag.ts` `droppedRows`): this PDF's page
 * numbers, sorted, each once.
 * @param rows - undefined when the drop isn't a drag of this list's pages: then none
 * @param count - the PDF's pages
 */
export function droppedPages(rows: readonly unknown[] | undefined, count: number): number[] {
	const pages = (rows ?? []).filter((row): row is number => Number.isInteger(row) && (row as number) >= 1 && (row as number) <= count)
	return [...new Set(pages)].sort((a, b) => a - b)
}

/**
 * Where Alt+Up (-1) or Alt+Down (+1) moves pages: before the page above the first, or after the page below the
 * last, as the organise grid's own keys move them.
 *
 * @param pages - sorted
 * @returns undefined when they can't go further that way
 */
export function nudgePlace(pages: readonly number[], by: -1 | 1, count: number): PagePlace | undefined {
	if (by < 0) return pages[0] > 1 ? { page: pages[0] - 1, after: false } : undefined
	const last = pages[pages.length - 1]
	return last < count ? { page: last + 1, after: true } : undefined
}
