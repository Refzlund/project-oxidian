import { actsOnMiddleClickItself } from '../../auto-scroll/scroll'
import type { ScrollSurface } from '../../auto-scroll/surfaces'
import type { CameraNav } from './camera-nav'
import { wheelMove, type WheelGlide, type WheelReading } from './wheel-scroll'

/*
	──────────────────────────────
	   The wheel and the middle button
	──────────────────────────────
	What the PDF view gives the editor and auto-scroll so its pages scroll as a reader's do: the wheel, handed
	over by the editor (`DrawingHost.scrollWheel`), and the middle button, a surface of auto-scroll's
	(`registerScrollSurface`): a drag pans, over the text layer too, and a click or a hold auto-scrolls.

	→ KEY: `pdf-view.ts` connects both; `reader-input.test.ts` grades them and that connection.
*/

/**
 * The editor's own chrome over the pages, which a middle press leaves alone besides what a middle click acts
 * on everywhere (auto-scroll's `actsOnMiddleClickItself`, so the two lists can't drift apart): its bars and
 * corners, the find bar, the selection pop-up, and text being typed.
 */
const editorChrome = '[contenteditable], [role="toolbar"], .oxidian-drawing-corner, .oxidian-drawing-toolbar, .oxidian-format-bar, .oxidian-pdf-find, .oxidian-pdf-popup'

/**
 * The PDF view's surface for auto-scroll's middle button (`surfaces.ts`).
 * @param nav - scrolls the view (`scrollBy`, which also stops a glide of the wheel) and says which ways it can
 * @param opened - whether a PDF is shown: before one is, the editor keeps its own middle button
 */
export function pdfScrollSurface(nav: Pick<CameraNav, 'scrollAxes' | 'scrollBy'>, opened: () => boolean): ScrollSurface {
	return {
		takes: (e) => {
			const target = e.target as Element | null
			// (Alt and the middle button zoom the canvas: its own.)
			if (e.altKey || !opened() || typeof target?.closest !== 'function') return false
			return !actsOnMiddleClickItself(target) && !target.closest(editorChrome)
		},
		axes: () => nav.scrollAxes(),
		scrollBy: (dx, dy) => nav.scrollBy(dx, dy)
	}
}

/** What the wheel needs from the view (`pdfWheelScroll`). */
export interface WheelScrollHost {
	/** How far one notch scrolls, in screen pixels (`pdf.wheelStep`). */
	step(): number
	/** The view's size, for a wheel that counts pages. */
	view(): { width: number; height: number }
	/** Whether notches can be told apart in pixel events (`wheelMove`; not on macOS, iPhone or iPad). */
	readsNotches: boolean
	/** The system asks for less motion: a notch moves at once. */
	reducedMotion(): boolean
	/** Glides notches. */
	glide: Pick<WheelGlide, 'add'>
	/** Moves the view at once (a touchpad's movement). */
	scrollBy(dx: number, dy: number): void
}

/**
 * The wheel as the PDF view scrolls by it (`DrawingHost.scrollWheel`): a notch glides the step set, a touchpad's
 * movement moves the view at once.
 * @returns the editor's hook; it always takes the wheel (true)
 */
export function pdfWheelScroll(host: WheelScrollHost): (e: WheelEvent) => boolean {
	return (e) => {
		const { dx, dy, notched } = wheelMove(e as WheelEvent & WheelReading, host.step(), host.view(), host.readsNotches)
		if (notched && !host.reducedMotion()) host.glide.add(dx, dy)
		else host.scrollBy(dx, dy)
		return true
	}
}
