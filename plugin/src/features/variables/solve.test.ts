import { describe, expect, test } from 'bun:test'
import { solve, solveSystem } from './solve'

describe('solve', () => {
	test('linear', () => {
		expect(solve((x) => x + 2 - 3)).toBe(1)
		expect(solve((x) => 3 * x - 7)).toBeCloseTo(7 / 3, 12)
		expect(solve((x) => x * 0.1 - 0.3)).toBe(3)
	})

	test('linear answers far from zero are exact', () => {
		expect(solve((x) => x / 12 - 5000)).toBe(60000)
		expect(solve((x) => x * 0.001 - 2500)).toBe(2500000)
		expect(solve((x) => x / 1000000 - 1)).toBe(1000000)
		expect(solve((x) => x * 0.0001 - 3)).toBe(30000)
		expect(solve((x) => x / 1000 - 5000000000)).toBe(5000000000000)
	})

	test('no or infinitely many solutions', () => {
		expect(solve(() => 5)).toBeNull()
		expect(solve(() => 0)).toBe(0)
	})

	test('non-linear', () => {
		const root = solve((x) => x * x - 2)!
		expect(Math.abs(root)).toBeCloseTo(Math.SQRT2, 10)
		expect(solve((x) => x ** 3 - 27)).toBe(3)
		expect(solve((x) => 2 ** x - 1024)).toBe(10)
	})

	test('undefined points are skipped', () => {
		expect(solve((x) => (x === 0 ? null : 10 / x - 5))).toBe(2)
	})

	test('no real solution', () => {
		expect(solve((x) => x * x + 1)).toBeNull()
	})

	test('values where f only gets small are not solutions', () => {
		expect(solve((x) => (x === 0 ? null : 1 / x))).toBeNull()
		expect(solve((x) => 2 ** -x)).toBeNull()
	})

	test('repeated roots are found precisely', () => {
		expect(solve((x) => (x - 1000000) ** 2)).toBe(1000000)
		expect(solve((x) => (x - 3) ** 2)).toBe(3)
	})
})

describe('solveSystem', () => {
	test('a linear system, and one of a non-linear system\'s solutions, each checked by putting it back in', () => {
		expect(solveSystem(([a, b]) => [a + b - 10, a - b - 2], 2)).toEqual([6, 4])
		expect(solveSystem(([x, y, z]) => [x + 2 * y + 3 * z - 14, 2 * x - y + z - 3, x + y - z], 3)).toEqual([1, 2, 3])
		const circle = solveSystem(([x, y]) => [x * x + y * y - 25, x + y - 7], 2)
		expect(Array.isArray(circle) ? [circle[0] ** 2 + circle[1] ** 2, circle[0] + circle[1]] : circle).toEqual([25, 7])
	})

	test('float noise rounded off where the rounded point still solves it, and noise beside the others made 0', () => {
		expect(solveSystem(([a, b]) => [a + b - 0.3, a - b - 0.1], 2)).toEqual([0.2, 0.1])
		expect(solveSystem(([x, y]) => [Math.sin(x) - y, x - 2 * y], 2)).toEqual([0, 0])
	})

	test('none where no point solves it, or the equations aren\'t defined anywhere it looks', () => {
		expect(solveSystem(([x, y]) => [x * x + y * y + 1, x - y], 2)).toBeNull()
		expect(solveSystem(() => null, 2)).toBeNull()
		expect(solveSystem(([a, b]) => [a + b - 1, a + b - 2], 2)).toBeNull()
	})

	test('a point is judged beside the size of its terms there, so large terms can solve it', () => {
		// x² + y² = 25·10⁶ comes within float rounding of 0, not within 1e-9 of it.
		const found = solveSystem(([x, y]) => [x * x + y * y - 25e6, x + y - 7000], 2)
		expect(Array.isArray(found) ? [...found].sort((a, b) => a - b) : found).toEqual([3000, 4000])
	})

	test('never beside where the search started: two circles that don\'t meet have no solution, from any start', () => {
		// From the start at 100 the equations began near 1e4, which once let a leftover of 1e-5 pass.
		expect(solveSystem(([a, b]) => [a * a + b * b - 1, (a - 2.00001) ** 2 + b * b - 1], 2)).toBeNull()
		expect(solveSystem(([a, b]) => [a * a + b * b + 0.00001, a - b], 2)).toBeNull()
	})

	test('a solution where the equations touch is given plainly, from wherever it is approached', () => {
		// sin x + y = 1 and x + y = 1 touch at 0, 1 (sin x = x only there): flat, so floats end anywhere near it.
		const touching = ([x, y]: number[]) => [Math.sin(x) + y - 1, x + y - 1]
		expect(solveSystem(touching, 2)).toEqual([0, 1])
		expect(solveSystem(touching, 2, [[-0.00013, 1.00013]])).toEqual([0, 1])
		// A simple root keeps its digits: only a point at a singular Jacobian is given at its plainest.
		expect(solveSystem(([x, y]) => [x * x - 2, y - x], 2)).toEqual([1.41421356237, 1.41421356237])
	})

	test('a contact away from 0 is placed where every run ends at the same plain point, and refused where they don’t', () => {
		// sin x + y = 1.5 and x + y = 1.5 touch at 0, 1.5; a run from beside it can stall, so two ends are enough.
		expect(solveSystem(([x, y]) => [Math.sin(x) + y - 1.5, x + y - 1.5], 2)).toEqual([0, 1.5])
		// Moved to touch at x = c: c = 1/3 and √2 have no plain digits to agree on, so none is given, and said
		// apart from finding none.
		const touching = (c: number) => ([x, y]: number[]) => [Math.sin(x - c) + y - 1, x + y - 1 - c]
		expect(solveSystem(touching(1 / 3), 2)).toBe('unplaced')
		expect(solveSystem(touching(Math.SQRT2), 2)).toBe('unplaced')
		expect(solveSystem(touching(0), 2)).toEqual([0, 1])
	})

	test('a point no other run can check is not placed: on a flat stretch, solving the system is no proof of the solution', () => {
		// Defined only within 1e-5 of the contact, so the runs from either side of it end nowhere; from 0.000005
		// the residual is already below the tolerance and Newton's method takes no step.
		const fenced = (c: number) => ([x, y]: number[]) => (Math.abs(x - c) > 1e-5 ? null : [Math.sin(x - c) + y - 1, x + y - 1 - c])
		expect(solveSystem(fenced(0), 2, [[5e-6, 1 - 5e-6]])).toBe('unplaced')
		expect(solveSystem(fenced(1 / 3), 2, [[1 / 3 + 5e-6, 1 - 5e-6]])).toBe('unplaced')
	})

	test('a narrow crossing is no contact: it is not rounded to its plainest, which can land far off it', () => {
		// x + y = 3.58 and x + 1.0000001 y = 3.58000023454 cross at 1.2346, 2.3454 at an angle of 1e-7, where the
		// equations barely change along the crossing: rounded as a contact, 1.23, 2.35 would pass.
		const found = solveSystem(([x, y]) => [x + y - 3.58, x + 1.0000001 * y - 3.58000023454], 2)
		expect(Array.isArray(found) && found.map((value, i) => Math.abs(value - [1.2346, 2.3454][i]) < 1e-7)).toEqual([true, true])
		// A crossing where one equation is flat (y = 1 is tangent to the circle) is still placed.
		expect(solveSystem(([x, y]) => [x * x + y * y - 1, y - 1], 2)).toEqual([0, 1])
	})

	test('two close crossings are no contact: the one found stands, though the runs from beside it reach the other', () => {
		// The circle and y = 0.9999999999 cross at x = ±0.0000141; rounded as a contact, 0, 1 misses the line by 1e-10.
		const nearlyTangent = solveSystem(([x, y]) => [x * x + y * y - 1, y - 0.9999999999], 2)
		expect(Array.isArray(nearlyTangent) && [Math.abs(nearlyTangent[0]), nearlyTangent[1]]).toEqual([0.0000141421381023, 0.9999999999])
		expect(solveSystem(([x, y]) => [x * y - 1, x + y - 2.0000000001], 2)).toEqual([1.00001000004, 0.999990000059])
		expect(solveSystem(([x, y]) => [(x + y - 2000040) * (x + y - 2000140), x - y], 2)).toEqual([1000020, 1000020])
	})

	test('equations that just miss each other have no solution, and a contact as a square does is not placed roughly', () => {
		// e^x + y = 2 and x + y = 1.0000000001 come within 1e-10 at their closest: Newton's method ends there.
		expect(solveSystem(([x, y]) => [Math.exp(x) + y - 2, x + y - 1.0000000001], 2)).toBeNull()
		// e^u = 1 + u touches at u = 0: floats place it to about 8 digits, and the runs end exactly on 0 beside it.
		expect(solveSystem(([x, y]) => [Math.exp(x - 1 / 3) + y - 2, x + y - 4 / 3], 2)).toBe('unplaced')
		expect(solveSystem(([x, y]) => [Math.sin(x - 0.25) + y - 1, x + y - 1.25], 2)).toEqual([0.25, 1])
	})

	test('a tiny value is kept: only a value whose 0 solves the system strictly is made 0', () => {
		// x·y = 1e-20 with x + y = 1: x is 1e-20, which 0 doesn't solve, though it is noise beside 1.
		expect(solveSystem(([x, y]) => [x * y - 1e-20, x + y - 1], 2)).toEqual([1e-20, 1])
	})
})
