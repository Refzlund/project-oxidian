/*
	──────────────────────────────
	   Settings' shrinking header
	──────────────────────────────
	At the top of Settings the bull stands alone and large, "Settings" under it and a caption under that. As
	the page scrolls, the header shrinks into a top bar: the bull small at its left, the title beside it.

	→ KEY: tied to the scroll position, not to a timer: everything moves over the first COLLAPSE px of scroll,
	  so stopping halfway leaves it halfway. The header's bottom edge moves up exactly as the content does
	  until it reaches the bar's height, so the content never jumps.
	→ Every piece is placed by its box's top-left corner and a scale from there (a CSS transform), not by its
	  size: the page hands heroAt's two ends and its curves (CURVES, as CSS easings) to scroll-linked CSS
	  animations, which the webview runs in step with the scroll, and scaling never redraws the bull or
	  re-lays out the title.
	→ The bull and the title land in the bar together. The bull leads, braking softly into place (CURVES.bull);
	  the title rises steadily with the content and slides left a little later (CURVES.titleSlide). Neither
	  ever waits for the other, which the owner found awkward when the bull got there first (0.1.15) and stood
	  still while the title finished. Evenly paced, the two would meet halfway: the bull must clear the title
	  upwards before it can be left of it, and in the bar only 14.5 px separate them.
	  Measured on phones 360–720 px wide with titles 100–125 px: never closer than the 12 px between them at
	  rest; at 320 px with a 130 px title, 8 px. Arriving still moving instead costs that room (at a fifth
	  of its speed: 5 px on phones, 2 px at 320).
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
 * Which stretch of the collapse each fade happens over, as shares of COLLAPSE (everything else moves over all
 * of it). The page's CSS animations take their scroll ranges from here.
 */
export const STAGES = {
	/** The caption fades out. */
	caption: { from: 0, to: 0.5 },
	/** The bar's divider fades in. */
	divider: { from: 0.75, to: 1 }
} as const

/**
 * How each curved move bends away from an even pace, for bend(): positive leads (fast first, then slower),
 * negative lags (slow first, then faster).
 */
export const CURVES = {
	/** The bull: twice the even pace at first, braking to a stop just as it lands. */
	bull: 1,
	/** The title's slide left: half the even pace at first, half again at the end. */
	titleSlide: -0.5
} as const

/**
 * @description How far along a curved move is when the collapse is `p` of the way: p + amount · p · (1 − p),
 * which starts at (1 + amount) times the even pace and ends at (1 − amount) times it.
 * @param amount - −1..1 (CURVES)
 */
export function bend(p: number, amount: number): number {
	return p + amount * p * (1 - p)
}

/**
 * @description bend() as a CSS easing: a cubic Bézier whose x is the even pace (control points at ⅓ and ⅔), so
 * its y is the same quadratic exactly.
 */
export function bendEasing(amount: number): string {
	return `cubic-bezier(${1 / 3}, ${(1 + amount) / 3}, ${2 / 3}, ${(2 + amount) / 3})`
}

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
	const q = bend(p, CURVES.bull)
	const bullScale = lerp(HERO.bull, BAR.bull, q) / HERO.bull
	const logoSize = LOGO_BOX * bullScale
	return {
		logo: {
			x: lerp(width / 2, BAR.bullCentre, q) - BULL_CENTRE * logoSize,
			y: lerp(HERO.bullTop, BAR.bullTop, q) - BULL_IN_LOGO.top * logoSize,
			scale: bullScale
		},
		// Centred at the top, its left edge at the bar's titleLeft at the end.
		title: {
			x: lerp((width - titleWidth) / 2, BAR.titleLeft, bend(p, CURVES.titleSlide)),
			y: lerp(HERO.titleTop, BAR.titleTop, p),
			scale: lerp(1, BAR.title / HERO.title, p)
		},
		caption: { y: lerp(HERO.captionTop, BAR.titleTop, p), opacity: 1 - through(p, STAGES.caption) },
		divider: through(p, STAGES.divider),
		height: lerp(HERO.bottom, BAR.bottom, p)
	}
}

/** @description A piece's place as a CSS transform (with `transform-origin: 0 0`). */
export function heroTransform(placed: Placed): string {
	return `translate(${placed.x}px, ${placed.y}px) scale(${placed.scale})`
}

/**
 * @description The title's place as two transforms, since its slide and its rise run on different curves: the
 * slide left for an outer box, the rise and shrink (from its top-left corner) for the title inside it.
 */
export function titleTransforms(title: Placed): { slide: string; rise: string } {
	return { slide: `translateX(${title.x}px)`, rise: `translateY(${title.y}px) scale(${title.scale})` }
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
