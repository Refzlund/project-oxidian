/** A rectangle in the pop-up's container's pixels: left, top, right and bottom edges. */
export interface Edges {
	left: number
	top: number
	right: number
	bottom: number
}

/** Room kept between the pop-up and what it points at, and from the container's edges (pixels). */
export const gap = 8

/**
 * Where the selection pop-up goes: centred over what it points at (a selection, a highlight), above it when it
 * fits there and below otherwise, and always inside the container.
 * @param anchor - what it points at, in the container's pixels
 * @param size - the pop-up's own size
 * @param bounds - the container's size
 * @returns its top-left corner, and whether it went below
 */
export function placePopup(anchor: Edges, size: { w: number; h: number }, bounds: { w: number; h: number }): { x: number; y: number; below: boolean } {
	const centre = (anchor.left + anchor.right) / 2
	const x = Math.min(Math.max(gap, centre - size.w / 2), Math.max(gap, bounds.w - size.w - gap))
	const above = anchor.top - gap - size.h
	const below = above < gap
	const y = below ? Math.min(anchor.bottom + gap, Math.max(gap, bounds.h - size.h - gap)) : above
	return { x, y, below }
}
