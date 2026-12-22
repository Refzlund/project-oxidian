import { describe, expect, test } from 'bun:test'
import { cropImage, extractInk, inkBounds, isCutOut, removePaper } from './ink-extract'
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

/*
	Pictures as people have them. Each holds the same writing (`written`): three strokes, thin and thick, drawn on
	whatever the case is about. What's asked of each: the writing is kept, and hardly anything else is.
*/

const SIZE = { width: 400, height: 240 }

/** How much of the pixel (x, y) the writing covers, 0–1: a wave, a loop and a rule under them. */
function written(x: number, y: number): number {
	const wave = Math.abs(y - (110 + 34 * Math.sin(x / 17))) / Math.hypot(1, 2 * Math.cos(x / 17))
	const loop = Math.abs(Math.hypot(x - 250, y - 105) - 32)
	const from = Math.min(x >= 90 && x <= 210 ? wave : 99, loop, x >= 100 && x <= 300 ? Math.abs(y - 175) - 1 : 99)
	return Math.max(0, Math.min(1, 2.5 - from))
}

type Paint = (x: number, y: number) => [number, number, number]

/** The writing in `ink` over what `ground` paints, `depth` of it (a pencil barely marks the paper). */
const over = (ground: Paint, ink: [number, number, number], depth = 1) =>
	image(SIZE.width, SIZE.height, (x, y) => {
		const under = ground(x, y)
		const cover = written(x, y) * depth
		return under.map((c, i) => c * (1 - cover) + ink[i] * cover) as [number, number, number]
	})

/** A picture with the writing alone in it, the rest clear (black under it, as editors leave it). */
function cutOut(ink: [number, number, number]): RgbaImage {
	const data = new Uint8ClampedArray(SIZE.width * SIZE.height * 4)
	for (let y = 0; y < SIZE.height; y++)
		for (let x = 0; x < SIZE.width; x++) {
			const alpha = written(x, y)
			if (alpha) data.set([...ink, alpha * 255], (y * SIZE.width + x) * 4)
		}
	return { data, ...SIZE }
}

/** What of the writing was kept, and how much of the rest was: shares, 0–1. */
function graded(img: RgbaImage, strength?: number) {
	const out = removePaper(img, strength)
	let ink = 0
	let kept = 0
	let paper = 0
	let left = 0
	for (let y = 0; y < SIZE.height; y++)
		for (let x = 0; x < SIZE.width; x++) {
			const alpha = px(out, x, y)[3] / 255
			if (written(x, y) === 1) {
				ink++
				kept += alpha
			} else if (written(x, y) === 0) {
				paper++
				if (alpha > 0.25) left++
			}
		}
	return { kept: kept / ink, left: left / paper }
}

/** Paper's grain, the same every time. */
const grain = (x: number, y: number) => ((x * 7919 + y * 104729) % 11) - 5
const white: Paint = (x, y) => [240 + grain(x, y), 238 + grain(x, y), 232 + grain(x, y)]
/** A shadow falling over the picture, softly, down to under half the light. */
const shaded: Paint = (x, y) => white(x, y).map((c) => c * (1 - 0.6 / (1 + Math.exp((x - 200) / 25)))) as [number, number, number]
/** The paper on a dark wooden table, a little askew, seen all round it. */
const onTable: Paint = (x, y) => (x + y * 0.06 > 46 && x + y * 0.06 < 366 && y - x * 0.06 > 18 && y - x * 0.06 < 203 ? white(x, y) : [70 + 25 * Math.sin(y / 3), 45 + 15 * Math.sin(y / 3), 30])

describe('pictures as people have them', () => {
	const cases: [string, RgbaImage][] = [
		['a cut-out with dark ink', cutOut([20, 20, 30])],
		['a cut-out with black ink', cutOut([0, 0, 0])],
		['a cut-out with coloured ink', cutOut([30, 80, 220])],
		['a cut-out with white ink', cutOut([255, 255, 255])],
		['red ink', over(white, [225, 60, 60])],
		['light ink on dark paper', over((x, y) => [30 + grain(x, y), 32, 40], [240, 240, 235])],
		['a faint pencil', over(white, [120, 120, 120], 0.45)],
		['a shadow over half of it', over(shaded, [25, 30, 60])],
		['the table around the paper', over(onTable, [25, 30, 90])],
		['a dark table, and a shadow over most of the paper', over((x, y) => onTable(x, y).map((c) => c * (1 - 0.65 / (1 + Math.exp((x - 280) / 25)))) as [number, number, number], [5, 6, 18])],
		['a dim photo', over((x, y) => white(x, y).map((c) => c * 0.35) as [number, number, number], [12, 12, 20])]
	]
	test.each(cases)('%s: the writing is kept, the rest is clear', (_, picture) => {
		const { kept, left } = graded(picture)
		expect(kept).toBeGreaterThan(0.85)
		expect(left).toBeLessThan(0.01)
		expect(extractInk(picture)).not.toBeNull()
	})

	test('ink comes out dark, whatever it was: a signature goes onto light pages', () => {
		for (const [, picture] of cases) {
			const out = removePaper(picture)
			const [r, g, b] = px(out, 200, 175)
			// (A pencil is as pale as it was, 184.)
			expect(Math.min(r, g, b)).toBeLessThan(190)
		}
	})

	test('a soft edge holds no paper: nothing pale surrounds the ink on a dark page', () => {
		const out = removePaper(over(white, [20, 20, 30]))
		for (let y = 170; y < 180; y++) {
			const [r, , , alpha] = px(out, 200, y)
			if (alpha > 25) expect(r).toBeLessThan(90)
		}
	})

	test('the crop is the writing, not the table or the shadow', () => {
		for (const picture of [cases[7][1], cases[8][1]]) {
			const ink = extractInk(picture, { margin: 0 })!
			expect(Math.abs(ink.x - 88)).toBeLessThan(8)
			expect(Math.abs(ink.image.width - 212)).toBeLessThan(12)
		}
	})

	test('more strength keeps fainter ink, less of it only the darkest', () => {
		const ghost = over(white, [120, 120, 120], 0.12)
		expect(graded(ghost, 0.2).kept).toBeLessThan(0.05)
		expect(graded(ghost, 1).kept).toBeGreaterThan(0.6)
	})

	test('a picture of something else gives null, so it’s kept as it is', () => {
		expect(extractInk(image(200, 120, (x, y) => ((x >> 5) + (y >> 5)) % 2 ? [40, 90, 160] : [220, 180, 90]))).toBeNull()
		// (A white picture, and one that's clear all through.)
		expect(extractInk(image(60, 40, () => [255, 255, 255]))).toBeNull()
		expect(extractInk({ data: new Uint8ClampedArray(60 * 40 * 4), width: 60, height: 40 })).toBeNull()
	})
})

test('isCutOut: clear along most of its edge', () => {
	expect(isCutOut(cutOut([0, 0, 0]))).toBe(true)
	expect(isCutOut(signature())).toBe(false)
	expect(isCutOut({ data: new Uint8ClampedArray([0, 0, 0, 0]), width: 1, height: 1 })).toBe(true)
})
