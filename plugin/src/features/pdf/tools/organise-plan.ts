/*
	──────────────────────────────
	     Organising, as a plan
	──────────────────────────────
	The *Organise pages* grid keeps what the person did as the writer's steps (`write/pages.ts`
	`OrganiseStep`), and shows the pages those steps make (`planOrganise`). Nothing is written until
	*Apply*: the same steps then go to `organisePages`, so what the grid showed is what the file gets.

	→ KEY: page numbers in a step count the pages as they are after the steps before it, which is exactly
	  the order the grid shows when the person acts. So every action reads its positions off the grid as
	  it stands and appends one step; *Undo* drops the last step.
	→ NOTE: pure; the grid's state and thumbnails are in `organise-state.svelte.ts`.
	→ GOTCHA: this imports `write/pages.ts`, and so pdf-lib. It is reached only through the organise
	  dialog's `import()`, never from code that runs when Oxidian starts (`register.test.ts` checks).
*/

import type { PageNumber } from '../core/types'
import { planOrganise, organiseMap, type OrganiseStep, type PageMap, type Slot } from '../write/pages'

export type { OrganiseStep, PageMap, Slot }

/**
 * Where moving pages lands when dropped at a place in the grid: the first page at or after that place
 * that isn't itself moving, or the end.
 *
 * @param count - the pages in the grid
 * @param moving - the positions being moved (1-based)
 * @param dropAt - the 1-based position they're dropped before; `count + 1` for after the last page
 * @returns the step's `before`: a position, or null for the end
 */
export function dropTarget(count: number, moving: readonly PageNumber[], dropAt: number): PageNumber | null {
	for (let position = Math.max(1, dropAt); position <= count; position++) if (!moving.includes(position)) return position
	return null
}

/** Whether a move changes nothing: the pages are already together, in that order, right before the target. */
export function moveIsNoOp(count: number, moving: readonly PageNumber[], before: PageNumber | null): boolean {
	const sorted = [...moving].sort((a, b) => a - b)
	if (!sorted.every((p, i) => i === 0 || p === sorted[i - 1] + 1)) return false
	if (moving.some((p, i) => p !== sorted[i])) return false
	const end = sorted[sorted.length - 1]
	return before === null ? end === count : before === end + 1
}

/**
 * Where pages of the PDF as it is on disk are in the grid now (the sidebar's Pages tab shows those numbers):
 * each one's position, ascending; pages the collected changes deleted are left out.
 *
 * @param map - each original page's position in the grid (`organised`'s `map`)
 * @example gridPositions([2, null, 1], [1, 2, 3]) // [1, 2]
 */
export function gridPositions(map: PageMap, pages: readonly PageNumber[]): PageNumber[] {
	const positions = pages.map((page) => map[page - 1]).filter((position): position is PageNumber => position !== null && position !== undefined)
	return [...new Set(positions)].sort((a, b) => a - b)
}

/**
 * Where in the grid pages dropped next to a page of the PDF as it is on disk land (the sidebar's Pages tab shows
 * those numbers): just before or after that page, wherever the collected changes put it. When they deleted it:
 * before the next page on disk still in the grid (else the end), or after the one before it (else the start).
 *
 * @param map - each original page's position in the grid (`organised`'s `map`)
 * @param place - the page on disk, and which side of it
 * @param count - the pages in the grid
 * @returns the 1-based position to drop before (`OrganiseState.move`'s `dropAt`), `count + 1` for the end
 */
export function gridDropAt(map: PageMap, place: { page: PageNumber; after: boolean }, count: number): number {
	const positionOf = (page: number) => map[page - 1] ?? null
	if (!place.after) {
		for (let page = place.page; page <= map.length; page++) {
			const position = positionOf(page)
			if (position !== null) return position
		}
		return count + 1
	}
	for (let page = Math.min(place.page, map.length); page >= 1; page--) {
		const position = positionOf(page)
		if (position !== null) return position + 1
	}
	return 1
}

/** What the grid shows for a list of steps: the pages in order, and each original page's new number. */
export function organised(pageCount: number, steps: readonly OrganiseStep[], insertedCounts: Record<number, number> = {}): { slots: Slot[]; map: PageMap } {
	const slots = planOrganise(pageCount, [...steps], insertedCounts)
	return { slots, map: organiseMap(pageCount, slots) }
}

/** A sentence for what the steps do, for the *Apply* button's confirmation: `3 pages deleted, 1 added`. */
export function describeChange(pageCount: number, slots: readonly Slot[], map: PageMap): string {
	const deleted = map.filter((page) => page === null).length
	const added = slots.filter((slot) => slot.kind !== 'original' || slot.copy).length
	const turned = slots.filter((slot) => (slot.turn ?? 0) % 360 !== 0).length
	// Moved: the pages that stayed are no longer in their old order.
	const kept = map.filter((page): page is number => page !== null)
	const moved = kept.some((page, i) => i > 0 && page < kept[i - 1])
	const parts: string[] = []
	const pages = (n: number) => `${n} ${n === 1 ? 'page' : 'pages'}`
	if (deleted) parts.push(`${pages(deleted)} deleted`)
	if (added) parts.push(`${pages(added)} added`)
	if (turned) parts.push(`${pages(turned)} turned`)
	if (moved) parts.push('pages moved')
	if (!parts.length) return 'No changes'
	const sentence = parts.join(', ')
	return `${sentence[0].toUpperCase()}${sentence.slice(1)} (${pages(pageCount)} → ${slots.length})`
}
