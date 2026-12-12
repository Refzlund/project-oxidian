/*
	Interpolation graded by hand-worked values, by what each method must reproduce exactly (a polynomial
	through enough points, a line by every method), and by the natural spline's defining properties: it
	passes through the points, joins with equal slope and curvature, and has no curvature at its ends.
*/

import { describe, expect, test } from 'bun:test'
import { interpolant, type Interpolant, type InterpolationMethod } from './interpolate'

/** The curve, failing the test when there is none. */
function curve(xs: number[], ys: number[], method: InterpolationMethod): Interpolant {
	const made = interpolant(xs, ys, method)
	if (typeof made !== 'function') throw new Error(JSON.stringify(made))
	return made
}

describe('linear', () => {
	test("the task's example shape: between two points, and exactly the data at a data point", () => {
		const f = curve([1, 2, 3, 4], [10, 20, 40, 80], 'linear')
		expect(f(3.5)).toBe(60)
		expect(f(2)).toBe(20)
		expect(f(1.25)).toBe(12.5)
	})

	test('the points may come in any order; past the ends the end lines go on', () => {
		const f = curve([3, 1, 2], [40, 10, 20], 'linear')
		expect(f(2.5)).toBe(30)
		expect(f(0)).toBe(0)
		expect(f(5)).toBe(80)
	})
})

describe('polynomial', () => {
	test('through n points it is the polynomial of degree n − 1: x³ from four of its points', () => {
		const xs = [-1, 0, 2, 3]
		const f = curve(
			xs,
			xs.map((x) => x ** 3),
			'polynomial'
		)
		for (const t of [-2, 0.5, 1, 2.5, 10]) expect(f(t)).toBeCloseTo(t ** 3, 10)
	})

	test('hand-worked: through (0, 1), (1, 3), (2, 7) is x² + x + 1', () => {
		const f = curve([0, 1, 2], [1, 3, 7], 'polynomial')
		expect(f(1.5)).toBeCloseTo(4.75, 14)
		expect(f(3)).toBeCloseTo(13, 13)
		expect(f(1)).toBe(3)
	})

	test('many points far from 0 neither overflow nor underflow the weights', () => {
		const xs = Array.from({ length: 60 }, (_, i) => 1e6 + i * 1e-3)
		const f = curve(
			xs,
			xs.map((x) => 2 * (x - 1e6) + 5),
			'polynomial'
		)
		expect(f(1e6 + 0.0305)).toBeCloseTo(5.061, 6)
	})

	test('where rounding in the data would swamp the reading (many equal steps, near the ends) it has no value', () => {
		// 50 points on y = x: read at 1.5 the true polynomial is 1.5; unguarded, the barycentric sum gave 1.49902.
		const xs = Array.from({ length: 50 }, (_, i) => i + 1)
		const f = curve(xs, xs, 'polynomial')
		expect(f(1.5)).toBeNaN()
		expect(f(25.5)).toBeCloseTo(25.5, 6)
		// Few points read anywhere, ends included, keep their value.
		const few = curve([0, 1, 2, 3, 4], [0, 1, 4, 9, 16], 'polynomial')
		for (const t of [0.01, 3.99, 5]) expect(few(t)).toBeCloseTo(t * t, 10)
	})

	test('more points than the polynomial takes are refused', () => {
		const xs = Array.from({ length: 1001 }, (_, i) => i)
		expect(interpolant(xs, xs, 'polynomial')).toEqual({ problem: 'too-many', most: 1000 })
	})
})

describe('natural cubic spline', () => {
	test('hand-worked: through (0, 0), (1, 1), (2, 0) the middle curvature is −3, so S(0.5) is 0.6875', () => {
		const f = curve([0, 1, 2], [0, 1, 0], 'spline')
		expect(f(0.5)).toBeCloseTo(0.6875, 14)
		expect(f(1.5)).toBeCloseTo(0.6875, 14)
	})

	test('through its points, with equal slope and curvature where pieces join and none at the ends', () => {
		const xs = [0, 0.7, 1.5, 2, 3.2, 4]
		const ys = [1, -0.5, 2, 2.2, 0, 1.3]
		const f = curve(xs, ys, 'spline')
		xs.forEach((x, i) => expect(f(x)).toBe(ys[i]))
		const d = 1e-5
		const slope = (t: number, side: -1 | 1) => (side * (f(t + side * d) - f(t))) / d
		const curvature = (t: number, side: -1 | 1) => (f(t + 2 * side * d) - 2 * f(t + side * d) + f(t)) / (d * d)
		for (const x of xs.slice(1, -1)) {
			expect(slope(x, -1)).toBeCloseTo(slope(x, 1), 3)
			expect(curvature(x, -1)).toBeCloseTo(curvature(x, 1), 1)
		}
		expect(curvature(0, 1)).toBeCloseTo(0, 1)
		expect(curvature(4, -1)).toBeCloseTo(0, 1)
	})

	test('a line stays a line, inside and past the ends', () => {
		const f = curve([0, 1, 3, 4], [1, 3, 7, 9], 'spline')
		for (const t of [-2, 0.5, 2, 3.9, 6]) expect(f(t)).toBeCloseTo(2 * t + 1, 12)
	})

	test('past the ends it goes on as its end line, not as the end piece’s cubic', () => {
		// Through (0, 0), (1, 1), (2, 0): the slope at 2 is −1.5, so S(3) = −1.5 (the cubic would give −1).
		const f = curve([0, 1, 2], [0, 1, 0], 'spline')
		expect(f(3)).toBeCloseTo(-1.5, 14)
		expect(f(-1)).toBeCloseTo(-1.5, 14)
	})

	test('two points make the line between them', () => {
		expect(curve([0, 2], [0, 4], 'spline')(3)).toBe(6)
	})
})

describe('what makes no curve', () => {
	test('fewer than two points, or two points with one x', () => {
		expect(interpolant([1], [1], 'linear')).toEqual({ problem: 'too-few', needed: 2 })
		expect(interpolant([1, 2, 1], [1, 2, 1], 'spline')).toEqual({ problem: 'repeated-x', x: 1 })
	})
})
