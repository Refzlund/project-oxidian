import { expect, test } from 'bun:test'
import { highlightPaperOf, lightnessFlip, paperColour, paperFilter, paperOf, parseColour, type PaperFilter, type Rgb, type ThemeColours } from './paper'

/** Runs a colour (0–255) through a filter as the SVG filter would, in sRGB, rounded. */
function apply(filter: PaperFilter, colour: Rgb): Rgb {
	let c = colour.map((v) => v / 255)
	if (filter.matrix) {
		const m = filter.matrix
		c = [0, 1, 2].map((row) => m[row * 5] * c[0] + m[row * 5 + 1] * c[1] + m[row * 5 + 2] * c[2] + m[row * 5 + 4])
	}
	c = c.map((v) => Math.max(0, Math.min(1, v)))
	return c.map((v, i) => Math.round(255 * Math.max(0, Math.min(1, filter.slopes[i] * v + filter.intercepts[i])))) as Rgb
}

const dark: ThemeColours = { dark: true, background: [30, 30, 30], text: [218, 218, 218] }
const light: ThemeColours = { dark: false, background: [250, 248, 240], text: [34, 34, 34] }

test("Theme mode in a dark theme draws white paper in the background colour and black ink in the text colour", () => {
	const filter = paperFilter('theme', dark)!
	expect(apply(filter, [255, 255, 255])).toEqual(dark.background)
	expect(apply(filter, [0, 0, 0])).toEqual(dark.text)
	// Hue is kept: a strong blue stays blue (blue the largest channel), only lighter.
	const blue = apply(filter, [0, 0, 200])
	expect(blue[2]).toBeGreaterThan(blue[0])
	expect(blue[2]).toBeGreaterThan(blue[1])
})

test('the lightness flip turns white to black and black to white, and leaves mid grey', () => {
	const flip: PaperFilter = { matrix: lightnessFlip, slopes: [1, 1, 1], intercepts: [0, 0, 0] }
	expect(apply(flip, [255, 255, 255])).toEqual([0, 0, 0])
	expect(apply(flip, [0, 0, 0])).toEqual([255, 255, 255])
	expect(apply(flip, [128, 128, 128])).toEqual([127, 127, 127])
})

test('Theme mode in a light theme only swaps white for the background', () => {
	const filter = paperFilter('theme', light)!
	expect(filter.matrix).toBeNull()
	expect(apply(filter, [255, 255, 255])).toEqual(light.background)
	expect(apply(filter, [0, 0, 0])).toEqual([0, 0, 0])
})

test('Original has no filter, and Sepia warms white and black alike in either theme', () => {
	expect(paperFilter('original', dark)).toBeNull()
	const sepia = paperFilter('sepia', dark)!
	expect(paperFilter('sepia', light)).toEqual(sepia)
	const [r, , b] = apply(sepia, [255, 255, 255])
	expect(r).toBeGreaterThan(b)
	expect(apply(sepia, [255, 255, 255])).toEqual(paperColour('sepia', dark))
})

test("a highlight's palette is its paper's, with Sepia's its own in either theme", () => {
	expect(highlightPaperOf('sepia', true)).toBe('sepia')
	expect(highlightPaperOf('sepia', false)).toBe('sepia')
	expect(highlightPaperOf('theme', true)).toBe('dark')
	expect(highlightPaperOf('theme', false)).toBe('light')
	expect(highlightPaperOf('original', true)).toBe('light')
})

test("the paper is dark only in Theme mode in a dark theme, and a page's unrendered colour is its paper's", () => {
	expect(paperOf('theme', true)).toBe('dark')
	expect(paperOf('theme', false)).toBe('light')
	expect(paperOf('original', true)).toBe('light')
	expect(paperOf('sepia', true)).toBe('light')
	expect(paperColour('theme', dark)).toEqual(dark.background)
	expect(paperColour('original', dark)).toEqual([255, 255, 255])
})

test('computed colours are read in the forms browsers give them', () => {
	expect(parseColour('rgb(30, 30, 30)')).toEqual([30, 30, 30])
	expect(parseColour('rgba(255, 0, 10, 0.5)')).toEqual([255, 0, 10])
	expect(parseColour('rgb(1 2 3 / 50%)')).toEqual([1, 2, 3])
	expect(parseColour('#fff')).toEqual([255, 255, 255])
	expect(parseColour('#1e1e1e')).toEqual([30, 30, 30])
	expect(parseColour('hsl(0, 0%, 50%)')).toBeNull()
	expect(parseColour('')).toBeNull()
})
