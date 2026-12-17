/*
	──────────────────────────────
	   Settings' shrinking header
	──────────────────────────────
	At the top of Settings the bull stands alone and large, "Settings" under it and a caption under that. As
	the page scrolls, the header shrinks into a top bar: the bull small at its left, the title beside it.

	→ KEY: tied to the scroll position, not to a timer: everything is a straight-line interpolation over a
	  stretch of the first COLLAPSE px of scroll (STAGES), so stopping halfway leaves it halfway, and each piece
	  moves at a steady pace under the finger. The header's bottom edge moves up exactly as the content does
	  until it reaches the bar's height, so the content never jumps.
	→ Every piece is placed by its box's top-left corner and a scale from there (a CSS transform), not by its
	  size: the page hands heroAt's two ends to scroll-linked CSS animations, which the webview runs in step
	  with the scroll, and scaling never redraws the bull or re-lays out the title.
	→ The bull makes its whole trip over the first 70% of the collapse, then waits in the bar while the title
	  finishes. Over the whole collapse the bull and the title can't both move evenly: the bull must clear the
	  title upwards before it can be left of it, and an evenly rising title catches it halfway. At 70% the
	  two are never closer than the 12 px between them at rest (75% would bring them within 6 px).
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

/** How far the page scrolls while the header collapses. */
export const COLLAPSE = HERO.bottom - BAR.bottom

/** The logo's square at full size, px: the page lays it out this big and scales it down. */
export const LOGO_BOX = HERO.bull / BULL_IN_LOGO.height

/**
 * Which stretch of the collapse each change happens over, as shares of COLLAPSE (the title, the caption's
 * rise and the header's edge take all of it). The page's CSS animations take their scroll ranges from here.
 */
export const STAGES = {
	/** The bull's trip into the bar. */
	bull: { from: 0, to: 0.7 },
	/** The caption fades out. */
	caption: { from: 0, to: 0.5 },
	/** The bar's divider fades in. */
	divider: { from: 0.75, to: 1 }
} as const

/** The bull's left/right centre inside the logo's square, as a share of it. */
const BULL_CENTRE = BULL_IN_LOGO.left + BULL_IN_LOGO.width / 2

/** Where a piece of the header is: its box's top-left corner, px, and how much it is scaled from that corner. */
export interface Placed {
	x: number
	y: number
	scale: number
}

/** Where everything in the header is at one point of the scroll. */
export interface HeroLayout {
	/** The logo's square, LOGO_BOX px at scale 1 (the bull takes BULL_IN_LOGO of it). */
	logo: Placed
	/** The title, set at HERO.title px (scale 1). */
	title: Placed
	caption: { y: number; opacity: number }
	/** The bar's bottom divider, 0..1. */
	divider: number
	/** The header's height: where the content starts to show under it. */
	height: number
}

const lerp = (a: number, b: number, p: number) => a + (b - a) * p

/** @description How far through a stage the collapse is, 0..1. */
const through = (p: number, stage: { from: number; to: number }) => Math.min(1, Math.max(0, (p - stage.from) / (stage.to - stage.from)))

/**
 * @description The header at a scroll position.
 * @param scrolled - how far the page has scrolled, px (anything past COLLAPSE is the bar)
 * @param width - the header's width, px
 * @param titleWidth - the title's width at its full size (HERO.title), px: a transform doesn't change it
 */
export function heroAt(scrolled: number, width: number, titleWidth: number): HeroLayout {
	const p = Math.min(1, Math.max(0, scrolled / COLLAPSE))
	const q = through(p, STAGES.bull)
	const bullScale = lerp(HERO.bull, BAR.bull, q) / HERO.bull
	const logoSize = LOGO_BOX * bullScale
	return {
		logo: {
			x: lerp(width / 2, BAR.bullCentre, q) - BULL_CENTRE * logoSize,
			y: lerp(HERO.bullTop, BAR.bullTop, q) - BULL_IN_LOGO.top * logoSize,
			scale: bullScale
		},
		// Centred at the top, its left edge at the bar's titleLeft at the end.
		title: { x: lerp((width - titleWidth) / 2, BAR.titleLeft, p), y: lerp(HERO.titleTop, BAR.titleTop, p), scale: lerp(1, BAR.title / HERO.title, p) },
		caption: { y: lerp(HERO.captionTop, BAR.titleTop, p), opacity: 1 - through(p, STAGES.caption) },
		divider: through(p, STAGES.divider),
		height: lerp(HERO.bottom, BAR.bottom, p)
	}
}

/** @description A piece's place as a CSS transform (with `transform-origin: 0 0`). */
export function heroTransform(placed: Placed): string {
	return `translate(${placed.x}px, ${placed.y}px) scale(${placed.scale})`
}

/** @description The bull's own box inside the logo's square (top, bottom, left, right), px: what the eye sees as the logo. */
export function bullBox(logo: Placed): { top: number; bottom: number; left: number; right: number } {
	const size = LOGO_BOX * logo.scale
	const top = logo.y + BULL_IN_LOGO.top * size
	const height = BULL_IN_LOGO.height * size
	const centre = logo.x + BULL_CENTRE * size
	const width = (height * BULL_UNITS.width) / BULL_UNITS.height
	return { top, bottom: top + height, left: centre - width / 2, right: centre + width / 2 }
}
