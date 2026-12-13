import { describe, expect, test } from 'bun:test'
import { colorNames, type ColorName } from './colors'
import { sepiaInk, sepiaPaper } from '../features/pdf/render/paper'
import { darkPaperShares, highlightBlend, highlightCss, lightPaperShares, sepiaPaperShares } from './highlight-colors'

/*
	Each paper's highlight palette (design → Following the theme): text under a highlight stays readable
	(4.5 : 1, what body text needs) and the highlight still stands out from the paper (2 : 1, about what a yellow
	highlight gives on white paper: 2.1 : 1). Computed as the browser composites it, against Obsidian's default
	themes, for every named colour.
*/

/** A colour as 0–255 red, green and blue. */
type Rgb = [number, number, number]

/** `#rrggbb` as `Rgb`. */
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as Rgb

/**
 * Obsidian 1.15.1's default dark theme as an element on dark paper reads it (`oxidian-on-paper theme-dark`,
 * read with `getComputedStyle` in Obsidian on 2026-12-13): the paper (`--background-primary`), the text Theme
 * mode draws in (`--text-normal`), and what each named colour is (`shared/colors.ts`). `accent` is
 * `hsl(258, 88%, 66%)`.
 */
const paper = rgb('#1c1c1c')
const text = rgb('#dadada')
const named: Record<ColorName, Rgb> = {
	default: text,
	muted: rgb('#b3b3b3'),
	accent: rgb('#8a5cf5'),
	red: rgb('#fb464c'),
	orange: rgb('#e9973f'),
	yellow: rgb('#e0de71'),
	green: rgb('#44cf6e'),
	cyan: rgb('#53dfdd'),
	blue: rgb('#027aff'),
	purple: rgb('#a882ff'),
	pink: rgb('#fa99cd')
}

/** WCAG's relative luminance. */
function luminance(colour: Rgb): number {
	const [r, g, b] = colour.map((channel) => {
		const c = channel / 255
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG's contrast ratio between two colours (1 to 21). */
function contrast(a: Rgb, b: Rgb): number {
	const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x)
	return (lighter + 0.05) / (darker + 0.05)
}

/**
 * Obsidian 1.15.1's default light theme, read the same way (`oxidian-on-paper theme-light`), on white paper
 * with black ink: a page in Original mode, or in Theme mode in a light theme. `accent` is
 * `hsl(257, 88.88%, 70.95%)` there (`--color-accent-1`, which `--interactive-accent` is on paper).
 */
const white = rgb('#ffffff')
const black = rgb('#000000')
const light: Record<ColorName, Rgb> = {
	default: rgb('#222222'),
	muted: rgb('#5c5c5c'),
	accent: rgb('#9873f7'),
	red: rgb('#e93147'),
	orange: rgb('#ec7500'),
	yellow: rgb('#e0ac00'),
	green: rgb('#08b94e'),
	cyan: rgb('#00bfbc'),
	blue: rgb('#086ddd'),
	purple: rgb('#7852ee'),
	pink: rgb('#d53984')
}

/** A colour mixed into another, as `color-mix(in srgb, colour share%, into)` does. */
const mixed = (colour: Rgb, share: number, into: Rgb = paper): Rgb => colour.map((c, i) => Math.round(into[i] + ((c - into[i]) * share) / 100)) as Rgb

/** A highlight's colour over what's under it, in the blend `highlightBlend` names (CSS's and the canvas's formulas). */
function over(under: Rgb, highlight: Rgb, blend: string): Rgb {
	return under.map((b, i) => {
		const s = highlight[i]
		if (blend === 'lighten') return Math.max(b, s)
		if (blend === 'screen') return Math.round(b + s - (b * s) / 255)
		if (blend === 'multiply') return Math.round((b * s) / 255)
		throw new Error(`no formula for the blend ${blend}`)
	}) as Rgb
}

describe('highlights on dark paper', () => {
	const blend = highlightBlend('dark')

	test.each([...colorNames])('%s: text under it at least 4.5 : 1, and it stands out from the paper at least 2 : 1', (name) => {
		const highlight = mixed(named[name], darkPaperShares[name])
		const onPaper = over(paper, highlight, blend)
		const onText = over(text, highlight, blend)
		expect(contrast(onText, onPaper)).toBeGreaterThanOrEqual(4.5)
		expect(contrast(onPaper, paper)).toBeGreaterThanOrEqual(2)
	})

	test('the colour the CSS draws is that mix, at the value’s own opacity; custom colours and beside the pages as they were', () => {
		expect(highlightCss('yellow', 'dark')).toBe(`color-mix(in srgb, var(--color-yellow) ${darkPaperShares.yellow}%, var(--background-primary))`)
		expect(highlightCss('default', 'dark')).toBe(`color-mix(in srgb, var(--text-normal) ${darkPaperShares.default}%, var(--background-primary))`)
		expect(highlightCss('blue/60', 'dark')).toBe(`color-mix(in srgb, color-mix(in srgb, var(--color-blue) ${darkPaperShares.blue}%, var(--background-primary)) 60%, transparent)`)
		expect(highlightCss('yellow', null)).toBe('var(--color-yellow)')
		expect(highlightCss('#ffcc00', 'dark')).toBe('#ffcc00')
	})

	test('the CSS blends highlights over dark paper as `highlightBlend` says, nearer than the app’s theme', async () => {
		const css = (await Bun.file(new URL('../../styles.css', import.meta.url)).text()).replace(/\s+/g, ' ')
		expect(css).toContain(`.oxidian-on-paper.theme-dark { --oxidian-highlighter-blend: ${blend}; }`)
		expect(css).toContain('.oxidian-pdf-highlight.is-highlight { border-radius: 1px; background: var(--oxidian-pdf-mark-colour); mix-blend-mode: var(--oxidian-highlighter-blend, multiply); }')
	})
})

describe('highlights on light paper', () => {
	const blend = highlightBlend('light')

	test.each([...colorNames])('%s: black text under it at least 4.5 : 1, and it stands out from white paper at least 2 : 1', (name) => {
		const highlight = mixed(light[name], lightPaperShares[name], white)
		const onPaper = over(white, highlight, blend)
		const onText = over(black, highlight, blend)
		expect(contrast(onText, onPaper)).toBeGreaterThanOrEqual(4.5)
		expect(contrast(onPaper, white)).toBeGreaterThanOrEqual(2)
	})

	test('a colour too dark for black text is mixed into white; the rest are the named colour as it was', () => {
		expect(highlightBlend('light')).toBe('multiply')
		expect(highlightCss('blue', 'light')).toBe(`color-mix(in srgb, var(--color-blue) ${lightPaperShares.blue}%, white)`)
		expect(highlightCss('purple/50', 'light')).toBe(`color-mix(in srgb, color-mix(in srgb, var(--color-purple) ${lightPaperShares.purple}%, white) 50%, transparent)`)
		expect(highlightCss('yellow', 'light')).toBe('var(--color-yellow)')
		expect(highlightCss('red/40', 'light')).toBe('color-mix(in srgb, var(--color-red) 40%, transparent)')
		expect(highlightCss('#086ddd', 'light')).toBe('#086ddd')
	})
})

describe('highlights on sepia paper', () => {
	const blend = highlightBlend('sepia')
	// Sepia mode's paper and ink (`render/paper.ts`): a page's white and black, warmed. Named colours are the light theme's.
	const cream = sepiaPaper
	const brown = sepiaInk

	test.each([...colorNames])('%s: sepia ink under it at least 4.5 : 1, and it stands out from the paper at least 2 : 1', (name) => {
		const highlight = mixed(light[name], sepiaPaperShares[name], white)
		const onPaper = over(cream, highlight, blend)
		const onInk = over(brown, highlight, blend)
		expect(contrast(onInk, onPaper)).toBeGreaterThanOrEqual(4.5)
		expect(contrast(onPaper, cream)).toBeGreaterThanOrEqual(2)
	})

	test('a paler mix into white than on white paper, multiplied in', () => {
		expect(blend).toBe('multiply')
		expect(highlightCss('blue', 'sepia')).toBe(`color-mix(in srgb, var(--color-blue) ${sepiaPaperShares.blue}%, white)`)
		expect(highlightCss('yellow', 'sepia')).toBe('var(--color-yellow)')
		expect(highlightCss('#086ddd', 'sepia')).toBe('#086ddd')
	})
})
