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
		expect(sumToInfinity((k) => 1 / Math.sqrt(k), 1)).toMatchObject({ ok: false, problem: 'diverges' })
		expect(sumToInfinity((k) => k ** -0.01, 1)).toMatchObject({ ok: false, problem: 'diverges' })
	})

	test('a series these methods can’t settle is unknown, never called divergent: each of these converges', () => {
		// Too slow for the tail integral (and its decades shrink, so it isn't the integral test's divergence).
		expect(sumToInfinity((k) => k ** -1.01, 1)).toMatchObject({ ok: false, problem: 'unknown' })
		expect(sumToInfinity((k) => 1 / (k * Math.log(k) ** 2), 2)).toMatchObject({ ok: false, problem: 'unknown' })
		// Too uneven for Euler–Maclaurin, which needs terms smooth between whole numbers.
		expect(sumToInfinity((k) => Math.sin(k) / k, 1)).toMatchObject({ ok: false, problem: 'unknown' })
		expect(sumToInfinity((k) => (1 + Math.sin(k)) / (k * k), 1)).toMatchObject({ ok: false, problem: 'unknown' })
		// The term 100 past the start is near 0 by chance (sin 355), exactly 0 (every odd term), or float noise
		// smaller than the noise far out (sin²(50π)): 8 terms are read there, not one.
		expect(sumToInfinity((k) => Math.sin(k) / k, 255)).toMatchObject({ ok: false, problem: 'unknown' })
		expect(sumToInfinity((k) => (1 + (-1) ** k) / (k * k), 1)).toMatchObject({ ok: false, problem: 'unknown' })
		expect(sumToInfinity((k) => Math.sin((Math.PI * k) / 2) ** 2 / (k + 1) ** 1.5, 0).problem).not.toBe('diverges')
		// Alternating terms shrinking slowly may tend to 0 (this one) or not ((-1)^k (1 + 1/k)): unknown either way.
		expect(sumToInfinity((k) => (-1) ** k / k ** 0.01, 1)).toMatchObject({ ok: false, problem: 'unknown' })
		expect(sumToInfinity((k) => Math.cos(Math.PI * k) / k ** 0.01, 1)).toMatchObject({ ok: false, problem: 'unknown' })
		// Alternating at whole numbers and of one sign between them: the integral test, which is for terms of one
		// sign, would read that as Σ 1/k^0.01 and call it divergent, so it must not be asked.
		const oneSignBetween = (k: number) => (Number.isInteger(k) ? (-1) ** k : 1) / k ** 0.01
		expect(sumToInfinity(oneSignBetween, 1)).toMatchObject({ ok: false, problem: 'unknown' })
		expect(sumToInfinity((k) => (-1) ** k * (1 + 1 / k), 1)).toMatchObject({ ok: false, problem: 'unknown' })
	})

	test('Euler–Maclaurin’s two cuts must agree: a bump between them, which the integral smooths, splits them', () => {
		// e^(−(k − 100)²) is summed term by term past the 128 cut and integrated past the 64 one: 2·10^-7 apart.
		const bumped = sumToInfinity((k) => 1 / (k * k) + 1e-3 * Math.exp(-((k - 100) ** 2)), 1)
		expect(bumped).toMatchObject({ ok: false, problem: 'unknown' })
	})

	test('the first 4,096 terms are all read: a bump among them is summed, whatever the first ones suggest', () => {
		// Σ over every whole number of e^(−n²) is 1.7726372048266521; a head of zeros, or of a geometric series.
		const theta = 1.7726372048266521
		expect(sumToInfinity((k) => Math.exp(-((k - 1000) ** 2)), 1).value).toBeCloseTo(theta, 13)
		expect(sumToInfinity((k) => 2 ** -k + Math.exp(-((k - 500) ** 2)), 1).value).toBeCloseTo(1 + theta, 13)
		// Alternating, and slow of one sign: the same with the first 4,096 terms added must agree.
		expect(sumToInfinity((k) => (-1) ** k / k + 0.01 * Math.exp(-((k - 2000) ** 2)), 1).ok).toBe(false)
		expect(sumToInfinity((k) => 1 / (k * k) + 1e-6 * Math.exp(-((k - 2000) ** 2)), 1).ok).toBe(false)
		// Every term read 0: the series may be 0, or have its terms further on.
		expect(sumToInfinity(() => 0, 1)).toMatchObject({ ok: false, problem: 'unknown' })
		// Terms of 10⁻³⁰ for ever diverge, though the sum reads 1 for 10¹³ terms: the far terms don't shrink.
		expect(sumToInfinity((k) => 2 ** -k + 1e-30, 1)).toMatchObject({ ok: false, problem: 'unknown' })
	})

	test('a geometric series’ term with no value: before the sum settles it is named; after, it ends the sum', () => {
		expect(sumToInfinity((k) => (k === 10 ? Number.NaN : 2 ** -k), 0)).toMatchObject({ ok: false, problem: 'no value', at: 10 })
		// 1/k! where k! has no value past 170, as Sheets' FACT has none.
		const result = sumToInfinity((k) => (k > 170 ? Number.NaN : 1 / factorial(k)), 0)
		expect(result.ok).toBe(true)
		expect(result.value).toBeCloseTo(Math.E, 15)
	})

	test('terms that are 0 from some k on, or 0 only by rounding far out, are not called divergent', () => {
		expect(sumToInfinity((k) => (1 + Math.sign(100 - k)) / (k * k), 1).problem).not.toBe('diverges')
		expect(sumToInfinity((k) => 1 / (k * k) + Math.sin(Math.PI * k), 1).problem).not.toBe('diverges')
		expect(sumToInfinity((k) => Math.exp(-k / 1e18), 0)).toMatchObject({ ok: false, problem: 'unknown' })
	})

	test('terms that hold their size up to 10^7 and only then shrink still converge', () => {
		// 1/(k² + 10^16) is about 10^-16 until k nears 10^8; the sum is (π·10^8 − 1)/(2·10^16).
		const result = sumToInfinity((k) => 1 / (k * k + 1e16), 1)
		expect(result.ok).toBe(true)
		expect(Math.abs(result.value - (Math.PI * 1e8 - 1) / 2e16)).toBeLessThan(1e-20)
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

	test('a factor out of line past the 8,192 extrapolated from is caught by the next 8,192', () => {
		expect(productToInfinity((k) => 1 + Math.exp(-((k - 10_000) ** 2)), 1)).toMatchObject({ ok: false, problem: 'unknown' })
	})
})

/** k! in floats (Infinity past 170), stopping there as Sheets' FACT does: the series asks for terms 10^15 out. */
function factorial(k: number): number {
	let product = 1
	for (let i = 2; i <= k && Number.isFinite(product); i++) product *= i
	return product
}
