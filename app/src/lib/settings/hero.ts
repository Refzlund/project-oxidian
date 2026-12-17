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
	→ The sizes are the BULL's own (its horns' tips to its base), as the owner marked them on the phone
	  (2026-12-17): at the top it reaches down to just above the title, in the bar it nearly fills its height.
	  AppLogo draws the bull where the app icon puts it inside a square, so heroAt turns the bull's place into
	  that square's (BULL_IN_LOGO, which AppLogo reads too).
*/

import { BULL_IN_LOGO, BULL_UNITS } from '#lib/components/logo-geometry.ts'

/** The header at the top of the page, px from the top of the app's screen (under the status bar). */
export const HERO = { bullTop: 28, bull: 144, titleTop: 184, title: 28, captionTop: 222, bottom: 256 } as const

/** The collapsed top bar; the bull's left/right centre is `bullCentre` px from the left. */
export const BAR = { bullTop: 6, bull: 48, bullCentre: 36, titleTop: 17, title: 20, titleLeft: 66, bottom: 60 } as const

/** The bull's left/right centre inside the logo's square, as a share of it. */
const BULL_CENTRE = BULL_IN_LOGO.left + BULL_IN_LOGO.width / 2

/** How far the page scrolls while the header collapses. */
export const COLLAPSE = HERO.bottom - BAR.bottom

/** Where everything in the header is at one point of the scroll, px. */
export interface HeroLayout {
	/** The logo's square box (the bull itself takes BULL_IN_LOGO of it). */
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
	const bull = lerp(HERO.bull, BAR.bull, q)
	const size = bull / BULL_IN_LOGO.height
	return {
		logo: {
			left: lerp(width / 2, BAR.bullCentre, q) - BULL_CENTRE * size,
			top: lerp(HERO.bullTop, BAR.bullTop, q) - BULL_IN_LOGO.top * size,
			size
		},
		title: { centre: lerp(width / 2, BAR.titleLeft + titleWidth / 2, p), top: lerp(HERO.titleTop, BAR.titleTop, p), size: lerp(HERO.title, BAR.title, p) },
		caption: { top: lerp(HERO.captionTop, BAR.titleTop, p), opacity: Math.max(0, 1 - p * 2) },
		divider: Math.max(0, (p - 0.75) * 4),
		height: lerp(HERO.bottom, BAR.bottom, p)
	}
}

/** @description The bull's own box inside a logo square (top, bottom, left, right), px: what the eye sees as the logo. */
export function bullBox(logo: HeroLayout['logo']): { top: number; bottom: number; left: number; right: number } {
	const top = logo.top + BULL_IN_LOGO.top * logo.size
	const height = BULL_IN_LOGO.height * logo.size
	const centre = logo.left + BULL_CENTRE * logo.size
	const width = (height * BULL_UNITS.width) / BULL_UNITS.height
	return { top, bottom: top + height, left: centre - width / 2, right: centre + width / 2 }
}
