/*
	──────────────────────────────
	       A person's colour
	──────────────────────────────
	What a person's cursors, selections and comments are drawn in, for everybody: the colour they chose, else one
	worked out from their id, so each looks the same in every note, sheet, drawing and PDF, on every device.

	→ GOTCHA: two people who chose none mostly differ, but not for certain: about 1 pair in 12 lies within 15° of hue
	  of each other, which is hard to tell apart. Choosing a colour is the way out.
*/

/** Whether a text is a colour as settings and the server hold one, `#rrggbb`. */
export const isHexColor = (color: string) => /^#[0-9a-fA-F]{6}$/.test(color)

/**
 * @description A person's cursor colour.
 * @param chosen - the "Cursor colour" setting; empty when they chose none
 * @param personId - their sync person id
 */
export const personColor = (chosen: string, personId: string): string => (isHexColor(chosen) ? chosen : colorFromId(personId))

/**
 * The relative luminance every worked-out colour has. White text on it, and the colour on a white page, contrast
 * about 5:1; the colour on Obsidian's dark background (#1e1e1e) about 3:1, the least a mark needs to be told apart.
 */
const LUMINANCE = 0.15
const SATURATION = 0.65

/**
 * @description A colour for an id that has none of its own: the same id always gives the same colour, on every
 *   device. The id picks the hue; the lightness is then chosen so every hue is equally readable on light and dark
 *   themes (a plain hue wheel at one lightness makes yellow faint on white and blue faint on black).
 * @param id - a person id, or a name for a `local` author
 * @returns `#rrggbb`
 */
export function colorFromId(id: string): string {
	const hue = fnv1a(id) % 360

	// Luminance rises with HSL lightness at a fixed hue and saturation, so halving finds the lightness that hits it.
	let low = 0
	let high = 1
	for (let i = 0; i < 24; i++) {
		const mid = (low + high) / 2
		if (luminance(hsl(hue, SATURATION, mid)) < LUMINANCE) low = mid
		else high = mid
	}

	return '#' + hsl(hue, SATURATION, (low + high) / 2).map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')
}

/** FNV-1a over the text's UTF-16 code units: a small, stable hash (not for security). */
function fnv1a(text: string): number {
	let hash = 0x811c9dc5
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i)
		hash = Math.imul(hash, 0x01000193) >>> 0
	}
	return hash
}

/** HSL (hue in degrees, the rest 0–1) to RGB channels, each 0–1. */
function hsl(hue: number, saturation: number, lightness: number): [number, number, number] {
	const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
	const channel = (n: number) => {
		const k = (n + hue / 30) % 12
		return lightness - (chroma / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
	}
	return [channel(0), channel(8), channel(4)]
}

/** WCAG relative luminance of RGB channels, each 0–1. */
export function luminance([r, g, b]: readonly number[]): number {
	const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}
