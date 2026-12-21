/*
	──────────────────────────────
	   Colours for paper, pure
	──────────────────────────────
	A copy's colours are the LIGHT theme's (Docs/PDFs (design).md → Saving a copy: "named colours use the
	light theme's values, so the copy looks right on paper"), whatever theme Obsidian shows now. Stored
	colours are names (`red`, `default`), `#rrggbb`, or either with an opacity (`red/50`, `shared/colors.ts`).

	→ KEY: the palette is READ from the running theme in its light mode (`theme-palette.ts`), so a custom
	  theme's own red is the red in the copy. `fallbackPalette` is only for when that can't be read.
	→ NOTE: an opacity is mixed into white (the paper), because a PDF colour has no alpha: what was
	  see-through on screen is lighter on paper, as it would be printed. Only where one item has two paints:
	  anything with one colour is written see-through instead (`write/drawing-items.ts`).
*/

import { colorNames, parseColor, type ColorName } from '../../../shared/colors'

/** The light theme's colours: every colour name, and the fill a `default` fill stands for. */
export type LightPalette = Record<ColorName, string> & {
	/** `--background-secondary`: what a shape filled with `default` shows. */
	defaultFill: string
}

/**
 * Obsidian's own light theme, for when the running theme can't be read (`theme-palette.ts` reads it). The
 * values are those of Obsidian 1.x's default theme (`.theme-light` in `app.css`).
 */
export const fallbackPalette: LightPalette = {
	default: '#222222',
	muted: '#5c5c5c',
	accent: '#8a5cf5',
	red: '#e93147',
	orange: '#ec7500',
	yellow: '#e0ac00',
	green: '#08b94e',
	cyan: '#00bfbc',
	blue: '#086ddd',
	purple: '#7852ee',
	pink: '#d53984',
	defaultFill: '#f6f6f6'
}

/** How strong a named fill's tint is (`shared/colors.ts` `fillCss`: 22% of the colour). */
const tint = 0.22

/** `#rgb` or `#rrggbb` as `#rrggbb` (lower case); undefined for anything else. */
function fullHex(value: string): string | undefined {
	const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value)
	if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase()
	return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined
}

/** A colour mixed into white: `share` of the colour (0–1), the rest paper. */
function onPaper(hex: string, share: number): string {
	if (share >= 1) return hex
	const channel = (i: number) => Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * share + 255 * (1 - share))
	return `#${[1, 3, 5].map((i) => channel(i).toString(16).padStart(2, '0')).join('')}`
}

/** A name's colour in the palette, or a hex code; undefined for anything else. */
const baseHex = (base: string, palette: LightPalette) => fullHex(base) ?? ((colorNames as readonly string[]).includes(base) ? palette[base as ColorName] : undefined)

/**
 * A line's or text's colour on paper: its light value, its opacity mixed into white. Anything that isn't a
 * colour is the default text colour, as the drawing editor draws it.
 */
export function lightColour(stored: string, palette: LightPalette): string {
	const { base, alpha } = parseColor(stored)
	return onPaper(baseHex(base, palette) ?? palette.default, alpha / 100)
}

/**
 * A fill's colour on paper, as the editor fills: a named colour is a light tint of it, `default` the
 * secondary background, a hex code itself; each with its opacity mixed into white.
 */
export function lightFill(stored: string, palette: LightPalette): string {
	const { base, alpha } = parseColor(stored)
	const share = alpha / 100
	if (base === 'default') return onPaper(palette.defaultFill, share)
	const hex = fullHex(base)
	if (hex) return onPaper(hex, share)
	return onPaper(baseHex(base, palette) ?? palette.defaultFill, tint * share)
}

/** A computed CSS colour (`rgb(r, g, b)`, `rgba(…)`, `#rrggbb`) as `#rrggbb`; undefined when unreadable. */
export function hexOfCss(css: string): string | undefined {
	const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/i.exec(css.trim())
	if (rgb) return `#${rgb.slice(1, 4).map((v) => Math.min(255, Math.round(Number(v))).toString(16).padStart(2, '0')).join('')}`
	return fullHex(css.trim())
}
