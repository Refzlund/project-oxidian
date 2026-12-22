/*
	──────────────────────────────
	   Boxes that aren't rounded
	──────────────────────────────
	Where a box is put on a zoomed page: pages' canvases, highlights, cleared areas, find's matches, redaction
	marks. The browser moves a box laid out at `left: 100.5px; width: 49.9px` to whole pixels before the world's
	scale, so to about whole points: at 600% its edges were up to 4 px off, and a cleared area left half a point of
	what it covers showing. So a box is laid out at a size with nothing to round and scaled to its exact one, by so
	near 1 that outlines, corners and hatching look as they did.

	→ GOTCHA: the pixels it rounds to are the SCREEN's, not CSS ones. On a screen at 125% (or in Obsidian at 110%) a
	  whole number of points isn't whole pixels: laid out so, tiles at 440% were 1.8 px off their marks. So a box is
	  laid out for the ratio it's on, and again when that changes (`watchRatio`).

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

/** One side: the length to lay out, whole on a screen of `ratio` pixels to one, and the scale that makes it exact (an empty side stays empty). */
const side = (length: number, ratio: number) => {
	const whole = length > 0 ? Math.max(1, Math.round(length * ratio)) / ratio : 0
	return { whole, scale: whole ? length / whole : 1 }
}

/**
 * The inline styles that put an absolutely placed element exactly at `box` in its parent.
 * @param ratio - the window's `devicePixelRatio`
 */
export function exactBox({ x, y, w, h }: ExactBox, ratio: number): { left: string; top: string; width: string; height: string; transformOrigin: string; transform: string } {
	const across = side(w, ratio)
	const down = side(h, ratio)
	return {
		left: '0px',
		top: '0px',
		width: `${across.whole}px`,
		height: `${down.whole}px`,
		transformOrigin: '0 0',
		transform: `translate(${x}px, ${y}px) scale(${across.scale}, ${down.scale})`
	}
}

/** Marks an element placed exactly, so it's found when the screen's ratio changes; and the box each was given. */
const placedMark = 'data-exact-box'
const boxes = new WeakMap<Element, ExactBox>()

/** Puts an absolutely placed element exactly at a box in its parent (it takes over its `transform`); returns it. */
export function placeExactly<T extends HTMLElement>(el: T, box: ExactBox): T {
	const view = el.ownerDocument.defaultView
	boxes.set(el, box)
	el.setAttribute(placedMark, '')
	Object.assign(el.style, exactBox(box, view?.devicePixelRatio || 1))
	if (view) watchRatio(view)
	return el
}

/** The windows whose ratio is being watched. */
const watched = new WeakSet<Window>()

/**
 * Places a window's boxes again each time its ratio changes: Obsidian's own zoom, a window dragged to another screen.
 * Kept here, not by who placed them, so none is forgotten (the pages, their marks, moved parts, embeds). It ends by
 * itself: a change that finds no boxes left (their views closed, Oxidian turned off) listens for no other.
 */
function watchRatio(view: Window): void {
	if (watched.has(view) || !view.matchMedia) return
	watched.add(view)
	const placeAgain = (): number => {
		const placed = view.document.querySelectorAll<HTMLElement>(`[${placedMark}]`)
		for (const el of placed) {
			const box = boxes.get(el)
			if (box) Object.assign(el.style, exactBox(box, view.devicePixelRatio || 1))
		}
		return placed.length
	}
	const listen = () => view.matchMedia(`(resolution: ${view.devicePixelRatio}dppx)`).addEventListener('change', changed, { once: true })
	const changed = () => {
		if (placeAgain()) listen()
		else watched.delete(view)
	}
	listen()
	// (A tab moved to a window of its own brings boxes placed for the window it left.)
	placeAgain()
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
