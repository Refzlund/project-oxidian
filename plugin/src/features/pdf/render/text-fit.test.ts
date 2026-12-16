import { describe, expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import type { TextItem } from './pdfjs-types'
import { fitRun, letterSpans, type Letters } from './text-fit'

/** A stand-in font whose letters are all 50px wide at the layout size, 90px up and 20px down. */
const letters: Letters = { metrics: () => ({ ascent: 90, descent: 20 }), width: () => 50 }
const letter = { width: 612, height: 792, x: 0, y: 0 }
const box = { ascent: 0.8, descent: -0.2 }

/** PDF.js's span for a run, as its text layer makes it. */
function spanOf(str: string): HTMLElement {
	const span = doc.createElement('span')
	span.textContent = str
	span.style.fontFamily = 'sans-serif'
	span.style.transform = 'scaleX(0.9)'
	return span
}

const run = (str: string, transform: number[], dir = 'ltr'): TextItem => ({ str, dir, transform, width: 30, height: 10, fontName: 'f', hasEOL: false })

/** Each character element's text and letter spacing (px). */
const spacings = (span: HTMLElement) => [...span.children].map((el) => [el.textContent, Number.parseFloat((el as HTMLElement).style.letterSpacing)])

describe('a run laid out on its glyphs', () => {
	test("each character's advance is its glyph's; the box runs from the font's descent to its ascent", () => {
		const span = spanOf('iMi')
		expect(fitRun(span, run('iMi', [10, 0, 0, 10, 50, 700]), [0, 9, 21, 30], box, letter, letters)).toBe(true)
		// 10 pt type from 2 below the baseline to 8 above, laid out 110px tall: scaled by 10 / 110.
		const scale = 10 / 110
		expect(span.style.transform).toBe(`scale(${scale})`)
		expect(span.style.fontSize).toBe('100px')
		expect(span.style.lineHeight).toBe('110px')
		// Its top left corner: (50, 708) in user space, from the page's top left.
		expect(span.style.left).toBe(`${((100 * 50) / 612).toFixed(4)}%`)
		expect(span.style.top).toBe(`${((100 * (792 - 708)) / 792).toFixed(4)}%`)
		// Letters 50px wide, glyphs 9, 12 and 9 points: 99, 132 and 99 px at this scale.
		expect(spacings(span)).toEqual([
			['i', 49],
			['M', 82],
			['i', 49]
		])
		// The run's text is kept whole, for selections and copying.
		expect(span.textContent).toBe('iMi')
	})

	test('a run turned a quarter is turned with its box; a mirrored one keeps PDF.js’s layout', () => {
		const span = spanOf('iMi')
		// Running up the page from (300, 300): its top is to its left.
		expect(fitRun(span, run('iMi', [0, 10, -10, 0, 300, 300]), [0, 9, 21, 30], box, letter, letters)).toBe(true)
		expect(span.style.transform).toBe(`rotate(-90.0000deg) scale(${10 / 110})`)
		expect(span.style.left).toBe(`${((100 * 292) / 612).toFixed(4)}%`)
		expect(span.style.top).toBe(`${((100 * (792 - 300)) / 792).toFixed(4)}%`)

		const mirrored = spanOf('iMi')
		expect(fitRun(mirrored, run('iMi', [-10, 0, 0, 10, 300, 300]), [0, 9, 21, 30], box, letter, letters)).toBe(false)
		expect(mirrored.style.transform).toBe('scaleX(0.9)')
		expect(mirrored.children).toHaveLength(0)
	})

	test('a right-to-left run: its first character takes the glyph at the far end', () => {
		const span = spanOf('אבג')
		fitRun(span, run('אבג', [10, 0, 0, 10, 50, 700], 'rtl'), [0, 5, 15, 30], box, letter, letters)
		const px = (points: number) => +(points / (10 / 110) - 50).toFixed(3)
		expect(spacings(span)).toEqual([
			['א', px(15)],
			['ב', px(10)],
			['ג', px(5)]
		])
	})

	test('a run whose stand-in letters already sit on their glyphs is only stretched: no span per letter', () => {
		// Glyphs 15, 5 and 10 points, letters 150, 50 and 100 px: stretching by a tenth places each.
		const widths: Letters = { metrics: () => ({ ascent: 90, descent: 20 }), width: (_, letter) => ({ a: 150, b: 50, c: 100 })[letter] ?? 0 }
		const span = spanOf('abc')
		expect(fitRun(span, run('abc', [10, 0, 0, 10, 50, 700]), [0, 15, 20, 30], box, letter, widths)).toBe(true)
		expect(span.style.transform).toBe(`scale(0.1, ${10 / 110})`)
		expect(span.children).toHaveLength(0)
		// A letter half a point off its glyph (a twentieth of the type) needs a span per letter.
		const off = spanOf('abc')
		fitRun(off, run('abc', [10, 0, 0, 10, 50, 700]), [0, 15.5, 20, 30], box, letter, widths)
		expect(off.children).toHaveLength(3)
		expect(off.style.transform).toBe(`scale(${10 / 110})`)
	})

	test('a run in a joined script (Arabic) is only stretched, by its whole width as shaped: its letters change shape together', () => {
		// Each letter 50px alone; the word as shaped 160px.
		const shaped: Letters = { metrics: () => ({ ascent: 90, descent: 20 }), width: (_, text) => (text.length > 1 ? 160 : 50) }
		const span = spanOf('سلام')
		const word = { ...run('سلام', [10, 0, 0, 10, 50, 700], 'rtl'), width: 40 }
		expect(fitRun(span, word, [0, 5, 20, 30, 40], box, letter, shaped)).toBe(true)
		expect(span.children).toHaveLength(0)
		expect(span.style.transform).toBe(`scale(0.25, ${10 / 110})`)
	})

	test("edges that don't fit the run's text leave it as PDF.js laid it out", () => {
		const span = spanOf('iMi')
		expect(fitRun(span, run('iMi', [10, 0, 0, 10, 50, 700]), [0, 9, 21], box, letter, letters)).toBe(false)
		expect(span.children).toHaveLength(0)
	})
})

test("a string's characters are what a reader sees as one: accents with their letter, pairs of UTF-16 units whole", () => {
	expect(letterSpans('ab')).toEqual([
		[0, 1],
		[1, 2]
	])
	expect(letterSpans('e\u0301x')).toEqual([
		[0, 2],
		[2, 3]
	])
	expect(letterSpans('a😀')).toEqual([
		[0, 1],
		[1, 3]
	])
})
