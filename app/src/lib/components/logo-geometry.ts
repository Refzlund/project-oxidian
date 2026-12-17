/*
	Where the logo's bull sits. AppLogo draws it there, and Settings' header sizes its logo by the bull inside it
	(hero.ts), so both read these numbers rather than each keeping a copy.
*/

/** The bull's own drawing, in its units: its SVGs' viewBox (oxidian-bull*.svg). */
export const BULL_UNITS = { width: 245.885, height: 380.347 } as const

/**
 * Where the app icon (608 × 608) puts the bull (BULL_UNITS at 180.173, 112.598), as shares of the logo's square:
 * the bull stands in the same place alone as on the tile, so the two looks line up.
 */
export const BULL_IN_LOGO = {
	left: 180.173 / 608,
	top: 112.598 / 608,
	width: BULL_UNITS.width / 608,
	height: BULL_UNITS.height / 608
} as const
