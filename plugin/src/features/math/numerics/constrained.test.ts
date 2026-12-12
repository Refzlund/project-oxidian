/*
	Constrained minima graded against published optima: Hock and Schittkowski's test problems 6, 35 and 71
	("Test Examples for Nonlinear Programming Codes", 1981), and small problems worked by hand with
	Lagrange multipliers.
*/

import { describe, expect, test } from 'bun:test'
import { minimizeConstrained, sharpenKKT, type Constraints } from './constrained'
import { unbounded, type Box } from './minimize-nd'

/** The minimum, failing the test when there is none. */
function found(f: (x: readonly number[]) => number, n: number, constraints: Partial<Constraints>, box: Box = unbounded(n)) {
	const result = minimizeConstrained(f, n, box, { equalities: [], inequalities: [], ...constraints })
	if ('failure' in result) throw new Error(result.failure)
	return result
}

describe('by hand, with Lagrange multipliers', () => {
	test("the task's example: x·y is largest on x + y = 10 at (5, 5), 25", () => {
		const { x, fx } = found(([a, b]) => -(a * b), 2, { equalities: [([a, b]) => a + b - 10] })
		expect(x[0]).toBeCloseTo(5, 8)
		expect(x[1]).toBeCloseTo(5, 8)
		expect(fx).toBeCloseTo(-25, 12)
	})

	test('x² + y² on x + 2y = 1 is 1/5 at (1/5, 2/5); on the disc x² + y² ≤ 1, x + y is lowest at −(1, 1)/√2', () => {
		const line = found(([a, b]) => a * a + b * b, 2, { equalities: [([a, b]) => a + 2 * b - 1] })
		expect(line.x[0]).toBeCloseTo(0.2, 9)
		expect(line.x[1]).toBeCloseTo(0.4, 9)
		const disc = found(([a, b]) => a + b, 2, { inequalities: [([a, b]) => a * a + b * b - 1] })
		expect(disc.x[0]).toBeCloseTo(-Math.SQRT1_2, 8)
		expect(disc.x[1]).toBeCloseTo(-Math.SQRT1_2, 8)
		expect(disc.fx).toBeCloseTo(-Math.SQRT2, 9)
	})

	test("an inequality that isn't active changes nothing", () => {
		const { x } = found(([a]) => (a - 2) ** 2 + 1, 1, { inequalities: [([a]) => a - 5] })
		expect(x[0]).toBeCloseTo(2, 9)
	})

	test('nor does one that passes a hair from the minimum without holding it: its multiplier is 0, not negative', () => {
		// x + y ≤ 3 + 5E−10 at (1, 2) holds with 5E−10 to spare, close enough to be taken as active; pinned to it
		// the point would move 2.5E−10 off the minimum.
		const { fx } = found(([a, b]) => (a - 1) ** 2 + (b - 2) ** 2, 2, { inequalities: [([a, b]) => a + b - 3 - 5e-10] })
		expect(fx).toBeLessThan(1e-20)
	})
})

describe('Hock–Schittkowski', () => {
	test('problem 6: (1 − x₁)² on 10(x₂ − x₁²) = 0 is 0 at (1, 1)', () => {
		const { x, fx } = found(([a]) => (1 - a) ** 2, 2, { equalities: [([a, b]) => 10 * (b - a * a)] })
		expect(x[0]).toBeCloseTo(1, 8)
		expect(x[1]).toBeCloseTo(1, 8)
		expect(fx).toBeLessThan(1e-16)
	})

	test('problem 35: a quadratic under one inequality and x ≥ 0 is 1/9 at (4/3, 7/9, 4/9)', () => {
		const f = ([a, b, c]: readonly number[]) => 9 - 8 * a - 6 * b - 4 * c + 2 * a * a + 2 * b * b + c * c + 2 * a * b + 2 * a * c
		const { x, fx } = found(f, 3, { inequalities: [([a, b, c]) => a + b + 2 * c - 3] }, { lo: [0, 0, 0], hi: [Infinity, Infinity, Infinity] })
		expect(x[0]).toBeCloseTo(4 / 3, 7)
		expect(x[1]).toBeCloseTo(7 / 9, 7)
		expect(x[2]).toBeCloseTo(4 / 9, 7)
		expect(fx).toBeCloseTo(1 / 9, 10)
	})

	test('problem 71: four variables, an equation, an inequality and bounds; 17.0140173', () => {
		const { x, fx } = found(
			([a, b, c, d]) => a * d * (a + b + c) + c,
			4,
			{
				equalities: [(v) => v.reduce((sum, t) => sum + t * t, 0) - 40],
				inequalities: [([a, b, c, d]) => 25 - a * b * c * d]
			},
			{ lo: [1, 1, 1, 1], hi: [5, 5, 5, 5] }
		)
		expect(fx).toBeCloseTo(17.0140173, 6)
		expect(x[0]).toBeCloseTo(1, 6)
		expect(x[1]).toBeCloseTo(4.74299963, 5)
		expect(x[2]).toBeCloseTo(3.82114998, 5)
		expect(x[3]).toBeCloseTo(1.37940829, 5)
	})
})

describe('the KKT sharpening', () => {
	test("is refused when it would leave the box: the conditions' own solution may lie outside it", () => {
		// (x − 2)² + y² on x + y = 1 solves its conditions at (1.5, −0.5); with x ≤ 1 the answer is (1, 0), and a
		// point just inside the bound mustn't be sharpened out past it.
		const f = ([a, b]: readonly number[]) => (a - 2) ** 2 + b * b
		const box: Box = { lo: [-Infinity, -Infinity], hi: [1, Infinity] }
		const from = [0.9999, 0.0001]
		expect(sharpenKKT(f, box, { equalities: [([a, b]) => a + b - 1], inequalities: [] }, from, [1], [])).toEqual(from)
		// Without the bound it does go there.
		const free = sharpenKKT(f, unbounded(2), { equalities: [([a, b]) => a + b - 1], inequalities: [] }, from, [1], [])
		expect(free).toEqual([1.5, -0.5].map((v) => expect.closeTo(v, 12)))
	})
})

describe('no minimum', () => {
	test('constraints that no point meets, and a function that falls without end along them', () => {
		const square = ([a, b]: readonly number[]) => a * a + b * b
		expect(minimizeConstrained(square, 2, unbounded(2), { equalities: [([a, b]) => a * a + b * b + 1], inequalities: [] })).toEqual({ failure: 'infeasible' })
		expect(minimizeConstrained(([a, b]) => a * b, 2, unbounded(2), { equalities: [([a, b]) => a + b - 10], inequalities: [] })).toEqual({
			failure: 'unbounded'
		})
	})
})
