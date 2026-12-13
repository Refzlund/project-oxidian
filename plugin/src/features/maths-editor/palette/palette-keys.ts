/*
	Moving between the palette's items with the arrow keys, by where they stand on screen: tiles wrap in rows
	of any length and functions are rows of their own, so the item above or below is the one nearest in the
	next row, not a fixed count away. Pure: the popover (`palette-state.svelte.ts`) measures and focuses.
*/

/** Where an item stands: its box's left and top edges, in pixels. */
export interface ItemPlace {
	left: number
	top: number
}

/** Rows closer than this many pixels count as one (tiles of different heights centred in a row). */
const sameRow = 4

/**
 * @description The item an arrow key moves to: Left and Right the one before or after, Up and Down the
 * nearest one (by its left edge) in the row above or below, Home and End the first and the last.
 * @param places - every item shown, in order
 * @param from - the focused item's index
 * @param key - the key (`ArrowDown`, …)
 * @returns the index to move to; -1 for Up from the top row (the search above it); null to stay (no such
 *   item, or a key that moves nothing)
 */
export function arrowTarget(places: readonly ItemPlace[], from: number, key: string): number | null {
	if (key === 'Home') return places.length ? 0 : null
	if (key === 'End') return places.length ? places.length - 1 : null
	if (key === 'ArrowRight') return from + 1 < places.length ? from + 1 : null
	if (key === 'ArrowLeft') return from > 0 ? from - 1 : null
	if (key !== 'ArrowDown' && key !== 'ArrowUp') return null

	const here = places[from]
	const down = key === 'ArrowDown'
	const beyond = places.map((place, index) => ({ place, index })).filter(({ place }) => (down ? place.top > here.top + sameRow : place.top < here.top - sameRow))
	if (beyond.length === 0) return down ? null : -1

	// The next row: the nearest top beyond this one, and every item standing in it.
	const rowTop = down ? Math.min(...beyond.map(({ place }) => place.top)) : Math.max(...beyond.map(({ place }) => place.top))
	const row = beyond.filter(({ place }) => Math.abs(place.top - rowTop) <= sameRow)
	return row.reduce((best, candidate) => (Math.abs(candidate.place.left - here.left) < Math.abs(best.place.left - here.left) ? candidate : best)).index
}
