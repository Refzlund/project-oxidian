/*
	──────────────────────────────
	   Surfaces that scroll by a camera
	──────────────────────────────
	A place that isn't a scrolling element but moves a view of its own (a PDF's pages under the drawing editor)
	registers here, and the middle button works on it as a reader expects: a drag pans it, a click turns
	auto-scroll on until the next click, and a press held still auto-scrolls while it's held (`controller.ts`).

	→ KEY: the auto-scroll controller hears the press first (in the window's capture phase), so a surface's
	  middle press reaches nothing under it: not the text layer that would start a selection, nor the canvas
	  that would start a pan of its own.
	→ NOTE: a drag pans whether or not auto-scroll is turned on in the settings; only the click and the hold
	  wait on that setting.
*/

/** A place moved by a camera rather than by scrolling an element (`registerScrollSurface`). */
export interface ScrollSurface {
	/**
	 * Whether a middle press is the surface's to handle: false for its own chrome (buttons, fields, links) and
	 * for presses it leaves to the element under them (Alt with the middle button zooms the drawing canvas).
	 */
	takes(e: MouseEvent): boolean
	/** The directions there is anything to scroll in now: the auto-scroll mark shows arrows for these. */
	axes(): { x: boolean; y: boolean }
	/**
	 * Moves the view by screen pixels, as scrolling an element by them would: positive `dy` shows what's further
	 * down (the content moves up), positive `dx` what's further right.
	 */
	scrollBy(dx: number, dy: number): void
}

/** The surfaces registered now, by their element. */
const surfaces = new WeakMap<Element, ScrollSurface>()

/**
 * Makes `el` (and everything inside it) a surface the middle button pans and auto-scrolls.
 * @returns a function that takes it back
 */
export function registerScrollSurface(el: Element, surface: ScrollSurface): () => void {
	surfaces.set(el, surface)
	return () => {
		if (surfaces.get(el) === surface) surfaces.delete(el)
	}
}

/** The nearest surface at or around `target`, with its element; null when it's in none. */
export function surfaceAt(target: Element): { el: Element; surface: ScrollSurface } | null {
	for (let el: Element | null = target; el; el = el.parentElement) {
		const surface = surfaces.get(el)
		if (surface) return { el, surface }
	}
	return null
}
