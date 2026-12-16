import { describe, expect, test } from 'bun:test'
import type { DrawingElement } from './model'
import { highlighterPaint, highlightPaperOf, paperClass, paperOf } from './paper'
import { highlighterOpacity } from './pen'

/*
	Ink follows the paper under it (`PDFs (design).md` → Following the theme): an element over a light page
	takes the light theme's colours, over a dark page the dark's, and beside the pages the app's.
*/

/** Two pages side by side: a light one from x 0 to 600, a dark one from 700 to 1300, both 0 to 800 down. */
const paperAt = (x: number, y: number) => (y < 0 || y > 800 ? null : x >= 0 && x <= 600 ? 'light' : x >= 700 && x <= 1300 ? 'dark' : null)

/** A rectangle with its box at `x`, `y`, `w`, `h`. */
const box = (x: number, y: number, w: number, h: number): DrawingElement => ({ id: 'e', type: 'rectangle', x, y, w, h })

describe('the paper under an element', () => {
	test("is the page's under its centre, not under its corner", () => {
		// Its top left is on the light page; its centre is on the dark one.
		expect(paperOf(box(500, 100, 500, 100), { paperAt })).toBe('dark')
		expect(paperOf(box(100, 100, 50, 50), { paperAt })).toBe('light')
	})

	test('a line is asked at the middle of its box', () => {
		const line: DrawingElement = { id: 'l', type: 'arrow', x: 550, y: 50, w: 100, h: 20, points: [[0, 0], [100, 20]] }
		// (Its middle, x 600, is the light page's edge.)
		expect(paperOf(line, { paperAt })).toBe('light')
	})

	test("beside the pages, and without a host that has paper, it's the app's theme", () => {
		expect(paperOf(box(620, 100, 40, 40), { paperAt })).toBeNull()
		expect(paperOf(box(100, 900, 40, 40), { paperAt })).toBeNull()
		expect(paperOf(box(100, 100, 40, 40), {})).toBeNull()
	})

	test("the classes are Obsidian's theme class, which its colours are scoped to, and ours deriving the rest", () => {
		expect(paperClass('light')?.split(' ').sort()).toEqual(['oxidian-on-paper', 'theme-light'])
		expect(paperClass('dark')?.split(' ').sort()).toEqual(['oxidian-on-paper', 'theme-dark'])
		expect(paperClass(null)).toBeNull()
	})

	test('the colours derived again on paper are the ones Obsidian 1.15 sets on body', async () => {
		// Obsidian's app.css (1.15.1) defines these on `body`, from the body's palette, so a nested theme class
		// alone wouldn't change them: `styles.css` derives them on `.oxidian-on-paper`, as Obsidian does.
		const css = await Bun.file(new URL('../../../styles.css', import.meta.url)).text()
		const rule = /:where\(\.oxidian-on-paper\) \{([^}]*)\}/.exec(css)?.[1] ?? ''
		expect(rule).toContain('--text-normal: var(--color-base-100);')
		expect(rule).toContain('--text-muted: var(--color-base-70);')
		expect(rule).toContain('--interactive-accent: var(--color-accent-1);')
		expect(rule).toContain('--background-primary: var(--color-base-00);')
	})

	test("the highlighter's blend is read from the nearest theme class: multiply on light, screen in a dark app, lighten on dark paper", async () => {
		const css = (await Bun.file(new URL('../../../styles.css', import.meta.url)).text()).replace(/\s+/g, ' ')
		expect(css).toContain('.theme-light { --oxidian-highlighter-blend: multiply; }')
		expect(css).toContain('.theme-dark { --oxidian-highlighter-blend: screen; }')
		expect(css).toContain('.oxidian-on-paper.theme-dark { --oxidian-highlighter-blend: lighten; }')
		expect(css).toContain('.oxidian-drawing-el .is-highlighter { mix-blend-mode: var(--oxidian-highlighter-blend, multiply); }')
		// (No rule may key the blend on an ancestor's theme any more: the app's would beat the paper's.)
		expect(css).not.toMatch(/\.theme-dark [^{]*\.is-highlighter/)
	})

	test('over paper a highlighter is painted in its palette, its opacity on its own fill so it blends with the page', () => {
		// The pen's usual opacity draws the paper's highlight colour in full; a fainter one, fainter.
		expect(highlighterPaint({ stroke: 'yellow', opacity: highlighterOpacity }, 'dark')).toEqual({ fill: 'color-mix(in srgb, var(--color-yellow) 31%, var(--background-primary))', opacity: 1, fillOpacity: 1 })
		expect(highlighterPaint({ stroke: 'yellow', opacity: 0.2 }, 'dark').fillOpacity).toBeCloseTo(0.2 / highlighterOpacity)
		expect(highlighterPaint({ stroke: 'yellow' }, 'dark').fillOpacity).toBe(1)
		// (On light and sepia paper, a see-through tint of a bright colour, as a text highlight is: `shared/highlight-colors.ts`.)
		expect(highlighterPaint({ stroke: 'yellow', opacity: highlighterOpacity }, 'light')).toEqual({ fill: 'color-mix(in srgb, var(--oxidian-highlight-yellow) 75%, white)', opacity: 1, fillOpacity: 1 })
		expect(highlighterPaint({ stroke: 'blue', opacity: highlighterOpacity }, 'light').fill).toBe('color-mix(in srgb, var(--oxidian-highlight-blue) 40%, white)')
		expect(highlighterPaint({ stroke: 'blue', opacity: highlighterOpacity }, 'sepia').fill).toBe('color-mix(in srgb, var(--oxidian-highlight-blue) 40%, white)')
		// Beside the pages (a drawing's own canvas), as any element, as it always was: its colour, its opacity on its group.
		expect(highlighterPaint({ stroke: 'yellow', opacity: highlighterOpacity }, null)).toEqual({ fill: 'var(--color-yellow)', opacity: highlighterOpacity })
	})

	test("a highlighter's palette is the host's highlight paper where it tells sepia apart, else the paper", () => {
		const sepia = { paperAt, highlightPaperAt: (x: number, y: number) => (paperAt(x, y) === 'light' ? ('sepia' as const) : paperAt(x, y)) }
		expect(highlightPaperOf(box(100, 100, 50, 50), sepia)).toBe('sepia')
		expect(highlightPaperOf(box(800, 100, 50, 50), sepia)).toBe('dark')
		expect(highlightPaperOf(box(100, 100, 50, 50), { paperAt })).toBe('light')
		expect(highlightPaperOf(box(100, 100, 50, 50), {})).toBeNull()
	})
})
