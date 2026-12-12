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
		expect(circle === null ? null : [circle[0] ** 2 + circle[1] ** 2, circle[0] + circle[1]]).toEqual([25, 7])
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

	test('a point is judged beside the size its equations started at, so large terms can solve it', () => {
		// x² + y² = 25·10⁶ comes within float rounding of 0, not within 1e-9 of it.
		const found = solveSystem(([x, y]) => [x * x + y * y - 25e6, x + y - 7000], 2)
		expect(found === null ? null : [...found].sort((a, b) => a - b)).toEqual([3000, 4000])
	})
})
