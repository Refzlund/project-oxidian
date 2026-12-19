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

/*
	──────────────────────────────
	     Text on a solid fill
	──────────────────────────────
	A `#hex` fill is drawn solid (a theme colour's is a light tint the theme's text reads on), so the theme's
	text can't be read on every one: light text on a bright yellow, dark text on a deep blue. A see-through
	fill is mixed with the page under it, so the text is chosen for the colour as drawn, which differs
	between a light and a dark theme.
*/

/**
 * The page a see-through fill is drawn over, per theme: Obsidian's default `--background-primary`.
 * → NOTE: a theme with another page colour is close enough for a choice between black and white.
 */
export const pageColors = { light: '#ffffff', dark: '#1e1e1e' } as const

/**
 * @description The text colour that reads on a `#hex` fill as it is drawn: the fill mixed over `page` at its
 *   opacity, then black or white, whichever contrasts more with that (WCAG relative luminance).
 * @param fill - a fill value (`#ff8800`, `#f80/60`)
 * @param page - the page's colour under the fill, `#rrggbb` (`pageColors`)
 * @returns `#000000` or `#ffffff`; undefined for a theme colour's tint, and for a fill under half opacity
 *   (mostly the page, which the theme's own text reads on)
 */
export function textOnFill(fill: string, page: string): string | undefined {
	const { base, alpha } = parseColor(fill)
	const color = fullHex(base)
	const under = fullHex(page)
	if (!color || !under || alpha < 50) return undefined
	// Mixed as the browser composites: in sRGB, each channel weighted by the opacity.
	const channel = (at: number) => (Number.parseInt(color.slice(at, at + 2), 16) * alpha + Number.parseInt(under.slice(at, at + 2), 16) * (100 - alpha)) / 100 / 255
	// Relative luminance (WCAG): each channel made linear, weighted by how bright it looks.
	const linear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
	const luminance = 0.2126 * linear(channel(1)) + 0.7152 * linear(channel(3)) + 0.0722 * linear(channel(5))
	// (Where black and white text contrast equally: (L + 0.05) * (L + 0.05) = 1.05 * 0.05.)
	return luminance > 0.179 ? '#000000' : '#ffffff'
}

/**
 * @description The CSS text colour for a `#hex` fill (`textOnFill`) in whichever theme is shown: one colour
 *   when light and dark pages agree, else a mix the theme decides, through `--oxidian-dark` (1 under
 *   `.theme-dark`, 0 under `.theme-light`: `styles.css`), so a theme switch needs no redrawing.
 * @returns undefined where `textOnFill` is (the theme's own text colour then)
 */
export function fillTextCss(fill: string): string | undefined {
	const light = textOnFill(fill, pageColors.light)
	const dark = textOnFill(fill, pageColors.dark)
	if (!light || !dark) return undefined
	return light === dark ? light : `color-mix(in srgb, ${dark} calc(var(--oxidian-dark, 0) * 100%), ${light})`
}
