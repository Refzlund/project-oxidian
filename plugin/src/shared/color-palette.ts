/*
	──────────────────────────────
	     The person's own colours
	──────────────────────────────
	"My Palette" in the colour pickers (`color-tabs.ts`): colours the person added (with the system's colour
	picker, the screen's pipette, or as the colour they had), kept in the plugin's settings (`colors.palette`),
	so every device of theirs has them. Each is a `#rrggbb` or a theme colour's name (`red`, `accent`: the
	drawings' kept colours, before My Palette, could be either), in the order added, once.

	→ KEY: a palette colour is stored as `paletteColorOf` gives it (a hex code long and in lower case,
	  `#ff8800` and never `#F80`), so a colour already there is found by plain comparison and never added twice.
*/

import { fullHex, isColor, parseColor } from './colors'

/** Most colours a palette keeps (five rows of the picker); adding more is refused, the colour still applied. */
export const maxPaletteColors = 30

/**
 * @description A colour as a palette keeps it: a hex code made long and lower case, a theme colour's name as
 *   it is.
 * @param value - a colour value
 * @returns undefined for what a palette can't hold: `none`, a colour with an opacity (`red/50`; the opacity is
 *   the picker's, never the palette's), or anything not a colour
 * @example paletteColorOf('#F80') // '#ff8800'
 */
export function paletteColorOf(value: string): string | undefined {
	const { base } = parseColor(value)
	if (base !== value || base === 'none' || !isColor(base)) return undefined
	return fullHex(base) ?? base
}

/**
 * @description The palette a settings value holds: its entries a palette can hold (`paletteColorOf`), each
 *   once, in order, at most `maxPaletteColors`. Anything else (a hand-edited data.json, a newer version's
 *   entries) is left out rather than trusted.
 * @param value - `colors.palette` as read from data.json (or lists joined to it, `settings.ts`)
 */
export function savedPaletteOf(value: unknown): string[] {
	if (!Array.isArray(value)) return []
	const colors = value.map((entry) => (typeof entry === 'string' ? paletteColorOf(entry) : undefined)).filter((color): color is string => !!color)
	return [...new Set(colors)].slice(0, maxPaletteColors)
}

/**
 * @description Whether a palette holds a colour, however its hex code is spelt.
 * @param color - a colour without its opacity
 */
export function paletteHas(palette: readonly string[], color: string): boolean {
	const kept = paletteColorOf(color)
	return !!kept && palette.includes(kept)
}

/**
 * @description A palette with a colour added at its end.
 * @param color - a hex code or a theme colour's name; anything else leaves the palette as it is
 * @returns a new palette; the same colours when it was there already or the palette is full
 */
export function withPaletteColor(palette: readonly string[], color: string): string[] {
	const kept = paletteColorOf(color)
	if (!kept || palette.includes(kept) || palette.length >= maxPaletteColors) return [...palette]
	return [...palette, kept]
}

/**
 * @description A palette without a colour.
 * @param color - the colour to take out, however its hex code is spelt
 * @returns a new palette
 */
export function withoutPaletteColor(palette: readonly string[], color: string): string[] {
	const kept = paletteColorOf(color)
	return palette.filter((c) => c !== kept)
}
