import { describe, expect, test } from 'bun:test'
import {
	applyHomography,
	applyScanFilter,
	blackAndWhiteFilter,
	type Corners,
	enhanceFilter,
	greyFilter,
	guessCorners,
	homography,
	orderCorners,
	outputSize,
	type Point,
	type RgbaImage,
	solveLinear,
	warpImage,
	warpSampler
} from './perspective'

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

/** The RGB of pixel (x, y). */
const px = (img: RgbaImage, x: number, y: number) => {
	const i = (y * img.width + x) * 4
	return [img.data[i], img.data[i + 1], img.data[i + 2]]
}

const close = (a: Point, b: Point, digits = 6) => {
	expect(a.x).toBeCloseTo(b.x, digits)
	expect(a.y).toBeCloseTo(b.y, digits)
}

/** Quadrant colours of the synthetic page: red top-left, green top-right, blue bottom-right, white bottom-left. */
const quadrant = (u: number, v: number): [number, number, number] => (v < 0.5 ? (u < 0.5 ? [255, 0, 0] : [0, 255, 0]) : u < 0.5 ? [255, 255, 255] : [0, 0, 255])

describe('solveLinear', () => {
	test('solves a small system exactly, pivoting past a zero on the diagonal', () => {
		// The first pivot is 0, so this fails without row swaps.
		const x = solveLinear(
			[
				[0, 2, 1],
				[1, 1, 1],
				[2, 1, 3]
			],
			[7, 6, 13]
		)
		expect(x[0]).toBeCloseTo(1)
		expect(x[1]).toBeCloseTo(2)
		expect(x[2]).toBeCloseTo(3)
	})

	test('refuses a singular system instead of returning noise', () => {
		expect(() =>
			solveLinear(
				[
					[1, 2],
					[2, 4]
				],
				[1, 2]
			)
		).toThrow()
	})
})

describe('homography', () => {
	test('sends each corner to its partner, and the centre of a square to the diagonals crossing', () => {
		const from = [
			{ x: 0, y: 0 },
			{ x: 1, y: 0 },
			{ x: 1, y: 1 },
			{ x: 0, y: 1 }
		]
		const to = [
			{ x: 10, y: 20 },
			{ x: 110, y: 5 },
			{ x: 130, y: 160 },
			{ x: 0, y: 140 }
		]
		const h = homography(from, to)
		for (let i = 0; i < 4; i++) close(applyHomography(h, from[i]), to[i])
		// Projective maps keep straight lines, so the square's centre lands where the quad's diagonals cross.
		const centre = applyHomography(h, { x: 0.5, y: 0.5 })
		const [a, b, c, d] = to
		// Intersection of a–c and b–d.
		const t = ((b.x - a.x) * (d.y - b.y) - (b.y - a.y) * (d.x - b.x)) / ((c.x - a.x) * (d.y - b.y) - (c.y - a.y) * (d.x - b.x))
		close(centre, { x: a.x + t * (c.x - a.x), y: a.y + t * (c.y - a.y) })
	})

	test('throws when three corners lie on one line', () => {
		const square = [
			{ x: 0, y: 0 },
			{ x: 1, y: 0 },
			{ x: 1, y: 1 },
			{ x: 0, y: 1 }
		]
		const flat = [
			{ x: 0, y: 0 },
			{ x: 5, y: 0 },
			{ x: 10, y: 0 },
			{ x: 0, y: 10 }
		]
		expect(() => homography(square, flat)).toThrow()
		expect(() => homography(square.slice(0, 3), flat.slice(0, 3))).toThrow()
	})
})

describe('outputSize and guessCorners', () => {
	test('takes the longer of each pair of opposite edges', () => {
		const corners: Corners = [
			{ x: 0, y: 0 },
			{ x: 100, y: 0 },
			{ x: 120, y: 200 },
			{ x: -20, y: 200 }
		]
		expect(outputSize(corners)).toEqual({ width: 140, height: Math.round(Math.hypot(20, 200)) })
	})

	test('never returns a zero size, even for corners piled on one spot', () => {
		const p = { x: 5, y: 5 }
		expect(outputSize([p, p, p, p])).toEqual({ width: 1, height: 1 })
	})

	test('the guess is an inset rectangle in reading order, and a silly inset is clamped', () => {
		expect(guessCorners(200, 100, 0.1)).toEqual([
			{ x: 20, y: 10 },
			{ x: 180, y: 10 },
			{ x: 180, y: 90 },
			{ x: 20, y: 90 }
		])
		const [tl, tr] = guessCorners(200, 100, 3)
		expect(tl.x).toBeLessThan(tr.x)
	})
})

describe('orderCorners', () => {
	test('puts shuffled handles back in reading order', () => {
		const tl = { x: 12, y: 8 }
		const tr = { x: 190, y: 20 }
		const br = { x: 180, y: 260 }
		const bl = { x: 5, y: 240 }
		expect(orderCorners([br, tl, bl, tr])).toEqual([tl, tr, br, bl])
		expect(orderCorners([bl, br, tr, tl])).toEqual([tl, tr, br, bl])
	})
})

describe('warpSampler', () => {
	test('maps output pixel centres onto the quad, corners at the extreme pixels', () => {
		const corners: Corners = [
			{ x: 10, y: 10 },
			{ x: 110, y: 10 },
			{ x: 110, y: 60 },
			{ x: 10, y: 60 }
		]
		// An axis-aligned quad of the output's own size is a pure translation.
		const sample = warpSampler(corners, { width: 100, height: 50 })
		close(sample(0, 0), { x: 10.5, y: 10.5 })
		close(sample(99, 49), { x: 109.5, y: 59.5 })
	})
})

describe('warpImage', () => {
	test('corners on the photo edges give back the photo unchanged', () => {
		const src = image(8, 6, (x, y) => [x * 30, y * 40, (x + y) * 10])
		const out = warpImage(src, [
			{ x: 0, y: 0 },
			{ x: 8, y: 0 },
			{ x: 8, y: 6 },
			{ x: 0, y: 6 }
		])
		expect(out.width).toBe(8)
		expect(out.height).toBe(6)
		expect([...out.data]).toEqual([...src.data])
	})

	test('straightens a page photographed in perspective: each quadrant comes back in its place', () => {
		// The page is drawn onto the photo through a known projective map, as a camera would.
		const corners: Corners = [
			{ x: 30, y: 20 },
			{ x: 170, y: 40 },
			{ x: 150, y: 180 },
			{ x: 40, y: 160 }
		]
		const unit = [
			{ x: 0, y: 0 },
			{ x: 1, y: 0 },
			{ x: 1, y: 1 },
			{ x: 0, y: 1 }
		]
		const toPage = homography(corners, unit)
		const photo = image(200, 200, (x, y) => {
			const p = applyHomography(toPage, { x: x + 0.5, y: y + 0.5 })
			return p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1 ? [40, 40, 40] : quadrant(p.x, p.y)
		})
		const out = warpImage(photo, corners, { width: 100, height: 100 })
		// Sample well inside each quadrant; a wrong corner order would swap or mirror them.
		expect(px(out, 20, 20)).toEqual([255, 0, 0])
		expect(px(out, 80, 20)).toEqual([0, 255, 0])
		expect(px(out, 80, 80)).toEqual([0, 0, 255])
		expect(px(out, 20, 80)).toEqual([255, 255, 255])
		// No dark background leaks into the page, even at its corners.
		for (const [x, y] of [
			[1, 1],
			[98, 1],
			[98, 98],
			[1, 98]
		])
			expect(Math.max(...px(out, x, y))).toBeGreaterThan(200)
	})

	test('interpolates between pixels rather than snapping to the nearest', () => {
		const src = image(2, 1, (x) => (x === 0 ? [0, 0, 0] : [200, 200, 200]))
		// One output pixel whose centre falls exactly between the two source pixel centres.
		const out = warpImage(
			src,
			[
				{ x: 0.5, y: 0 },
				{ x: 1.5, y: 0 },
				{ x: 1.5, y: 1 },
				{ x: 0.5, y: 1 }
			],
			{ width: 1, height: 1 }
		)
		expect(px(out, 0, 0)).toEqual([100, 100, 100])
	})

	test('corners outside the photo clamp to its edge instead of reading out of bounds', () => {
		const src = image(4, 4, () => [10, 20, 30])
		const out = warpImage(src, [
			{ x: -50, y: -50 },
			{ x: 60, y: -40 },
			{ x: 70, y: 70 },
			{ x: -40, y: 60 }
		])
		for (let i = 0; i < out.data.length; i += 4) expect([out.data[i], out.data[i + 1], out.data[i + 2]]).toEqual([10, 20, 30])
	})
})

describe('filters', () => {
	test('grey uses perceived lightness and keeps alpha', () => {
		const src = image(1, 1, () => [255, 0, 0])
		src.data[3] = 77
		const out = greyFilter(src)
		expect([...out.data]).toEqual([76, 76, 76, 77])
		// The source is never modified.
		expect(src.data[0]).toBe(255)
	})

	test('black and white keeps text black under a shadow that a global threshold would black out', () => {
		// Paper lightness falls from 240 on the left to 90 on the right; text is 60 darker than the paper.
		const width = 120
		const height = 60
		const paper = (x: number) => 240 - (150 * x) / width
		const isText = (x: number, y: number) => y >= 28 && y < 32 && x % 10 < 4
		const src = image(width, height, (x, y) => {
			const l = paper(x) - (isText(x, y) ? 60 : 0)
			return [l, l, l]
		})
		const out = blackAndWhiteFilter(src, { radius: 8 })
		let wrong = 0
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if ((px(out, x, y)[0] === 0) !== isText(x, y)) wrong++
		expect(wrong).toBe(0)
		// A single global threshold cannot do this: the shadowed paper is darker than the lit text.
		expect(paper(width - 1)).toBeLessThan(paper(0) - 60)
	})

	test('black and white leaves flat paper white rather than turning its grain into speckles', () => {
		const src = image(40, 40, (x, y) => {
			const l = 200 + ((x * 7 + y * 13) % 5)
			return [l, l, l]
		})
		const out = blackAndWhiteFilter(src)
		for (let i = 0; i < out.data.length; i += 4) expect(out.data[i]).toBe(255)
	})

	test('enhance stretches a dull, yellow-cast photo to white paper and black ink', () => {
		const src = image(100, 1, (x) => (x < 20 ? [70, 60, 40] : [210, 200, 150]))
		const out = enhanceFilter(src)
		expect(px(out, 0, 0)).toEqual([0, 0, 0])
		expect(px(out, 50, 0)).toEqual([255, 255, 255])
	})

	test('enhance leaves a blank photo alone instead of amplifying its noise', () => {
		const src = image(50, 1, (x) => [128 + (x % 3), 128, 128])
		const out = enhanceFilter(src)
		expect([...out.data]).toEqual([...src.data])
	})

	test('applyScanFilter dispatches by name and returns the same image for original', () => {
		const src = image(2, 2, () => [10, 200, 30])
		expect(applyScanFilter(src, 'original')).toBe(src)
		expect(px(applyScanFilter(src, 'grey'), 0, 0)[0]).toBe(px(greyFilter(src), 0, 0)[0])
	})
})
