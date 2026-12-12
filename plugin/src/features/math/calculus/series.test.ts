import { describe, expect, test } from 'bun:test'
import { productToInfinity, sumToInfinity } from './series'

/** Whether a numeric series value is `expected` to about 13 digits. */
const close = (value: number, expected: number) => Math.abs(value - expected) <= 5e-14 * Math.max(1, Math.abs(expected))

describe('infinite sums', () => {
	test('each kind of series to about 13 digits', () => {
		const cases: [string, (k: number) => number, number, number][] = [
			['Σ 1/k² (slow, one sign: Euler–Maclaurin)', (k) => 1 / (k * k), 1, Math.PI ** 2 / 6],
			['Σ 1/k⁴', (k) => k ** -4, 1, Math.PI ** 4 / 90],
			['Σ k^-1.5', (k) => k ** -1.5, 1, 2.612375348685488],
			['Σ (-1)^(k+1)/k (alternating: Cohen–Villegas–Zagier)', (k) => (-1) ** (k + 1) / k, 1, Math.LN2],
			['Σ (-1)^k/(2k+1)', (k) => (-1) ** k / (2 * k + 1), 0, Math.PI / 4],
			['Σ 1/2^k (geometric)', (k) => 0.5 ** k, 0, 2],
			['Σ 1/k! (geometric, though a term past k = 170 overflows)', (k) => 1 / factorial(k), 0, Math.E]
		]
		for (const [name, term, from, expected] of cases) {
			const result = sumToInfinity(term, from)
			expect({ name, ok: result.ok, close: close(result.value, expected) }).toEqual({ name, ok: true, close: true })
		}
	})

	test('divergent series diverge: terms that don’t shrink, and slow ones whose tail integral diverges', () => {
		expect(sumToInfinity((k) => 1 / k, 1)).toMatchObject({ ok: false, problem: 'diverges' })
		expect(sumToInfinity((k) => 1 / Math.log(k), 2)).toMatchObject({ ok: false, problem: 'diverges' })
		expect(sumToInfinity((k) => (-1) ** k, 0)).toMatchObject({ ok: false, problem: 'diverges' })
		expect(sumToInfinity((k) => k, 1)).toMatchObject({ ok: false, problem: 'diverges' })
	})

	test('a term with no value is named', () => {
		expect(sumToInfinity((k) => Math.sqrt(k - 3), 1)).toMatchObject({ ok: false, problem: 'no value', at: 1 })
	})
})

describe('infinite products', () => {
	test('by Richardson extrapolation of partial products', () => {
		expect(close(productToInfinity((k) => 1 - 1 / (k * k), 2).value, 0.5)).toBe(true)
		expect(close(productToInfinity((k) => 1 - 1 / (4 * k * k), 1).value, 2 / Math.PI)).toBe(true)
		expect(Math.abs(productToInfinity((k) => 1 + 1 / (k * k), 1).value - Math.sinh(Math.PI) / Math.PI)).toBeLessThan(1e-12)
	})

	test('a zero factor is 0; a product whose factors don’t tend to 1 diverges; one that grows without bound isn’t trusted', () => {
		expect(productToInfinity((k) => k - 3, 1)).toEqual({ value: 0, error: 0, ok: true })
		expect(productToInfinity(() => 2, 1)).toMatchObject({ ok: false, problem: 'diverges' })
		expect(productToInfinity((k) => 1 + 1 / k, 1).ok).toBe(false)
	})
})

/** k! in floats (Infinity past 170). */
function factorial(k: number): number {
	let product = 1
	for (let i = 2; i <= k; i++) product *= i
	return product
}
