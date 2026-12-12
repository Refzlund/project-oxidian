import { describe, expect, test } from 'bun:test'
import { cropImage, estimatePaper, extractInk, inkBounds, removePaper } from './ink-extract'
import type { RgbaImage } from './perspective'

/** A width × height image whose every pixel is `paint(x, y)` (RGB; alpha 255). */
function image(width: number, height: number, paint: (x: number, y: number) => [number, number, number]): RgbaImage {
	const data = new Uint8ClampedArray(width * height * 4)
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const [r, g, b] = paint(x, y)
			data.set([r, g, b, 255], (y * width + x) * 4)
		}
	return { data, width, height }
}

/** The RGBA of pixel (x, y). */
const px = (img: RgbaImage, x: number, y: number) => {
	const i = (y * img.width + x) * 4
	return [...img.data.subarray(i, i + 4)]
}

const PAPER: [number, number, number] = [235, 228, 205]
const INK: [number, number, number] = [30, 40, 140]

/** Cream paper with a blue stroke across rows 18–21 from x 15 to 64, plus a lighter anti-aliased row above and below. */
const signature = () =>
	image(80, 40, (x, y) => {
		const inStroke = x >= 15 && x < 65
		if (inStroke && y >= 18 && y < 22) return INK
		if (inStroke && (y === 17 || y === 22)) return [(PAPER[0] + INK[0]) / 2, (PAPER[1] + INK[1]) / 2, (PAPER[2] + INK[2]) / 2]
		// Paper grain: a few levels of noise that must not survive as ink.
		const grain = (x * 31 + y * 17) % 7
		return [PAPER[0] - grain, PAPER[1] - grain, PAPER[2] - grain]
	})

describe('estimatePaper', () => {
	test('reads the paper from the border even when ink runs off one edge', () => {
		const img = image(50, 50, (x, y) => (y >= 20 && y < 25 ? INK : PAPER))
		expect(estimatePaper(img)).toEqual(PAPER)
	})

	test('a one-pixel photo still has a border', () => {
		expect(estimatePaper(image(1, 1, () => [9, 8, 7]))).toEqual([9, 8, 7])
	})
})

describe('removePaper', () => {
	test('paper and its grain go fully transparent, ink stays opaque and keeps its colour', () => {
		const out = removePaper(signature())
		expect(px(out, 2, 2)[3]).toBe(0)
		expect(px(out, 70, 35)[3]).toBe(0)
		expect(px(out, 40, 19)).toEqual([...INK, 255])
	})

	test('the stroke edge is soft: partly transparent, not cut out or left solid', () => {
		const out = removePaper(signature())
		const edge = px(out, 40, 17)[3]
		expect(edge).toBeGreaterThan(0)
		expect(edge).toBeLessThan(255)
	})

	test('an alpha the photo already had is kept, never raised', () => {
		const img = signature()
		img.data[(19 * img.width + 40) * 4 + 3] = 100
		expect(px(removePaper(img), 40, 19)[3]).toBe(100)
	})

	test('a given paper colour wins over the estimate', () => {
		// Called with dark "paper", the cream background is LIGHTER than it, so nothing counts as ink.
		const out = removePaper(signature(), { paper: [20, 20, 20] })
		for (let i = 3; i < out.data.length; i += 4) expect(out.data[i]).toBe(0)
	})

	test('the source photo is not modified', () => {
		const img = signature()
		const before = [...img.data]
		removePaper(img)
		expect([...img.data]).toEqual(before)
	})
})

describe('inkBounds and cropImage', () => {
	test('bounds hold exactly the opaque pixels; a faint speck does not count', () => {
		const out = removePaper(signature())
		out.data[(2 * out.width + 2) * 4 + 3] = 20
		expect(inkBounds(out)).toEqual({ x: 15, y: 17, width: 50, height: 6 })
	})

	test('a blank image has no bounds', () => {
		expect(inkBounds(removePaper(image(10, 10, () => PAPER)))).toBeNull()
	})

	test('crop clips to the image and copies the right pixels', () => {
		const img = image(4, 3, (x, y) => [x, y, 0])
		const out = cropImage(img, { x: 2, y: 1, width: 10, height: 10 })
		expect(out.width).toBe(2)
		expect(out.height).toBe(2)
		expect(px(out, 0, 0)).toEqual([2, 1, 0, 255])
		expect(px(out, 1, 1)).toEqual([3, 2, 0, 255])
		expect(cropImage(img, { x: 9, y: 9, width: 2, height: 2 }).data.length).toBe(0)
	})
})

describe('extractInk', () => {
	test('crops to the ink plus a margin and reports where the crop sat', () => {
		const result = extractInk(signature(), { margin: 3 })
		expect(result).not.toBeNull()
		expect(result?.x).toBe(12)
		expect(result?.y).toBe(14)
		expect(result?.image.width).toBe(56)
		expect(result?.image.height).toBe(12)
		// The margin is transparent and the ink sits at the margin's offset.
		expect(px(result!.image, 0, 0)[3]).toBe(0)
		expect(px(result!.image, 3 + 10, 3 + 2)).toEqual([...INK, 255])
	})

	test('a margin running past the photo edge is clipped, not padded with garbage', () => {
		const img = image(20, 20, (x, y) => (x < 3 && y < 3 ? INK : PAPER))
		const result = extractInk(img, { margin: 10 })
		expect(result?.x).toBe(0)
		expect(result?.y).toBe(0)
		expect(result?.image.width).toBe(13)
	})

	test('a photo of blank paper gives null', () => {
		expect(extractInk(image(30, 30, () => PAPER))).toBeNull()
	})
})
