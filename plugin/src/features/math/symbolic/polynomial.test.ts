import { describe, expect, test } from 'bun:test'
import { complex, exact } from '../value'
import { arrange } from './arrange'
import { readNerdamer } from './nerdamer-syntax'
import type { SymNode } from './node'
import type { Parts } from './numeric'
import { coefficientsIn, largestDegree, polynomialRoots, residual, type Coefficients } from './polynomial'

/*
	Polynomials read from multiplied-out trees, and every root of one: SOLVE's list of roots, which nerdamer's
	exact roots are matched against. Roots are graded by putting them back in (the residual beside the size of
	the terms) and by count, never against this module's own earlier output.
*/

/** A tree as `arrange` writes nerdamer's multiplied-out text (`v0` is $x, `v1` $y). */
const tree = (text: string): SymNode => arrange(readNerdamer(text, ['x', 'y']))

/** Real coefficients as complex parts. */
const real = (...values: number[]): Coefficients => values.map((re) => ({ re, im: 0 }))

/** Whether a root makes the polynomial 0, beside the size its terms add up to there. */
const isRoot = (coefficients: Coefficients, root: Parts) => {
	const { value, scale } = residual(coefficients, root)
	return Math.hypot(value.re, value.im) <= 1e-9 * Math.max(1, scale)
}

/** The roots in order, real part first, rounded to 9 digits for comparing. */
const rounded = (roots: Parts[]) => roots.map(({ re, im }) => [Number(re.toFixed(9)) + 0, Number(im.toFixed(9)) + 0]).sort((a, b) => a[0] - b[0] || a[1] - b[1])

describe('a polynomial from a multiplied-out tree', () => {
	test('the coefficients from the constant up, signs and fractions included', () => {
		expect(coefficientsIn(tree('v0^2-3*v0+2'), 'x')).toEqual(real(2, -3, 1))
		expect(coefficientsIn(tree('(5/6)*v0'), 'x')).toEqual(real(0, 5 / 6))
		expect(coefficientsIn(tree('-v0^3+1'), 'x')).toEqual(real(1, 0, 0, -1))
		expect(coefficientsIn(tree('7'), 'x')).toEqual(real(7))
		expect(coefficientsIn(tree('0'), 'x')).toEqual([])
	})

	test('exact and complex coefficients', () => {
		const withExact: SymNode = { type: 'binary', op: '*', left: { type: 'value', value: exact(1n, 3n) }, right: { type: 'symbol', name: 'x' } }
		expect(coefficientsIn(withExact, 'x')).toEqual([real(0)[0], { re: 1 / 3, im: 0 }])
		const withComplex: SymNode = { type: 'binary', op: '*', left: { type: 'value', value: complex(0, 2) }, right: { type: 'symbol', name: 'x' } }
		expect(coefficientsIn(withComplex, 'x')).toEqual([
			{ re: 0, im: 0 },
			{ re: 0, im: 2 }
		])
	})

	test('none for anything else: another unknown, a function, a root or a negative power of the unknown, a division by it', () => {
		for (const text of ['v0*v1+1', 'sin(v0)', 'v0^(1/2)', 'v0^-1+1', '1/v0']) expect([text, coefficientsIn(tree(text), 'x')]).toEqual([text, null])
		expect(coefficientsIn(tree(`v0^${largestDegree + 1}`), 'x')).toBeNull()
		expect(coefficientsIn(tree(`v0^${largestDegree}`), 'x')?.length).toBe(largestDegree + 1)
	})
})

describe('every root of a polynomial', () => {
	test('as many roots as the degree, each a root: integers, irrationals, complex pairs', () => {
		const cases: Coefficients[] = [real(-6, 11, -6, 1), real(-2, 0, 1), real(1, 0, 1), real(-1, -1, 0, 0, 0, 1), real(1, 1, 1, 1, 1, 1, 1)]
		for (const coefficients of cases) {
			const roots = polynomialRoots(coefficients)
			expect(roots).toHaveLength(coefficients.length - 1)
			for (const root of roots) expect(isRoot(coefficients, root)).toBe(true)
		}
		expect(rounded(polynomialRoots(real(-6, 11, -6, 1)))).toEqual([
			[1, 0],
			[2, 0],
			[3, 0]
		])
		expect(rounded(polynomialRoots(real(1, 0, 1)))).toEqual([
			[0, -1],
			[0, 1]
		])
	})

	test('a degree-20 polynomial with roots 1…20 (Wilkinson’s), and complex coefficients', () => {
		// (x - 1)(x - 2)…(x - 20), multiplied out.
		let wilkinson: Coefficients = real(1)
		for (let k = 1; k <= 20; k++) {
			const next = real(...new Array(wilkinson.length + 1).fill(0))
			wilkinson.forEach((c, i) => {
				next[i + 1] = { re: next[i + 1].re + c.re, im: 0 }
				next[i] = { re: next[i].re - k * c.re, im: 0 }
			})
			wilkinson = next
		}
		const roots = rounded(polynomialRoots(wilkinson)).map(([re]) => Math.round(re))
		expect(roots).toEqual(Array.from({ length: 20 }, (_, k) => k + 1))
		// (x - i)(x - 2) = x² - (2 + i)x + 2i
		const mixed = [
			{ re: 0, im: 2 },
			{ re: -2, im: -1 },
			{ re: 1, im: 0 }
		]
		expect(rounded(polynomialRoots(mixed))).toEqual([
			[0, 1],
			[2, 0]
		])
	})

	test('a leading coefficient far from 1, and a large constant', () => {
		const scaled = real(-1e-6, 0, 1e6)
		for (const root of polynomialRoots(scaled)) expect(isRoot(scaled, root)).toBe(true)
		expect(rounded(polynomialRoots(real(-1e12, 1)))).toEqual([[1e12, 0]])
	})

	test('none for a constant; one for a straight line', () => {
		expect(polynomialRoots(real(5))).toEqual([])
		expect(polynomialRoots(real(-6, 3))).toEqual([{ re: 2, im: -0 }])
	})
})
