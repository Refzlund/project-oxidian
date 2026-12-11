import { describe, expect, test } from 'bun:test'
import { solve } from './solve'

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
