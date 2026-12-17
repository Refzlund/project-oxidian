/*
	──────────────────────────────
	   Settings' shrinking header
	──────────────────────────────
	At the top of Settings the bull stands alone and large, "Settings" under it and a caption under that. As
	the page scrolls, the header shrinks into a top bar: the bull small at its left, the title beside it.

	→ KEY: tied to the scroll position, not to a timer: everything is an interpolation over the first
	  COLLAPSE px of scroll, so stopping halfway leaves it halfway. The header's bottom edge moves up exactly
	  as the content does until it reaches the bar's height, so the content never jumps.
	→ The logo eases out (q = 1 − (1 − p)²) while the title moves linearly, so the rising title never
	  touches the shrinking logo. The caption fades over the first half; the bar's divider fades in over the
	  last quarter.
*/

/** The header at the top of the page, px from the top of the app's screen (under the status bar). */
export const HERO = { logoTop: 24, logo: 148, titleTop: 184, title: 28, captionTop: 222, bottom: 256 } as const

/** The collapsed top bar. */
export const BAR = { logoTop: 4, logo: 52, logoLeft: 10, titleTop: 17, title: 20, titleLeft: 66, bottom: 60 } as const

/** How far the page scrolls while the header collapses. */
export const COLLAPSE = HERO.bottom - BAR.bottom

/** Where everything in the header is at one point of the scroll, px. */
export interface HeroLayout {
	/** The logo's square box. */
	logo: { left: number; top: number; size: number }
	/** The title: the centre of its line, its top and its font size. */
	title: { centre: number; top: number; size: number }
	caption: { top: number; opacity: number }
	/** The bar's bottom divider, 0..1. */
	divider: number
	/** The header's height: where the content starts to show under it. */
	height: number
}

const lerp = (a: number, b: number, p: number) => a + (b - a) * p

/**
 * @description The header at a scroll position.
 * @param scrolled - how far the page has scrolled, px (anything past COLLAPSE is the bar)
 * @param width - the header's width, px
 * @param titleWidth - the title's width at the bar's font size (BAR.title), px: where its centre ends up
 */
export function heroAt(scrolled: number, width: number, titleWidth: number): HeroLayout {
	const p = Math.min(1, Math.max(0, scrolled / COLLAPSE))
	const q = 1 - (1 - p) ** 2
	return {
		logo: { left: lerp((width - HERO.logo) / 2, BAR.logoLeft, q), top: lerp(HERO.logoTop, BAR.logoTop, q), size: lerp(HERO.logo, BAR.logo, q) },
		title: { centre: lerp(width / 2, BAR.titleLeft + titleWidth / 2, p), top: lerp(HERO.titleTop, BAR.titleTop, p), size: lerp(HERO.title, BAR.title, p) },
		caption: { top: lerp(HERO.captionTop, BAR.titleTop, p), opacity: Math.max(0, 1 - p * 2) },
		divider: Math.max(0, (p - 0.75) * 4),
		height: lerp(HERO.bottom, BAR.bottom, p)
	}
}
