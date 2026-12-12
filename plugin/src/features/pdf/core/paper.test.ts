import { describe, expect, test } from 'bun:test'
import { isDarkPaper, isScannedPage, luminance, paperColour, parseHex, ringPixels } from './paper'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const pixels = (...colours: [number, number, number, number?][]) => Uint8ClampedArray.from(colours.flatMap(([r, g, b, a = 255]) => [r, g, b, a]))

describe('paperColour', () => {
	test('the middle value per channel: a few letters on the border do not tint it', () => {
		const cream: [number, number, number] = [245, 240, 230]
		const border = pixels(cream, cream, cream, [0, 0, 0], cream, [20, 20, 20], cream)
		expect(paperColour(border)).toBe('#f5f0e6')
	})

	test('each channel on its own', () => {
		// Red 10, 20, 30 → 20; green 200, 100, 150 → 150; blue 30, 30, 90 → 30.
		expect(paperColour(pixels([10, 200, 30], [20, 100, 30], [30, 150, 90]))).toBe('#14961e')
	})

	test('an even count takes the mean of the two middle values', () => {
		expect(paperColour(pixels([0, 0, 0], [10, 10, 10], [20, 20, 20], [255, 255, 255]))).toBe('#0f0f0f')
	})

	test('transparent pixels are skipped; nothing left gives the fallback', () => {
		expect(paperColour(pixels([0, 0, 0, 0], [200, 200, 200]))).toBe('#c8c8c8')
		expect(paperColour(pixels([0, 0, 0, 0]))).toBe('#ffffff')
		expect(paperColour(new Uint8ClampedArray(0), '#f4ecd8')).toBe('#f4ecd8')
	})

	test('property: matches sorting each channel', () => {
		const random = seeded(13)
		for (let round = 0; round < 300; round++) {
			const colours = Array.from({ length: 1 + Math.floor(random() * 40) }, () => [0, 1, 2].map(() => Math.floor(random() * 256)) as [number, number, number])
			const middle = (values: number[]) => {
				const sorted = [...values].sort((a, b) => a - b)
				const n = sorted.length
				return n % 2 ? sorted[(n - 1) / 2] : Math.round((sorted[n / 2 - 1] + sorted[n / 2]) / 2)
			}
			const expected = '#' + [0, 1, 2].map((c) => middle(colours.map((col) => col[c])).toString(16).padStart(2, '0')).join('')
			expect(paperColour(pixels(...colours))).toBe(expected)
		}
	})
})

describe('ringPixels', () => {
	test('the ring around a box, clipped to the picture', () => {
		// A 5×5 picture whose pixel value is its index.
		const data = new Uint8ClampedArray(5 * 5 * 4)
		for (let i = 0; i < 25; i++) data.set([i, 0, 0, 255], i * 4)
		const ring = ringPixels({ data, width: 5, height: 5 }, { x: 1, y: 1, w: 3, h: 3 }, 1)
		const reds = [...ring].filter((_, i) => i % 4 === 0)
		expect(reds).toEqual([0, 1, 2, 3, 4, 5, 9, 10, 14, 15, 19, 20, 21, 22, 23, 24])
		// At the picture's corner only the inside part of the ring exists.
		expect(ringPixels({ data, width: 5, height: 5 }, { x: 0, y: 0, w: 2, h: 2 }, 1).length / 4).toBe(5)
	})
})

describe('dark paper', () => {
	test('white, cream and sepia are light; theme darks are dark', () => {
		for (const light of ['#ffffff', '#f5f0e6', '#f4ecd8', '#fff', '#c8c8c8']) expect(isDarkPaper(light)).toBe(false)
		for (const dark of ['#000000', '#1e1e1e', '#262626', '#333333', '#202020ff']) expect(isDarkPaper(dark)).toBe(true)
	})

	test('the threshold is where white and black ink contrast equally', () => {
		const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
		for (let v = 0; v < 256; v++) {
			const hex = '#' + v.toString(16).padStart(2, '0').repeat(3)
			const l = luminance(hex)
			expect(isDarkPaper(hex)).toBe(contrast(1, l) > contrast(l, 0))
		}
	})

	test('rejects what is not a hex colour', () => {
		for (const bad of ['white', '#12', '#gggggg', 'rgb(0,0,0)', '']) expect(() => parseHex(bad)).toThrow(RangeError)
		expect(parseHex('#0aF')).toEqual([0, 170, 255])
	})
})

describe('isScannedPage', () => {
	const page = { pageArea: 612 * 792 }

	test('no text and one picture covering 90% or more', () => {
		expect(isScannedPage({ ...page, textItems: 0, images: [{ w: 612, h: 792 }] })).toBe(true)
		expect(isScannedPage({ ...page, textItems: 0, images: [{ w: 612 * 0.9, h: 792 }] })).toBe(true)
		expect(isScannedPage({ ...page, textItems: 0, images: [{ w: 612 * 0.89, h: 792 }] })).toBe(false)
		// Several pictures that only together cover the page are not one scan.
		expect(isScannedPage({ ...page, textItems: 0, images: [{ w: 306, h: 792 }, { w: 306, h: 792 }] })).toBe(false)
	})

	test('text makes it a text page, unless the text is all invisible (an OCR layer)', () => {
		expect(isScannedPage({ ...page, textItems: 3, images: [{ w: 612, h: 792 }] })).toBe(false)
		expect(isScannedPage({ ...page, textItems: 300, visibleTextItems: 0, images: [{ w: 612, h: 792 }] })).toBe(true)
	})

	test('an empty page, or one with no area, is not a scan', () => {
		expect(isScannedPage({ ...page, textItems: 0, images: [] })).toBe(false)
		expect(isScannedPage({ pageArea: 0, textItems: 0, images: [{ w: 1, h: 1 }] })).toBe(false)
	})
})
