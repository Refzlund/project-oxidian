import { describe, expect, test } from 'bun:test'
import type { DrawingElement } from '@oxidian/drawing/model'
import {
	applyMatrix,
	displayMatrix,
	displaySize,
	elementToCanvas,
	elementToUser,
	invertMatrix,
	multiplyMatrix,
	quarter,
	rectToDisplay,
	rectToUser,
	toDisplay,
	toUser,
	turnOf,
	visibleBox,
	type Matrix,
	type Quarter
} from './coords'
import type { PageGeometry, UserRect } from './types'

/** A small seeded random source, so property loops are repeatable. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const quarters: Quarter[] = [0, 90, 180, 270]
const rad = (degrees: number) => (degrees * Math.PI) / 180
const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps

/**
 * Oracle 1, by geometry: draw the visible box unrotated (y down from its top), then turn the picture
 * clockwise about its centre by the total rotation, and put the turned box's top-left at the origin.
 */
function byTurningAboutCentre(g: PageGeometry, view: number, p: { x: number; y: number }) {
	const [l, b, r, t] = visibleBox(g)
	const w = r - l
	const h = t - b
	const turn = rad(quarter(g.rotate + view))
	const vx = p.x - l - w / 2
	const vy = t - p.y - h / 2
	// Clockwise on screen, where y points down.
	const rx = vx * Math.cos(turn) - vy * Math.sin(turn)
	const ry = vx * Math.sin(turn) + vy * Math.cos(turn)
	const turned = quarter(g.rotate + view) % 180 !== 0
	return { x: rx + (turned ? h : w) / 2, y: ry + (turned ? w : h) / 2 }
}

/** Oracle 2: PDF.js's own viewport transform at scale 1 (`PageViewport` in display_utils.js). */
function pdfJsViewport(viewBox: UserRect, rotation: number): Matrix {
	const centerX = (viewBox[2] + viewBox[0]) / 2
	const centerY = (viewBox[3] + viewBox[1]) / 2
	const [rotateA, rotateB, rotateC, rotateD] = ({ 0: [1, 0, 0, -1], 90: [0, 1, 1, 0], 180: [-1, 0, 0, 1], 270: [0, -1, -1, 0] } as Record<number, number[]>)[quarter(rotation)]
	const offsetCanvasX = rotateA === 0 ? Math.abs(centerY - viewBox[1]) : Math.abs(centerX - viewBox[0])
	const offsetCanvasY = rotateA === 0 ? Math.abs(centerX - viewBox[0]) : Math.abs(centerY - viewBox[1])
	return {
		a: rotateA,
		b: rotateB,
		c: rotateC,
		d: rotateD,
		e: offsetCanvasX - rotateA * centerX - rotateC * centerY,
		f: offsetCanvasY - rotateB * centerX - rotateD * centerY
	}
}

/** Random page geometries, with media boxes that don't start at 0,0 and crops that stick out. */
function randomGeometry(random: () => number): PageGeometry {
	const x = Math.round(random() * 200 - 100)
	const y = Math.round(random() * 200 - 100)
	const media: UserRect = [x, y, x + 200 + Math.round(random() * 600), y + 200 + Math.round(random() * 800)]
	const crop: UserRect = random() < 0.3 ? media : [media[0] + Math.round(random() * 50) - 10, media[1] + Math.round(random() * 50), media[2] - Math.round(random() * 50), media[3] - Math.round(random() * 50) + 10]
	return { mediaBox: media, cropBox: crop, rotate: quarters[Math.floor(random() * 4)] }
}

describe('the display matrix', () => {
	test("the design's /Rotate 90 example: a note right of the page on screen is above the box's top", () => {
		const g: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 90 }
		const m = displayMatrix(g)
		expect(displaySize(g)).toEqual({ w: 792, h: 612 })
		const threeCm = (3 / 2.54) * 72
		const user = toUser(m, { x: 792 + threeCm, y: 306 })
		expect(user.y - 792).toBeCloseTo(threeCm, 9)
		expect(user.y - 792).toBeCloseTo(85.04, 2)
		expect(user.x).toBeCloseTo(306, 9)
		// Expected values computed from the transform, not copied from the prose.
		const expected = byTurningAboutCentre(g, 0, user)
		expect(expected.x).toBeCloseTo(792 + threeCm, 9)
	})

	test('/Rotate 0 is a flip about the top, origin at the crop box corner', () => {
		const g: PageGeometry = { mediaBox: [-20, 30, 592, 822], cropBox: [0, 50, 500, 800], rotate: 0 }
		const m = displayMatrix(g)
		expect(toDisplay(m, { x: 0, y: 800 })).toEqual({ x: 0, y: 0 })
		expect(toDisplay(m, { x: 500, y: 50 })).toEqual({ x: 500, y: 750 })
		expect(displaySize(g)).toEqual({ w: 500, h: 750 })
	})

	test('the crop box is clipped to the media box', () => {
		expect(visibleBox({ mediaBox: [0, 0, 600, 800], cropBox: [-50, 100, 700, 900], rotate: 0 })).toEqual([0, 100, 600, 800])
		expect(visibleBox({ mediaBox: [0, 0, 600, 800], cropBox: [700, 900, 800, 1000], rotate: 0 })).toEqual([0, 0, 600, 800])
		expect(visibleBox({ mediaBox: [600, 800, 0, 0], cropBox: [600, 800, 0, 0], rotate: 0 })).toEqual([0, 0, 600, 800])
	})

	test('property: matches turning about the centre and PDF.js, for every rotation and view rotation', () => {
		const random = seeded(5)
		for (let round = 0; round < 400; round++) {
			const g = randomGeometry(random)
			const view = quarters[Math.floor(random() * 4)]
			const m = displayMatrix(g, view)
			const pdfJs = pdfJsViewport(visibleBox(g), g.rotate + view)
			for (const key of ['a', 'b', 'c', 'd', 'e', 'f'] as const) expect(close(m[key], pdfJs[key])).toBe(true)
			const size = displaySize(g, view)
			for (let k = 0; k < 5; k++) {
				const p = { x: random() * 1400 - 400, y: random() * 1600 - 400 }
				const d = toDisplay(m, p)
				const want = byTurningAboutCentre(g, view, p)
				expect(close(d.x, want.x, 1e-7) && close(d.y, want.y, 1e-7)).toBe(true)
				const back = toUser(m, d)
				expect(close(back.x, p.x) && close(back.y, p.y)).toBe(true)
			}
			// The visible box fills exactly [0, w] × [0, h] once shown.
			expect(rectToDisplay(m, visibleBox(g))).toEqual({ x: 0, y: 0, w: size.w, h: size.h })
		}
	})

	test('rectangles go there and back', () => {
		const random = seeded(9)
		for (let round = 0; round < 300; round++) {
			const g = randomGeometry(random)
			const m = displayMatrix(g, quarters[round % 4])
			const x = random() * 500
			const y = random() * 700
			const rect: UserRect = [x, y, x + random() * 100, y + random() * 100]
			const back = rectToUser(m, rectToDisplay(m, rect))
			back.forEach((n, i) => expect(close(n, rect[i])).toBe(true))
		}
	})

	test('matrix helpers', () => {
		const m: Matrix = { a: 2, b: 1, c: -1, d: 3, e: 5, f: -7 }
		const id = multiplyMatrix(m, invertMatrix(m))
		expect([id.a, id.b, id.c, id.d, id.e, id.f].map((n) => Math.round(n * 1e12) / 1e12)).toEqual([1, 0, 0, 1, 0, 0])
		expect(applyMatrix(multiplyMatrix(m, m), { x: 1, y: 2 })).toEqual(applyMatrix(m, applyMatrix(m, { x: 1, y: 2 })))
		expect(() => invertMatrix({ a: 1, b: 2, c: 2, d: 4, e: 0, f: 0 })).toThrow(RangeError)
		expect(quarter(-90)).toBe(270)
		expect(quarter(450)).toBe(90)
		expect(() => quarter(45)).toThrow(RangeError)
		expect(() => turnOf({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })).toThrow(RangeError)
		expect(quarters.map((r) => turnOf(displayMatrix({ mediaBox: [0, 0, 10, 20], cropBox: [0, 0, 10, 20], rotate: r })))).toEqual([0, 90, 180, 270])
	})
})

/*
	Elements: the stored shape and the drawn shape must be the same shape. Each point of an element is placed
	in its own space (canvas: y down, angle clockwise on screen; user: y up, angle clockwise as seen on the
	page shown without rotation) and compared through the page transform.
*/

/** Absolute canvas positions of local canvas points (relative to the box's top-left, y down). */
function onCanvas(el: DrawingElement, local: number[][]) {
	const cx = el.x + el.w / 2
	const cy = el.y + el.h / 2
	const a = rad(el.angle ?? 0)
	return local.map(([px, py]) => {
		const dx = el.x + px - cx
		const dy = el.y + py - cy
		return { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a) }
	})
}

/** Absolute user-space positions of local user points (relative to the box's bottom-left, y up). */
function inUserSpace(el: DrawingElement, local: number[][]) {
	const cx = el.x + el.w / 2
	const cy = el.y + el.h / 2
	// Clockwise as seen on an unrotated page is a negative turn where y points up.
	const a = -rad(el.angle ?? 0)
	return local.map(([px, py]) => {
		const dx = el.x + px - cx
		const dy = el.y + py - cy
		return { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a) }
	})
}

function randomElement(random: () => number, i: number): DrawingElement {
	const kind = ['rectangle', 'text', 'line', 'stroke'][i % 4]
	const base = {
		id: `e${i}`,
		x: random() * 700 - 100,
		y: random() * 900 - 100,
		w: random() * 200,
		h: random() * 150,
		stroke: 'red',
		page: 3,
		map: 1,
		...(random() < 0.6 ? { angle: random() * 720 - 360 } : {})
	}
	if (kind === 'line') return { ...base, type: 'line', points: [[0, 0], [base.w, base.h], [base.w / 2, random() * base.h]] } as DrawingElement
	if (kind === 'stroke') {
		const points = Array.from({ length: 6 }, (_, k) => (k === 3 ? [random() * base.w, random() * base.h, random(), 1] : [random() * base.w, random() * base.h, random()]))
		return { ...base, type: 'stroke', size: 2, points } as unknown as DrawingElement
	}
	return { ...base, type: kind, ...(kind === 'text' ? { text: 'Note' } : {}) } as DrawingElement
}

/** Equal within 1e-9 in every number, with an angle of 0 the same as none (as the drawing format writes it). */
function expectSameElement(actual: DrawingElement, expected: DrawingElement) {
	const strip = (el: DrawingElement) => {
		const { angle, ...rest } = el
		return { rest, angle: angle ?? 0 }
	}
	const a = strip(actual)
	const b = strip(expected)
	expect(close(a.angle, b.angle)).toBe(true)
	const numbersClose = (x: unknown, y: unknown): boolean =>
		typeof x === 'number' && typeof y === 'number'
			? close(x, y)
			: Array.isArray(x) && Array.isArray(y)
				? x.length === y.length && x.every((v, i) => numbersClose(v, y[i]))
				: JSON.stringify(x) === JSON.stringify(y)
	expect(Object.keys(a.rest).sort()).toEqual(Object.keys(b.rest).sort())
	for (const key of Object.keys(b.rest)) expect(numbersClose((a.rest as Record<string, unknown>)[key], (b.rest as Record<string, unknown>)[key])).toBe(true)
}

describe('elements', () => {
	test('property: there and back is exact for every rotation and view rotation', () => {
		const random = seeded(21)
		let i = 0
		for (const rotate of quarters) {
			for (const view of quarters) {
				for (let round = 0; round < 60; round++) {
					const g = { ...randomGeometry(random), rotate }
					const m = displayMatrix(g, view)
					const origin = { x: random() * 5000 - 2500, y: random() * 50000 }
					const el = randomElement(random, i++)
					expectSameElement(elementToUser(elementToCanvas(el, origin, m), origin, m), el)
					// And from the canvas side.
					expectSameElement(elementToCanvas(elementToUser(el, origin, m), origin, m), el)
				}
			}
		}
	})

	test('property: every point is drawn where the page transform puts it', () => {
		const random = seeded(33)
		let i = 0
		for (const rotate of quarters) {
			for (const view of quarters) {
				for (let round = 0; round < 40; round++) {
					const g = { ...randomGeometry(random), rotate }
					const m = displayMatrix(g, view)
					const origin = { x: random() * 1000, y: random() * 1000 }
					const stored = randomElement(random, i++)
					const drawn = elementToCanvas(stored, origin, m)
					// Points for paths and strokes; the four corners for boxes.
					const userLocal = Array.isArray(stored.points) ? (stored.points as number[][]) : [[0, 0], [stored.w, 0], [stored.w, stored.h], [0, stored.h]]
					const canvasLocal = Array.isArray(drawn.points) ? (drawn.points as number[][]) : userLocal.map(([x, y]) => [x, stored.h - y])
					const want = inUserSpace(stored, userLocal).map((p) => {
						const d = applyMatrix(m, p)
						return { x: d.x + origin.x, y: d.y + origin.y }
					})
					const got = onCanvas(drawn, canvasLocal)
					got.forEach((p, k) => expect(close(p.x, want[k].x, 1e-7) && close(p.y, want[k].y, 1e-7)).toBe(true))
					// A box keeps its own sides: only the angle takes the page's turn.
					expect(drawn.w).toBe(stored.w)
					expect(drawn.h).toBe(stored.h)
				}
			}
		}
	})

	test('a text box written upright on a /Rotate 90 page is stored turned back, and turns with the page', () => {
		const g: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 90 }
		const m = displayMatrix(g)
		const drawn = { id: 't', type: 'text', x: 100, y: 50, w: 200, h: 40, text: 'Hi' } as DrawingElement
		const stored = elementToUser(drawn, { x: 0, y: 0 }, m)
		expect(stored.angle).toBe(-90)
		expect([stored.w, stored.h]).toEqual([200, 40])
		// Shown again on the same page it is upright.
		expect(elementToCanvas(stored, { x: 0, y: 0 }, m).angle).toBeUndefined()
		// If a page tool sets /Rotate to 0, the text turns with the page.
		expect(elementToCanvas(stored, { x: 0, y: 0 }, displayMatrix({ ...g, rotate: 0 })).angle).toBe(-90)
	})

	test('other fields are kept and the input is not changed', () => {
		const m = displayMatrix({ mediaBox: [0, 0, 100, 100], cropBox: [0, 0, 100, 100], rotate: 180 })
		const el = { id: 's', type: 'stroke', x: 1, y: 2, w: 3, h: 4, size: 2, points: [[1, 1, 0.5]], page: 2, map: 0, future: { a: 1 } } as unknown as DrawingElement
		const copy = JSON.parse(JSON.stringify(el))
		const drawn = elementToCanvas(el, { x: 10, y: 20 }, m)
		expect(el).toEqual(copy)
		expect(drawn).toMatchObject({ page: 2, map: 0, size: 2, future: { a: 1 } })
	})
})
