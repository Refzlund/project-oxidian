/*
	──────────────────────────────
	    The page list's window
	──────────────────────────────
	The Pages tab draws only the rows near the scroll position, so a 1000-page PDF costs a dozen rows of DOM.
	Rows differ in height (a landscape page is shorter than a portrait one), so their tops are a running sum,
	and the rows on screen are found by binary search over it.

	→ NOTE: `offsets` has one more entry than there are rows: `offsets[i]` is row i's top and the last entry
	  is the whole list's height, so a row's height is always `offsets[i + 1] - offsets[i]`.
*/

/** Which rows to draw: `from` up to, not including, `to` (0-based row indexes). */
export interface RowRange {
	/** The first row drawn. */
	from: number
	/** One past the last row drawn. */
	to: number
}

/**
 * The tops of `count` rows laid one after another, and the total height as the last entry.
 * @param heightOf - a row's height in CSS pixels, by its 0-based index; never negative
 * @example rowOffsets(3, () => 10) // Float64Array [0, 10, 20, 30]
 */
export function rowOffsets(count: number, heightOf: (index: number) => number): Float64Array {
	const offsets = new Float64Array(count + 1)
	for (let i = 0; i < count; i++) offsets[i + 1] = offsets[i] + Math.max(0, heightOf(i))
	return offsets
}

/**
 * The row at a height: the last row whose top is at or above `y` (clamped to the list).
 * @returns 0 for an empty list
 */
export function rowAt(offsets: Float64Array, y: number): number {
	const count = offsets.length - 1
	if (count <= 0) return 0
	let low = 0
	let high = count - 1
	while (low < high) {
		const mid = (low + high + 1) >> 1
		if (offsets[mid] <= y) low = mid
		else high = mid - 1
	}
	return low
}

/**
 * The rows to draw for a viewport: those it shows, plus `overscan` more on each side so a quick scroll
 * doesn't show blank space before the next frame draws them.
 * @param scrollTop - the scroller's scroll position, in CSS pixels
 * @param viewport - the scroller's visible height
 * @param overscan - extra rows above and below
 */
export function visibleRows(offsets: Float64Array, scrollTop: number, viewport: number, overscan = 3): RowRange {
	const count = offsets.length - 1
	if (count <= 0) return { from: 0, to: 0 }
	const first = rowAt(offsets, scrollTop)
	// (The bottom edge itself belongs to the next row, which isn't on screen yet.)
	const last = rowAt(offsets, Math.max(scrollTop, scrollTop + viewport - 0.5))
	return { from: Math.max(0, first - overscan), to: Math.min(count, last + 1 + overscan) }
}

/**
 * Where to scroll so a row is wholly in view, moving as little as possible.
 * @param margin - room to leave between the row and the viewport's edge, so its outline isn't cut off
 * @returns the new scroll position, or null when the row is already in view
 */
export function scrollToReveal(offsets: Float64Array, index: number, scrollTop: number, viewport: number, margin = 0): number | null {
	const count = offsets.length - 1
	if (index < 0 || index >= count) return null
	const top = offsets[index] - margin
	const bottom = offsets[index + 1] + margin
	if (top < scrollTop) return Math.max(0, top)
	// A row taller than the viewport shows its top.
	if (bottom > scrollTop + viewport) return Math.max(0, Math.min(top, bottom - viewport))
	return null
}

/**
 * The width to draw thumbnails at for a column `cssWidth` wide: rounded up to a step, so dragging the
 * sidebar's edge redraws a thumbnail every `step` pixels rather than on every pixel. The canvas is shown
 * scaled to the column meanwhile.
 */
export function renderWidth(cssWidth: number, step = 48): number {
	return Math.max(step, Math.ceil(cssWidth / step) * step)
}
