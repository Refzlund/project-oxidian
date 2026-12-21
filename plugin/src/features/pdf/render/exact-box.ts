/*
	──────────────────────────────
	   Boxes that aren't rounded
	──────────────────────────────
	Where a box is put on a zoomed page: pages' canvases, highlights, cleared areas, find's matches, redaction
	marks. The browser moves a box laid out at `left: 100.5px; width: 49.9px` to whole CSS pixels before the
	world's scale, so to whole points: at 600% its edges were up to 4 px off, and a cleared area left half a point
	of what it covers showing. So a box is laid out at whole points and scaled to its exact size: there is nothing
	to round, and the scale is so near 1 that outlines, corners and hatching look as they did.

	→ GOTCHA: a `transform` that only moves isn't enough: the width and height are rounded too.
	→ KEY: a canvas's box is in points, never its pixels. The page's look is an SVG filter on the canvas, and Safari
	  sizes a filter's memory by the box as laid out, whatever it's scaled to afterwards.
*/

/** A rectangle on a page (points, y down). */
export interface ExactBox {
	x: number
	y: number
	w: number
	h: number
}

/** One side: whole points to lay out, and the scale that makes them its length (an empty side stays empty). */
const side = (length: number) => {
	const whole = length > 0 ? Math.max(1, Math.round(length)) : 0
	return { whole, scale: whole ? length / whole : 1 }
}

/** The inline styles that put an absolutely placed element exactly at `box` in its parent. */
export function exactBox({ x, y, w, h }: ExactBox): { left: string; top: string; width: string; height: string; transformOrigin: string; transform: string } {
	const across = side(w)
	const down = side(h)
	return {
		left: '0px',
		top: '0px',
		width: `${across.whole}px`,
		height: `${down.whole}px`,
		transformOrigin: '0 0',
		transform: `translate(${x}px, ${y}px) scale(${across.scale}, ${down.scale})`
	}
}

/** Puts an absolutely placed element exactly at a box in its parent (it takes over its `transform`); returns it. */
export function placeExactly<T extends HTMLElement>(el: T, box: ExactBox): T {
	Object.assign(el.style, exactBox(box))
	return el
}

/**
 * What of a page a canvas shows: its own pixels, exactly, at the scale it was drawn at (a page's size at a zoom isn't
 * whole pixels, a canvas is, and stretching one to the other shifted the page's foot).
 * @param tile - where the canvas starts on the page (pixels); null for the page's corner
 * @param scale - pixels a point it was drawn at
 */
export const canvasBox = (canvas: { width: number; height: number }, tile: { x: number; y: number } | null, scale: number): ExactBox => ({
	x: (tile?.x ?? 0) / scale,
	y: (tile?.y ?? 0) / scale,
	w: canvas.width / scale,
	h: canvas.height / scale
})
