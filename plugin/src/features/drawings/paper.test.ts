import { describe, expect, test } from 'bun:test'
import type { DrawingElement } from './model'
import { paperClass, paperOf } from './paper'

/*
	Ink follows the paper under it (`PDFs (design).md` → Following the theme): an element over a light page
	takes the light theme's colours, over a dark page the dark's, and beside the pages the app's.
*/

/** Two pages side by side: a light one from x 0 to 600, a dark one from 700 to 1300, both 0 to 800 down. */
const paperAt = (x: number, y: number) => (y < 0 || y > 800 ? null : x >= 0 && x <= 600 ? 'light' : x >= 700 && x <= 1300 ? 'dark' : null)

/** A rectangle with its box at `x`, `y`, `w`, `h` (turned by `extra.angle`). */
const box = (x: number, y: number, w: number, h: number, extra: { angle?: number } = {}): DrawingElement => ({ id: 'e', type: 'rectangle', x, y, w, h, ...extra })

describe('the paper under an element', () => {
	test("is the page's under its centre, not under its corner", () => {
		// Its top left is on the light page; its centre is on the dark one.
		expect(paperOf(box(500, 100, 500, 100), { paperAt })).toBe('dark')
		expect(paperOf(box(100, 100, 50, 50), { paperAt })).toBe('light')
	})

	test('a turned element is asked at the same centre', () => {
		expect(paperOf(box(500, 100, 500, 100, { angle: 90 }), { paperAt })).toBe('dark')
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

	test("the class is Obsidian's theme class, which its colours are scoped to", () => {
		expect(paperClass('light')).toBe('theme-light')
		expect(paperClass('dark')).toBe('theme-dark')
		expect(paperClass(null)).toBeNull()
	})
})
