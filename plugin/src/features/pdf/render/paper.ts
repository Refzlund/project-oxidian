import type { PdfThemeMode } from '../../../settings/settings'
import type { HighlightPaper } from '../../../shared/highlight-colors'

/*
	──────────────────────────────
	       The paper's colours
	──────────────────────────────
	How a page looks in each mode, as numbers for one SVG filter on the rendered page: an optional colour
	matrix, then a per-channel straight line (`feComponentTransfer`, `linear`: out = slope·in + intercept).
	Pages are always rendered in their original colours; the mode is only this filter, so switching modes
	never renders again and runs on the GPU.

	→ KEY: Theme mode in a dark theme flips lightness (white paper → black, black ink → white, hue kept: blue
	  stays blue) and then maps black onto `--background-primary` and white onto `--text-normal`. In a light
	  theme it only swaps white for `--background-primary`.
	→ GOTCHA: PDF.js's own `pageColors` was the plan for text PDFs, but in PDF.js 5.3.34 it redraws the WHOLE
	  page through a grey-then-two-colour filter (`_drawFilter` + `addHCMFilter`), photos included. So pictures
	  are kept by drawing their areas again, unfiltered, over the page (`page-layer.ts`).
	→ GOTCHA: the numbers are in sRGB, so the filter needs `color-interpolation-filters="sRGB"` (SVG's default is
	  linearRGB, which would land white on a different colour from the theme's).
*/

/** A colour as 0–255 red, green and blue. */
export type Rgb = [number, number, number]

/** The paper under a page's ink, for colours and blends that follow it. */
export type Paper = 'light' | 'dark'

/** One SVG filter: an optional 4×5 colour matrix (row by row), then a straight line per channel. */
export interface PaperFilter {
	matrix: number[] | null
	/** Red, green and blue: out = slope · in + intercept, on 0–1. */
	slopes: [number, number, number]
	intercepts: [number, number, number]
}

/** The theme's two colours a page is drawn in. */
export interface ThemeColours {
	dark: boolean
	/** `--background-primary`. */
	background: Rgb
	/** `--text-normal`. */
	text: Rgb
}

/** Sepia paper and ink (as reading modes use). */
export const sepiaPaper: Rgb = [244, 236, 216]
export const sepiaInk: Rgb = [91, 70, 54]

/**
 * Inverts lightness and keeps hue: `invert` followed by a 180° hue turn, as one matrix (out = 1 − H·c, with
 * H the SVG `hueRotate` matrix at 180°). White → black, black → white, mid greys stay, colours keep their hue.
 */
export const lightnessFlip: number[] = [0.574, -1.43, -0.144, 0, 1, -0.426, -0.43, -0.144, 0, 1, -0.426, -1.43, 0.856, 0, 1, 0, 0, 0, 1, 0]

/** Maps 0 onto `from` and 1 onto `to`, channel by channel. */
function between(from: Rgb, to: Rgb): Pick<PaperFilter, 'slopes' | 'intercepts'> {
	return {
		slopes: [0, 1, 2].map((i) => (to[i] - from[i]) / 255) as [number, number, number],
		intercepts: [0, 1, 2].map((i) => from[i] / 255) as [number, number, number]
	}
}

/** The filter for a mode in the current theme; null for Original (the page as printed). */
export function paperFilter(mode: PdfThemeMode, theme: ThemeColours): PaperFilter | null {
	if (mode === 'original') return null
	if (mode === 'sepia') return { matrix: null, ...between(sepiaInk, sepiaPaper) }
	if (theme.dark) return { matrix: lightnessFlip, ...between(theme.background, theme.text) }
	// Light theme: black stays black, white becomes the background.
	return { matrix: null, ...between([0, 0, 0], theme.background) }
}

/** What paper a page in this mode is: Theme mode in a dark theme is dark, everything else light. */
export function paperOf(mode: PdfThemeMode, dark: boolean): Paper {
	return mode === 'theme' && dark ? 'dark' : 'light'
}

/** The paper a highlight in this mode is drawn for (its palette, `shared/highlight-colors.ts`): Sepia's is its own. */
export function highlightPaperOf(mode: PdfThemeMode, dark: boolean): HighlightPaper {
	return mode === 'sepia' ? 'sepia' : paperOf(mode, dark)
}

/** The colour a page shows before it's rendered (and under transparent parts): its paper's. */
export function paperColour(mode: PdfThemeMode, theme: ThemeColours): Rgb {
	if (mode === 'original') return [255, 255, 255]
	if (mode === 'sepia') return sepiaPaper
	return theme.background
}

/** Parses a computed CSS colour (`rgb(…)`, `rgba(…)`, `rgb(r g b / a)`, `#rgb`, `#rrggbb`); null otherwise. */
export function parseColour(css: string): Rgb | null {
	const text = css.trim().toLowerCase()
	const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)
	if (hex) {
		const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d) : [hex[1].slice(0, 2), hex[1].slice(2, 4), hex[1].slice(4, 6)]
		return digits.map((d) => Number.parseInt(d, 16)) as Rgb
	}
	const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(text)
	if (!fn) return null
	return [fn[1], fn[2], fn[3]].map((n) => Math.max(0, Math.min(255, Math.round(Number(n))))) as Rgb
}

/** A colour as CSS. */
export function cssColour([r, g, b]: Rgb): string {
	return `rgb(${r}, ${g}, ${b})`
}
