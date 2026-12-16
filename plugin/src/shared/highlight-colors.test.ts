import { describe, expect, test } from 'bun:test'
import { colorNames, type ColorName } from './colors'
import { sepiaInk, sepiaPaper } from '../features/pdf/render/paper'
import { darkPaperShares, highlightBlend, highlightCss, lightPaperShares } from './highlight-colors'

/*
	Each paper's highlight palette (design → Following the theme), computed as the browser composites it, against
	Obsidian's default themes, for every named colour. On dark paper: text under a highlight stays readable (4.5 : 1,
	what body text needs) and the highlight stands out from the paper (2 : 1). On light and sepia paper a highlight
	is a see-through tint (2026-12-16, Arthur: "a low opacity yellow overlay"): black text under it fully readable
	(7 : 1), Sepia's ink at 4.5 : 1, and the highlight visible but never as heavy as the gold it replaced (2.1 : 1).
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

/** A colour's hue in degrees (HSL's), as a person names it: yellow is about 50–65°, orange 25–40°. */
function hue([r, g, b]: Rgb): number {
	const max = Math.max(r, g, b)
	const min = Math.min(r, g, b)
	if (max === min) return 0
	const d = max - min
	const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
	return (h * 60 + 360) % 360
}

/**
 * The bright colours light paper's highlights are tints of, in a light theme (`--oxidian-highlight-<name>` on
 * `body` in `styles.css`): Obsidian's default dark theme's named colours, the `named` table above. `accent` is
 * the app's accent (`--color-accent`, `hsl(258, 88%, 66%)` by default).
 */
const bright: Record<ColorName, Rgb> = { ...named }

describe('highlights on light paper', () => {
	const blend = highlightBlend('light')

	test.each([...colorNames])('%s: a see-through tint: black text under it at least 7 : 1, standing out from white paper 1.1 to 2 : 1', (name) => {
		const highlight = mixed(bright[name], lightPaperShares[name], white)
		const onPaper = over(white, highlight, blend)
		const onText = over(black, highlight, blend)
		expect(blend).toBe('multiply')
		expect(contrast(onText, onPaper)).toBeGreaterThanOrEqual(7)
		expect(contrast(onPaper, white)).toBeGreaterThanOrEqual(1.1)
		expect(contrast(onPaper, white)).toBeLessThan(2.1)
	})

	test('a yellow highlight is yellow, not the light theme’s gold or a beige tint of it', () => {
		const yellow = over(white, mixed(bright.yellow, lightPaperShares.yellow, white), blend)
		expect(hue(yellow)).toBeGreaterThanOrEqual(50)
		expect(hue(yellow)).toBeLessThanOrEqual(65)
		// (What it was: the light theme's yellow in full, hue 46°, and any tint of it the same hue.)
		expect(hue(light.yellow)).toBeLessThan(50)
	})

	test('the colour the CSS draws is the bright colour mixed into white, at the value’s own opacity; custom colours as they are', () => {
		expect(highlightCss('yellow', 'light')).toBe(`color-mix(in srgb, var(--oxidian-highlight-yellow) ${lightPaperShares.yellow}%, white)`)
		expect(highlightCss('default', 'light')).toBe(`color-mix(in srgb, var(--oxidian-highlight-default) ${lightPaperShares.default}%, white)`)
		expect(highlightCss('purple/50', 'light')).toBe(`color-mix(in srgb, color-mix(in srgb, var(--oxidian-highlight-purple) ${lightPaperShares.purple}%, white) 50%, transparent)`)
		expect(highlightCss('#086ddd', 'light')).toBe('#086ddd')
		expect(highlightCss('yellow', null)).toBe('var(--color-yellow)')
	})

	test('styles.css sets every bright colour on body: Obsidian’s default dark ones, and a dark theme’s own', async () => {
		const css = (await Bun.file(new URL('../../styles.css', import.meta.url)).text()).replace(/\r\n/g, '\n')
		const block = (selector: string) => {
			const at = css.indexOf(`\n${selector} {\n\t--oxidian-highlight-`)
			expect(at).toBeGreaterThanOrEqual(0)
			return Object.fromEntries([...css.slice(at, css.indexOf('}', at)).matchAll(/--oxidian-highlight-(\w+): ([^;]+);/g)].map((m) => [m[1], m[2]]))
		}
		const hex = (c: Rgb) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
		// (Every named colour: `colorNames` has 11, and each is drawn from this block.)
		expect(colorNames).toHaveLength(11)
		expect(block('body')).toEqual(Object.fromEntries(colorNames.map((n) => [n, n === 'accent' ? 'var(--color-accent)' : hex(bright[n])])))
		const names = { default: 'var(--text-normal)', muted: 'var(--text-muted)' } as Record<string, string>
		expect(block('body.theme-dark')).toEqual(Object.fromEntries(colorNames.filter((n) => n !== 'accent').map((n) => [n, names[n] ?? `var(--color-${n})`])))
	})
})

describe('highlights on sepia paper', () => {
	const blend = highlightBlend('sepia')
	// Sepia mode's paper and ink (`render/paper.ts`): a page's white and black, warmed.
	const cream = sepiaPaper
	const brown = sepiaInk

	test.each([...colorNames])('%s: light paper’s tint; sepia ink under it at least 4.5 : 1, and it stands out from the paper', (name) => {
		const highlight = mixed(bright[name], lightPaperShares[name], white)
		const onPaper = over(cream, highlight, blend)
		const onInk = over(brown, highlight, blend)
		expect(contrast(onInk, onPaper)).toBeGreaterThanOrEqual(4.5)
		expect(contrast(onPaper, cream)).toBeGreaterThanOrEqual(1.1)
	})

	test('the same colours as on white paper, multiplied in', () => {
		expect(blend).toBe('multiply')
		expect(highlightCss('blue', 'sepia')).toBe(highlightCss('blue', 'light'))
		expect(highlightCss('yellow', 'sepia')).toBe(highlightCss('yellow', 'light'))
		expect(highlightCss('#086ddd', 'sepia')).toBe('#086ddd')
	})
})
