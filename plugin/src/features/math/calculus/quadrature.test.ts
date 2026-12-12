import { describe, expect, test } from 'bun:test'
import { integrate } from './quadrature'

/*
	Quadrature against integrals known in closed form, and against the ones that must not be trusted: a
	divergent integral, a pole inside, a point with no value.
*/

describe('known integrals, to about 13 digits', () => {
	const cases: [string, (x: number) => number, number, number, number][] = [
		['x² on [0, 3]', (x) => x * x, 0, 3, 9],
		['sin on [0, π]', Math.sin, 0, Math.PI, 2],
		['e^(-x²) on ℝ', (x) => Math.exp(-x * x), Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, Math.sqrt(Math.PI)],
		['1/(1 + x²) on ℝ', (x) => 1 / (1 + x * x), Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, Math.PI],
		['e^(-x) on [0, ∞)', (x) => Math.exp(-x), 0, Number.POSITIVE_INFINITY, 1],
		['e^x on (-∞, 0]', Math.exp, Number.NEGATIVE_INFINITY, 0, 1],
		['x^(-1.5) on [1, ∞) (slow algebraic decay)', (x) => x ** -1.5, 1, Number.POSITIVE_INFINITY, 2],
		['1/√x on [0, 1] (singular at a bound)', (x) => 1 / Math.sqrt(x), 0, 1, 2],
		['ln x on [0, 1]', Math.log, 0, 1, -1],
		['|x| on [-1, 2] (a kink inside)', Math.abs, -1, 2, 2.5],
		['a peak one unit wide far from the middle of [-1000, 1000]', (x) => Math.exp(-((x - 300) ** 2)), -1000, 1000, Math.sqrt(Math.PI)]
	]
	for (const [name, f, a, b, expected] of cases) {
		test(name, () => {
			const result = integrate(f, a, b)
			expect(result.ok).toBe(true)
			expect(Math.abs(result.value - expected)).toBeLessThanOrEqual(1e-12 * Math.max(1, Math.abs(expected)))
		})
	}

	test('bounds the other way round give the negative; equal bounds give 0 without asking the function', () => {
		expect(integrate((x) => x * x, 3, 0).value).toBeCloseTo(-9, 12)
		expect(integrate(() => Number.NaN, 2, 2)).toEqual({ value: 0, error: 0, ok: true, evaluations: 0 })
	})
})

describe('integrals that must not be trusted', () => {
	test('∫ 1/x from 1 to ∞ diverges: halving towards t = 0 meets an overflowing Jacobian, which is not 0', () => {
		// With `scaled` taking ∞ × a non-zero value as 0, this read as convergence at 355.
		const result = integrate((x) => 1 / x, 1, Number.POSITIVE_INFINITY)
		expect(result.ok).toBe(false)
		expect(result.problem).toBe('diverges')
	})

	test('a pole inside diverges, even one whose halves cancel', () => {
		expect(integrate((x) => 1 / (x * x), -1, 1)).toMatchObject({ ok: false, problem: 'diverges' })
		expect(integrate((x) => 1 / x, -1, 1)).toMatchObject({ ok: false, problem: 'diverges' })
	})

	test('a point with no value inside is named', () => {
		const result = integrate(Math.sqrt, 0, -1)
		expect(result).toMatchObject({ ok: false, problem: 'no value' })
		expect(result.at).toBeLessThan(0)
		expect(result.at).toBeGreaterThan(-1)
	})

	test('a bound with no value', () => {
		expect(integrate(Math.sin, Number.NaN, 1)).toMatchObject({ ok: false, problem: 'no value' })
	})

	test('an oscillating integral to ∞ that only converges conditionally (sin x / x) is not trusted', () => {
		expect(integrate((x) => Math.sin(x) / x, 0, Number.POSITIVE_INFINITY).ok).toBe(false)
	})

	test('a peak every point steps over reads as a trusted 0, and says it saw only zeros', () => {
		// e^(-(x - 1000)²) over ℝ is √π; it underflows to 0 at every point the rule looks at.
		const missed = integrate((x) => Math.exp(-((x - 1000) ** 2)), Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY)
		expect(missed).toMatchObject({ value: 0, ok: true, onlyZeros: true })
		// A 0 made of values that cancel is not one: x over [-1, 1].
		const cancelled = integrate((x) => x, -1, 1)
		expect(cancelled.value).toBeCloseTo(0, 15)
		expect(cancelled.onlyZeros).toBeUndefined()
		expect(integrate((x) => Math.exp(-x * x), Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY).onlyZeros).toBeUndefined()
	})
})
