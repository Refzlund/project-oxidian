import { describe, expect, test } from 'bun:test'
import { maxNumericOrder, numericDerivative } from './numeric-derivative'

describe('numeric derivatives by Ridders’ extrapolation', () => {
	test('first derivatives to about 12 digits, with an honest error estimate', () => {
		for (const [f, x, expected] of [
			[Math.sin, 0, 1],
			[Math.exp, 1, Math.E],
			[Math.log, 2, 0.5],
			[(t: number) => t ** 3, 1e6, 3e12],
			[Math.atan, -3, 0.1]
		] as const) {
			const result = numericDerivative(f, x)
			expect(Math.abs(result.value - expected)).toBeLessThanOrEqual(1e-11 * Math.max(1, Math.abs(expected)))
			// Honest to within rounding: the error found is within ten times the estimate, or at the last digits.
			expect(Math.abs(result.value - expected)).toBeLessThanOrEqual(Math.max(10 * result.error, 1e-13 * Math.max(1, Math.abs(expected))))
		}
	})

	test('orders 2 to 4, fewer digits each', () => {
		expect(numericDerivative(Math.exp, 1, 2).value).toBeCloseTo(Math.E, 10)
		expect(numericDerivative(Math.exp, 1, 3).value).toBeCloseTo(Math.E, 8)
		expect(numericDerivative(Math.exp, 1, 4).value).toBeCloseTo(Math.E, 7)
		expect(numericDerivative(Math.sin, 0.5, 4).value).toBeCloseTo(Math.sin(0.5), 7)
	})

	test('no value near the point is NaN with an infinite error; an order past 4 throws', () => {
		expect(numericDerivative(() => Number.NaN, 1)).toEqual({ value: Number.NaN, error: Number.POSITIVE_INFINITY })
		expect(maxNumericOrder).toBe(4)
		expect(() => numericDerivative(Math.sin, 0, 5)).toThrow(RangeError)
	})

	test('a kink: the estimate says it is unsure rather than claiming a slope', () => {
		const result = numericDerivative(Math.abs, 0)
		// Central differences of |x| at 0 are exactly 0 at every step: a value, but no proof of a slope there.
		expect(result.value).toBe(0)
		const offset = numericDerivative((x) => Math.abs(x - 1e-3), 0, 1, 0.1)
		expect(offset.error).toBeGreaterThan(1e-8)
	})
})
