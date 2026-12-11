/*
	──────────────────────────────
	  The month's endless scroll
	──────────────────────────────
	The month view is one tall list of equal-height week rows around an ANCHOR week: row `i` is the
	week `i` weeks after the anchor, for i in −SPAN…SPAN. Only the rows on screen (plus one screen
	either side) exist in the page; the rest is empty height. Because every row is in the scroll range
	from the start, nothing is ever "prepended", so scrolling up never jumps.

	→ SPAN is about twenty years each way. Reaching within `REANCHOR_MARGIN` of either end moves the
	  anchor and the scroll position together by the same whole number of rows, which shows nothing.
*/

/** Weeks above and below the anchor that the scroll range holds. */
export const SPAN = 1040

/** How close (in rows) to either end of the range triggers moving the anchor. */
export const REANCHOR_MARGIN = 260

/** The rows to put in the page. */
export interface RowWindow {
	/** First and last row index (relative to the anchor, inclusive). */
	first: number
	last: number
}

/**
 * @description The rows on screen plus `overscan` screens either side.
 * @param scrollTop - the scroller's scroll position
 * @param viewport - the scroller's visible height
 * @param rowHeight - every row's height
 * @param overscan - extra screens to keep above and below (1 = one screen each way)
 */
export function rowWindow(scrollTop: number, viewport: number, rowHeight: number, overscan = 1): RowWindow {
	const top = Math.floor(scrollTop / rowHeight) - SPAN
	const onScreen = Math.max(1, Math.ceil(viewport / rowHeight))
	const extra = Math.ceil(onScreen * overscan)
	return { first: Math.max(-SPAN, top - extra), last: Math.min(SPAN, top + onScreen + extra) }
}

/** The scroll position that puts row `index` at the top. */
export const scrollTopFor = (index: number, rowHeight: number): number => (index + SPAN) * rowHeight

/** The row at the top of the screen, and how far into it the screen starts (0–1). */
export function rowAtTop(scrollTop: number, rowHeight: number): { index: number; fraction: number } {
	const exact = scrollTop / rowHeight
	const whole = Math.floor(exact)
	return { index: whole - SPAN, fraction: exact - whole }
}

/** The full height of the scroll range. */
export const totalHeight = (rowHeight: number): number => (2 * SPAN + 1) * rowHeight

/**
 * @description How many rows to move the anchor by, when the screen nears an end of the range.
 * @param topIndex - the row at the top of the screen
 * @returns rows to add to the anchor (and to subtract from every index); 0 when nothing is needed
 */
export function reanchorBy(topIndex: number): number {
	if (Math.abs(topIndex) <= SPAN - REANCHOR_MARGIN) return 0
	return topIndex
}

/**
 * @description The month most of the screen shows, for the pinned month name.
 * @param rowStarts - the first day of each row on screen, top to bottom
 * @param daysIn - the days of a row (from its first day)
 * @returns `YYYY-MM` of the month with the most days on screen (ties: the earlier)
 */
export function monthInView(rowStarts: readonly string[], daysIn: (rowStart: string) => readonly string[]): string {
	const counts = new Map<string, number>()
	for (const start of rowStarts) for (const day of daysIn(start)) counts.set(day.slice(0, 7), (counts.get(day.slice(0, 7)) ?? 0) + 1)
	let best = ''
	let most = -1
	for (const [month, count] of [...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
		if (count > most) {
			best = month
			most = count
		}
	}
	return best
}
