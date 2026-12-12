import { describe, expect, test } from 'bun:test'
import { approachingPoints, confirmsLimit } from './limit-check'

describe('confirming a limit from values approaching the point', () => {
	test('true finite limits are confirmed, rounding near the point notwithstanding', () => {
		expect(confirmsLimit((x) => Math.sin(x) / x, 0, 'right', 1)).toBe(true)
		// At x = 1e-8 this is 0 in floats; earlier values settle on 1/2 first.
		expect(confirmsLimit((x) => (1 - Math.cos(x)) / (x * x), 0, 'left', 0.5)).toBe(true)
		expect(confirmsLimit((x) => (1 + 1 / x) ** x, Number.POSITIVE_INFINITY, 'left', Math.E)).toBe(true)
		expect(confirmsLimit((x) => x * Math.log(x), 0, 'right', 0)).toBe(true)
		expect(confirmsLimit((x) => (x * x - 4) / (x - 2), 2, 'left', 4)).toBe(true)
	})

	test('wrong limits are not, including nerdamer’s', () => {
		expect(confirmsLimit((x) => Math.abs(x) / x, 0, 'right', 0)).toBe(false)
		expect(confirmsLimit((x) => (1 + 0.7 / x) ** x, Number.POSITIVE_INFINITY, 'left', Number.POSITIVE_INFINITY)).toBe(false)
		expect(confirmsLimit((x) => Math.sin(1 / x), 0, 'right', 0)).toBe(false)
		// Close but not the limit: one value within 1e-7 is not enough, two in a row are needed.
		expect(confirmsLimit((x) => Math.sin(x) / x, 0, 'right', 1 + 1e-5)).toBe(false)
		const passing = approachingPoints(0, 'right')[5]
		expect(confirmsLimit((x) => (x === passing ? 3 : 4), 0, 'right', 3)).toBe(false)
		// Passing through 3 on the way (at x = 1000) and never settling: one value there is not a limit.
		expect(confirmsLimit(Math.log10, Number.POSITIVE_INFINITY, 'left', 3)).toBe(false)
	})

	test('the first place the values settle decides: overflow far out settles them again, on 0', () => {
		// x² is ∞ past 1e154, so x/√(x² + 1) is 0 at 1e160 and 1e300: nerdamer's wrong limit, there.
		const ratio = (x: number) => x / Math.sqrt(x * x + 1)
		expect(confirmsLimit(ratio, Number.POSITIVE_INFINITY, 'left', 0)).toBe(false)
		expect(confirmsLimit(ratio, Number.POSITIVE_INFINITY, 'left', 1)).toBe(true)
		// And rounding near the point, settling on 0 after the true 1/2.
		expect(confirmsLimit((x) => (1 - Math.cos(x)) / (x * x), 0, 'right', 0)).toBe(false)
		// Values within 1e-7 of each other but 4·10⁻⁷ from the limit (from x = 1e-10 on) haven't settled
		// clearly elsewhere: this one reaches 1 slowly, within 1e-7 of it from x = 1e-80.
		expect(confirmsLimit((x) => 1 + 1e-5 / Math.log(1 / x), 0, 'right', 1)).toBe(true)
	})

	test('±∞: fast growth, overflow, and growth as slow as a logarithm; not a function settling at a large value', () => {
		expect(confirmsLimit((x) => 1 / (x * x), 0, 'left', Number.POSITIVE_INFINITY)).toBe(true)
		expect(confirmsLimit((x) => x * x, Number.NEGATIVE_INFINITY, 'left', Number.POSITIVE_INFINITY)).toBe(true)
		expect(confirmsLimit(Math.log, 0, 'right', Number.NEGATIVE_INFINITY)).toBe(true)
		expect(confirmsLimit(Math.log, Number.POSITIVE_INFINITY, 'left', Number.POSITIVE_INFINITY)).toBe(true)
		expect(confirmsLimit((x) => -1 / (x + 0.001), 0, 'right', Number.NEGATIVE_INFINITY)).toBe(false)
		expect(confirmsLimit((x) => 1 / x, 0, 'right', Number.NEGATIVE_INFINITY)).toBe(false)
		// Growing at every step, but by less and less: it settles at 2, which a logarithm's steady growth doesn't.
		expect(confirmsLimit((x) => 2 - 1 / Math.log(1 / x), 0, 'right', Number.POSITIVE_INFINITY)).toBe(false)
	})

	test('no values on a side confirms nothing', () => {
		expect(confirmsLimit(Math.sqrt, 0, 'left', 0)).toBe(false)
	})

	test('the points: each a different float, stopping where the point can’t be told apart', () => {
		const near = approachingPoints(2, 'right')
		expect(near.length).toBeGreaterThan(10)
		expect(near.every((x) => x > 2)).toBe(true)
		expect(new Set(near).size).toBe(near.length)
		expect(approachingPoints(Number.NEGATIVE_INFINITY, 'right').at(-1)).toBe(-(10 ** 300))
	})
})
