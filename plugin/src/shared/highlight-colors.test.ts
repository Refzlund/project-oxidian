import { describe, expect, test } from 'bun:test'
import { colorNames, type ColorName } from './colors'
import { darkPaperShares, highlightBlend, highlightCss } from './highlight-colors'

/*
	Dark paper's own highlight palette (design → Following the theme): text under a highlight stays readable
	(4.5 : 1, what body text needs) and the highlight still stands out from the paper (2 : 1, about what a yellow
	highlight gives on white paper: 2.1 : 1). Computed as the browser composites it, against Obsidian's default
	dark theme, for every named colour.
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

/** A colour mixed into the paper's, as `color-mix(in srgb, colour share%, paper)` does. */
const mixed = (colour: Rgb, share: number): Rgb => colour.map((c, i) => Math.round(paper[i] + ((c - paper[i]) * share) / 100)) as Rgb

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

	test('the colour the CSS draws is that mix, at the value’s own opacity; light paper and custom colours are as they were', () => {
		expect(highlightCss('yellow', 'dark')).toBe(`color-mix(in srgb, var(--color-yellow) ${darkPaperShares.yellow}%, var(--background-primary))`)
		expect(highlightCss('default', 'dark')).toBe(`color-mix(in srgb, var(--text-normal) ${darkPaperShares.default}%, var(--background-primary))`)
		expect(highlightCss('blue/60', 'dark')).toBe(`color-mix(in srgb, color-mix(in srgb, var(--color-blue) ${darkPaperShares.blue}%, var(--background-primary)) 60%, transparent)`)
		expect(highlightCss('yellow', 'light')).toBe('var(--color-yellow)')
		expect(highlightCss('yellow', null)).toBe('var(--color-yellow)')
		expect(highlightCss('#ffcc00', 'dark')).toBe('#ffcc00')
		expect(highlightBlend('light')).toBe('multiply')
	})

	test('the CSS blends highlights over dark paper as `highlightBlend` says, nearer than the app’s theme', async () => {
		const css = (await Bun.file(new URL('../../styles.css', import.meta.url)).text()).replace(/\s+/g, ' ')
		expect(css).toContain(`.oxidian-on-paper.theme-dark { --oxidian-highlighter-blend: ${blend}; }`)
		expect(css).toContain('.oxidian-pdf-highlight.is-highlight { border-radius: 1px; background: var(--oxidian-pdf-mark-colour); mix-blend-mode: var(--oxidian-highlighter-blend, multiply); }')
	})
})
