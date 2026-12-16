/*
	──────────────────────────────
	           Colours
	──────────────────────────────
	Colours follow the theme: names map to Obsidian's CSS variables, so light, dark and custom themes all
	fit. A colour value is a name (`red`), a hex code (`#ff8800`) or `none`, optionally followed by an
	opacity in percent: `red/50`, `#ff8800/25`.

	→ KEY: full opacity is written WITHOUT a suffix (`red`, never `red/100`), so a colour that was never
	  made see-through reads exactly as it did before transparency existed, and code comparing colour
	  strings (the drawings' mind maps copy and compare them) keeps working. `withAlpha` keeps it that way.
	→ NOTE: the opacity is applied with `color-mix(… transparent)`, so a theme colour stays a theme colour.
*/

export const colorNames = ['default', 'muted', 'accent', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const
export type ColorName = (typeof colorNames)[number]

/** The opacity steps the colour pickers offer, in percent, most opaque first. */
export const opacityLevels = [100, 80, 60, 40, 20] as const

const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i
/** A value and its opacity suffix: `red/50` → `red`, `50`. */
const withSuffix = /^(.+)\/(\d{1,3})$/

/** A colour value split into its colour and opacity. */
export interface ParsedColor {
	/** The colour without its opacity: a name, a hex code or `none` (as it was given; not checked). */
	base: string
	/** Opacity in percent, 0 to 100; 100 when the value has no suffix. */
	alpha: number
}

/**
 * Splits a colour value into its colour and opacity. A value without a suffix (or with one out of range)
 * is fully opaque, and comes back whole as `base`.
 *
 * @example parseColor('red/50') // { base: 'red', alpha: 50 }
 * @example parseColor('red') // { base: 'red', alpha: 100 }
 */
export function parseColor(value: string): ParsedColor {
	const m = withSuffix.exec(value)
	if (!m) return { base: value, alpha: 100 }
	const alpha = Number(m[2])
	return alpha <= 100 ? { base: m[1], alpha } : { base: value, alpha: 100 }
}

/** A colour value's opacity in percent (100 without a suffix). */
export const alphaOf = (value: string): number => parseColor(value).alpha

/**
 * The same colour at another opacity: `withAlpha('red', 50)` → `red/50`; at 100 (or more) the bare colour,
 * `withAlpha('red/50', 100)` → `red`. `none` stays `none`. The percent is rounded and kept to 0–100.
 */
export function withAlpha(value: string, percent: number): string {
	const { base } = parseColor(value)
	if (base === 'none') return 'none'
	const alpha = Math.max(0, Math.min(100, Math.round(percent)))
	return alpha >= 100 ? base : `${base}/${alpha}`
}

/**
 * @description A hex code in its long, lower-case form, so two spellings of one colour compare equal.
 * @param value - a colour without its opacity
 * @returns `#rrggbb`; undefined for anything but `#rgb` or `#rrggbb` (a theme name, `none`, `red/50`)
 * @example fullHex('#F80') // '#ff8800'
 */
export function fullHex(value: string): string | undefined {
	if (!hex.test(value)) return undefined
	const digits = value.slice(1).toLowerCase()
	return `#${digits.length === 3 ? [...digits].map((d) => d + d).join('') : digits}`
}

/** Whether a value is a colour this file can draw: `none`, a hex code or a theme name, with an optional opacity. */
export function isColor(value: string): boolean {
	const { base, alpha } = parseColor(value)
	if (base === 'none') return alpha === 100
	return hex.test(base) || (colorNames as readonly string[]).includes(base)
}

function variable(name: string): string | null {
	switch (name) {
		case 'default':
			return 'var(--text-normal)'
		case 'muted':
			return 'var(--text-muted)'
		case 'accent':
			return 'var(--interactive-accent)'
		default:
			return (colorNames as readonly string[]).includes(name) ? `var(--color-${name})` : null
	}
}

/** A CSS colour at `alpha` percent: itself when fully opaque, else mixed with transparent. */
function faded(css: string, alpha: number): string {
	return alpha >= 100 ? css : `color-mix(in srgb, ${css} ${alpha}%, transparent)`
}

/** The CSS colour of a line or text, with its opacity. Unknown values fall back to the text colour. */
export function strokeCss(value: string | undefined): string {
	if (!value) return 'var(--text-normal)'
	const { base, alpha } = parseColor(value)
	if (base === 'none') return 'none'
	if (hex.test(base)) return faded(base, alpha)
	return faded(variable(base) ?? 'var(--text-normal)', alpha)
}

/** The CSS colour of a fill, with its opacity. Named colours are a light tint, so text on them stays readable. */
export function fillCss(value: string | undefined): string {
	if (!value) return 'none'
	const { base, alpha } = parseColor(value)
	if (base === 'none') return 'none'
	if (hex.test(base)) return faded(base, alpha)
	const v = variable(base)
	if (!v) return 'none'
	if (base === 'default') return faded('var(--background-secondary)', alpha)
	// (The tint's own strength scaled by the opacity: one mix, not two.)
	return `color-mix(in srgb, ${v} ${Math.round(22 * alpha) / 100}%, transparent)`
}
