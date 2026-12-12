import { describe, expect, test } from 'bun:test'
import { jumpTotal } from './jumps'
import { integrate } from './quadrature'
import { erf } from './real-function'

/*
	The jumps an antiderivative makes inside an interval: found where they are, at a piece's end as well as
	inside one, and never invented where the quadrature only missed a peak.
*/

/** nerdamer's antiderivative of 1/(2 + cos x), which jumps by -2π/√3 at π (and every odd multiple of it). */
const weierstrass = (x: number) => (2 / Math.sqrt(3)) * Math.atan(Math.tan(x / 2) / Math.sqrt(3))
const integrand = (x: number) => 1 / (2 + Math.cos(x))

/** Constant integrands. */
const zero = () => 0
const one = () => 1

describe('jumps', () => {
	test('a step function’s steps, with an integrand of 0', () => {
		expect(jumpTotal(Math.floor, zero, 0, 2.5)).toBe(2)
		// The other way round counts them as F(b) − F(a) does.
		expect(jumpTotal(Math.floor, zero, 2.5, 0)).toBe(-2)
		// A value between the two sides at the jump (sign is 0 at 0) splits it in two halves, both counted.
		const split = (x: number) => 5 * Math.sign(x - 1)
		expect(jumpTotal(split, zero, 0, 3)).toBe(10)
	})

	test('the Weierstrass antiderivative over [0, 2π] jumps once, at π, which is also where two pieces meet', () => {
		const jumps = jumpTotal(weierstrass, integrand, 0, 2 * Math.PI)
		expect(jumps).toBeCloseTo((-2 * Math.PI) / Math.sqrt(3), 9)
		// F(2π) − F(0) minus the jumps is the integral.
		expect(weierstrass(2 * Math.PI) - weierstrass(0) - jumps!).toBeCloseTo((2 * Math.PI) / Math.sqrt(3), 9)
		// Three times round: three jumps.
		expect(jumpTotal(weierstrass, integrand, 0, 6 * Math.PI)).toBeCloseTo((-6 * Math.PI) / Math.sqrt(3), 9)
	})

	test('a continuous antiderivative has none', () => {
		expect(jumpTotal(Math.sin, Math.cos, -3, 10)).toBe(0)
		expect(jumpTotal(weierstrass, integrand, -3, 3)).toBe(0)
		// Values of F near 10^12 round to 10^-4, far more than its rise over a short stretch: rounding, not jumps.
		const large = (x: number) => x + 1e12
		expect(jumpTotal(large, one, 0.1, 0.3)).toBe(0)
	})

	test('a peak the quadrature of a whole piece misses is not a jump: smaller pieces see it', () => {
		// F rises by √π across a peak one unit wide at 300,000, which a piece 15,625 wide steps over.
		const peak = (x: number) => Math.exp(-((x - 300_000) ** 2))
		const antiderivative = (x: number) => (Math.sqrt(Math.PI) / 2) * erf(x - 300_000)
		expect(integrate(peak, 0, 1_000_000).value).toBe(0)
		expect(jumpTotal(antiderivative, peak, 0, 1_000_000)).toBe(0)
	})

	test('it can’t tell at an infinite bound, or where the antiderivative has no value', () => {
		expect(jumpTotal(Math.atan, (x) => 1 / (1 + x * x), 0, Number.POSITIVE_INFINITY)).toBeNull()
		const gap = (x: number) => (x > 1 && x < 1.1 ? Number.NaN : x)
		expect(jumpTotal(gap, one, 0, 2)).toBeNull()
	})
})
