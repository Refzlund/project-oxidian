/*
	──────────────────────────────
	     The person's own colours
	──────────────────────────────
	"My Palette" in the colour pickers (`color-tabs.ts`): colours the person added with the system's colour
	picker, kept in the plugin's settings (`colors.palette`), so every device of theirs has them. Each is a
	`#rrggbb`, in the order added, once.

	→ KEY: a palette colour is stored long and in lower case (`#ff8800`, never `#F80`), so a colour already
	  there is found by plain comparison and never added twice.
*/

import { fullHex } from './colors'

/** Most colours a palette keeps (five rows of the picker); adding more is refused, the colour still applied. */
export const maxPaletteColors = 30

/**
 * @description The palette a settings value holds: its colours that read as hex codes (made long and lower
 *   case), each once, in order, at most `maxPaletteColors`. Anything else (a hand-edited data.json, a newer
 *   version's entries) is left out rather than trusted.
 * @param value - `colors.palette` as read from data.json
 */
export function savedPaletteOf(value: unknown): string[] {
	if (!Array.isArray(value)) return []
	const colors = value.map((entry) => (typeof entry === 'string' ? fullHex(entry) : undefined)).filter((color): color is string => !!color)
	return [...new Set(colors)].slice(0, maxPaletteColors)
}

/**
 * @description Whether a palette holds a colour, however its hex code is spelt.
 * @param color - a colour without its opacity
 */
export function paletteHas(palette: readonly string[], color: string): boolean {
	const long = fullHex(color)
	return !!long && palette.includes(long)
}

/**
 * @description A palette with a colour added at its end.
 * @param color - `#rgb` or `#rrggbb`; anything else leaves the palette as it is
 * @returns a new palette; the same colours when it was there already or the palette is full
 */
export function withPaletteColor(palette: readonly string[], color: string): string[] {
	const long = fullHex(color)
	if (!long || palette.includes(long) || palette.length >= maxPaletteColors) return [...palette]
	return [...palette, long]
}

/**
 * @description A palette without a colour.
 * @param color - the colour to take out, however its hex code is spelt
 * @returns a new palette
 */
export function withoutPaletteColor(palette: readonly string[], color: string): string[] {
	const long = fullHex(color)
	return palette.filter((c) => c !== long)
}
