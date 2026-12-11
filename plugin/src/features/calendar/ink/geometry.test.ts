import { describe, expect, test } from 'bun:test'
import type { StrokeElement } from '@oxidian/drawing/model'
import { boundsOfStrokes, containFit, insidePolygon, inverseFit, lassoPicks, transformStroke } from './geometry'

/** A stroke along the given relative points, its corner at (x, y). */
const stroke = (id: string, x: number, y: number, points: [number, number][]): StrokeElement => ({
	id,
	type: 'stroke',
	x,
	y,
	w: Math.max(...points.map((p) => p[0])),
	h: Math.max(...points.map((p) => p[1])),
	points: points.map(([px, py]) => [px, py, 0.5]),
	size: 2
})

describe('contain', () => {
	test('a tall day in a wide cell is scaled by height and centred across', () => {
		const fit = containFit({ w: 100, h: 200 }, { w: 170, h: 110 })
		expect(fit.scale).toBeCloseTo(0.55, 9)
		expect(fit.dx).toBeCloseTo(57.5, 9)
		expect(fit.dy).toBeCloseTo(0, 9)
	})

	test('a wide day in a tall cell is scaled by width and centred down', () => {
		expect(containFit({ w: 100, h: 50 }, { w: 100, h: 250 })).toEqual({ scale: 1, dx: 0, dy: 100 })
	})

	test('a stroke taken there and back is where it started, its thickness too', () => {
		const s = stroke('a', 12, 30, [[0, 0], [20, 10]])
		const fit = containFit({ w: 100, h: 243 }, { w: 100, h: 64 })
		const back = transformStroke(transformStroke(s, fit), inverseFit(fit))
		expect(back.x).toBeCloseTo(12, 2)
		expect(back.y).toBeCloseTo(30, 2)
		expect(back.size).toBeCloseTo(2, 2)
		expect(back.points[1][0]).toBeCloseTo(20, 2)
	})
})

describe('the lasso', () => {
	const square = [
		[0, 0],
		[50, 0],
		[50, 50],
		[0, 50]
	]

	test('inside and outside a loop', () => {
		expect(insidePolygon(square, 25, 25)).toBe(true)
		expect(insidePolygon(square, 75, 25)).toBe(false)
	})

	test('catches strokes with at least half their points inside', () => {
		const inside = stroke('in', 10, 10, [[0, 0], [10, 10]])
		const half = stroke('half', 40, 10, [[0, 0], [20, 0]])
		const outside = stroke('out', 60, 60, [[0, 0], [5, 5]])
		expect([...lassoPicks(square, [inside, half, outside])].sort()).toEqual(['half', 'in'])
		expect(lassoPicks(square.slice(0, 2), [inside]).size).toBe(0)
	})

	test('the box around the picked strokes', () => {
		expect(boundsOfStrokes([stroke('a', 10, 10, [[0, 0], [10, 10]]), stroke('b', 40, 5, [[0, 0], [20, 0]])])).toEqual({ x: 10, y: 5, w: 50, h: 15 })
		expect(boundsOfStrokes([])).toBeNull()
	})
})
