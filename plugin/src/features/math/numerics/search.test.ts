/*
	The searches graded against published values: Wallis' cubic, Kepler's equation and the Dottie number
	for roots; the standard test functions for optimisation (Rosenbrock, Booth, Beale, Himmelblau, Matyas,
	McCormick, Goldstein–Price, three-hump camel, Rastrigin; as tabulated in "Test functions for optimization",
	Wikipedia, and Jamil & Yang 2013) for minima.
*/

import { describe, expect, test } from 'bun:test'
import { brentMin, minimize1D, noHigher } from './minimize-1d'
import { halton, minimizeND, sharpenND, unbounded, type Box } from './minimize-nd'
import { solve } from '../../variables/solve'
import { newtonRoot, rootInBracket, searchRoot, secantRoot } from './roots'

/** The root of an outcome, failing the test when there is none. */
const rootOf = (outcome: { root: number } | { failure: string }) => {
	if (!('root' in outcome)) throw new Error(outcome.failure)
	return outcome.root
}

describe('roots', () => {
	const wallis = (x: number) => x ** 3 - 2 * x - 5
	const wallisRoot = 2.0945514815423265
	const kepler = (e: number, m: number) => (x: number) => x - e * Math.sin(x) - m

	test("Wallis' cubic x³ − 2x − 5 by every method, to the last float or two", () => {
		expect(rootOf(rootInBracket(wallis, 2, 3, 'brent'))).toBeCloseTo(wallisRoot, 15)
		expect(rootOf(rootInBracket(wallis, 2, 3, 'bisection'))).toBeCloseTo(wallisRoot, 15)
		expect(rootOf(newtonRoot(wallis, 2))).toBeCloseTo(wallisRoot, 15)
		expect(rootOf(secantRoot(wallis, 2))).toBeCloseTo(wallisRoot, 15)
		expect(rootOf(searchRoot(wallis))).toBeCloseTo(wallisRoot, 15)
	})

	test("Kepler's equation E − 0.5·sin E = 1 and the Dottie number cos x = x", () => {
		expect(rootOf(newtonRoot(kepler(0.5, 1), 1))).toBeCloseTo(1.498701133517848, 14)
		expect(rootOf(searchRoot((x) => Math.cos(x) - x))).toBeCloseTo(0.7390851332151607, 15)
	})

	test('a pole or a jump changes sign without a root', () => {
		expect(rootInBracket((x) => 1 / x, -1, 2, 'brent')).toEqual({ failure: 'discontinuous' })
		// An end at the pole itself is +∞, next to which the pole's huge values would look tiny.
		expect(rootInBracket((x) => 1 / x, -0.025, 0, 'brent')).toEqual({ failure: 'discontinuous' })
		expect(searchRoot((x) => 1 / x)).toEqual({ failure: 'no-root' })
		expect(rootInBracket((x) => (x < 0.3 ? -1 : 1), 0, 1, 'bisection')).toEqual({ failure: 'discontinuous' })
		// (SIGN(x − 0.3) is a root: it is 0 at the float 0.3, which bisection reaches.)
		expect(rootInBracket((x) => Math.sign(x - 0.3), 0, 1, 'bisection')).toEqual({ root: 0.3 })
		expect(rootInBracket((x) => x * x + 1, -1, 2, 'brent')).toEqual({ failure: 'same-sign' })
		// TAN changes sign at π/2 (a pole) and at π (a root): the search skips the first.
		expect(rootOf(rootInBracket(Math.tan, 3, 3.5, 'brent'))).toBeCloseTo(Math.PI, 15)
		expect(rootInBracket(Math.tan, 1.5, 1.7, 'brent')).toEqual({ failure: 'discontinuous' })
	})

	test('a double root never changes sign, and is still found', () => {
		expect(rootOf(searchRoot((x) => (x - 0.123) ** 2))).toBeCloseTo(0.123, 7)
		expect(rootOf(newtonRoot((x) => (x - 1) ** 2, 3))).toBeCloseTo(1, 7)
	})

	test('where there is no root, each method says so rather than giving one', () => {
		expect(newtonRoot((x) => x * x + 1, 3)).toEqual({ failure: 'no-root' })
		// EXP slides towards its asymptote: |f| keeps shrinking, each step a whole unit, and never comes to rest.
		expect(newtonRoot(Math.exp, 0)).toEqual({ failure: 'no-root' })
		expect(secantRoot((x) => Math.exp(x), 0)).toEqual({ failure: 'no-root' })
		expect(searchRoot((x) => x * x + 1e-6)).toEqual({ failure: 'no-root' })
		// EXP(−x) underflows to exactly 0 past 745: no root there.
		expect(searchRoot((x) => Math.exp(-x))).toEqual({ failure: 'no-root' })
	})

	test('the search takes the root nearest 0 and looks past [−10, 10] when it must', () => {
		expect(rootOf(searchRoot((x) => (x - 3) * (x + 2) * (x - 0.5)))).toBeCloseTo(0.5, 15)
		expect(rootOf(searchRoot((x) => x * x - 4))).toBe(2)
		expect(rootOf(searchRoot((x) => x - 12345.678))).toBeCloseTo(12345.678, 9)
		expect(rootOf(searchRoot((x) => Math.log(x) - 1))).toBeCloseTo(Math.E, 14)
	})
})

describe("the search against the note's own equation solver (`variables/solve.ts`)", () => {
	// The two differ only in the last digits: the note's solver rounds its root to 12 significant digits
	// where that fits as well (`clean`), the search doesn't. Which root they pick, whether there is one, and
	// poles, underflow and double roots agree over this corpus.
	const corpus: [string, (x: number) => number][] = [
		['x³ − 2x − 5', (x) => x ** 3 - 2 * x - 5],
		['cos x − x', (x) => Math.cos(x) - x],
		['x² − 4', (x) => x * x - 4],
		['(x − 3)²', (x) => (x - 3) ** 2],
		['eˣ − 10', (x) => Math.exp(x) - 10],
		['ln x − 1', (x) => Math.log(x) - 1],
		['sin x', Math.sin],
		['x − 12345.678', (x) => x - 12345.678],
		['1/x', (x) => 1 / x],
		['x² + 1', (x) => x * x + 1],
		['tan x − 1', (x) => Math.tan(x) - 1],
		['x³ − x', (x) => x ** 3 - x],
		['e⁻ˣ', (x) => Math.exp(-x)],
		['(x − 1)(x − 2)(x − 3)', (x) => (x - 1) * (x - 2) * (x - 3)],
		['√x − 3', (x) => Math.sqrt(x) - 3],
		['2ˣ − 10⁶', (x) => 2 ** x - 1e6],
		['x⁵ + x + 1', (x) => x ** 5 + x + 1]
	]

	test.each(corpus)('%s', (_, f) => {
		const mine = searchRoot(f)
		const theirs = solve((x) => {
			const y = f(x)
			return Number.isFinite(y) ? y : null
		})
		if (theirs === null) return expect(mine).toEqual({ failure: 'no-root' })
		expect(Math.abs(rootOf(mine) - theirs)).toBeLessThanOrEqual(1e-11 * Math.max(1, Math.abs(theirs)))
	})

	test('the corpus is all there', () => expect(corpus.length).toBe(17))
})

describe('minimum in one variable', () => {
	const found = (f: (x: number) => number, lo = -Infinity, hi = Infinity) => {
		const result = minimize1D(f, lo, hi)
		if ('failure' in result) throw new Error(result.failure)
		return result
	}

	test("the task's example: ($x − 2)² + 1 has its minimum 1 at 2", () => {
		const { x, fx } = found((x) => (x - 2) ** 2 + 1)
		expect(x).toBeCloseTo(2, 9)
		expect(fx).toBe(1)
	})

	test('x⁴ − 3x³ + 2 at 9/4; SIN at −π/2 (the dip nearest 0); |x − 3| at its kink', () => {
		expect(found((x) => x ** 4 - 3 * x ** 3 + 2).x).toBeCloseTo(2.25, 9)
		expect(found((x) => x ** 4 - 3 * x ** 3 + 2).fx).toBeCloseTo(-6.54296875, 12)
		expect(found(Math.sin).x).toBeCloseTo(-Math.PI / 2, 9)
		expect(found((x) => Math.abs(x - 3)).x).toBeCloseTo(3, 12)
	})

	test('far from 0, and within bounds (a minimum on a bound included)', () => {
		expect(found((x) => (x - 1e6) ** 2).x).toBeCloseTo(1e6, 3)
		expect(found((x) => x * x, 1, 5).x).toBe(1)
		expect(found((x) => -x, -Infinity, 7).x).toBe(7)
		expect(found(Math.sqrt).x).toBeCloseTo(0, 6)
	})

	test('no minimum: falling without end, or no value anywhere', () => {
		expect(minimize1D((x) => x * Math.exp(-x), -Infinity, Infinity)).toEqual({ failure: 'unbounded' })
		expect(minimize1D((x) => x ** 3, -Infinity, Infinity)).toEqual({ failure: 'unbounded' })
		expect(minimize1D(() => Number.NaN, -Infinity, Infinity)).toEqual({ failure: 'undefined' })
	})

	test('no minimum where rounding only makes a fall look finished, or a domain edge or pole ends it', () => {
		const none = { failure: 'unbounded' } as const
		const finite = (f: (x: number) => number) => (x: number) => {
			const y = f(x)
			return Number.isFinite(y) ? y : Number.NaN
		}
		expect(minimize1D((x) => Math.exp(-x), -Infinity, Infinity)).toEqual(none)
		expect(minimize1D((x) => -Math.tanh(x), -Infinity, Infinity)).toEqual(none)
		expect(minimize1D(Math.atan, -Infinity, Infinity)).toEqual(none)
		expect(minimize1D(finite(Math.log), -Infinity, Infinity)).toEqual(none)
		expect(
			minimize1D(
				finite((x) => -1 / (x * x)),
				-Infinity,
				Infinity
			)
		).toEqual(none)
		// EXP overflows past 709: the logistic curve stops having values while still falling.
		expect(
			minimize1D(
				finite((x) => 1 / (1 + Math.exp(-x) * (Math.exp(-x) < 1.7e308 ? 1 : Number.NaN))),
				-Infinity,
				Infinity
			)
		).toEqual(none)
		// (x − 1E16)² is flat to rounding near 0; far probes see it fall, and its minimum is past the 1E15 the search reaches.
		expect(minimize1D((x) => (x - 1e16) ** 2, -Infinity, Infinity)).toEqual(none)
	})

	test('true flat stretches and true domain edges are minima', () => {
		expect(found((x) => Math.max(5 - x, 0))).toEqual({ x: 5, fx: 0 })
		expect(found(() => 7)).toEqual({ x: 0, fx: 7 })
		expect(found((x) => Math.sqrt(x - 100))).toEqual({ x: 100, fx: 0 })
		expect(found((x) => Math.acos(x)).x).toBe(1)
		// A minimum near an edge but not at it stays where it is: x·ln x at 1/e.
		expect(found((x) => x * Math.log(x)).x).toBeCloseTo(1 / Math.E, 9)
		// A minimum a hair from where f stops having values, rising towards that edge, is the minimum, not the edge.
		expect(found((x) => (x < 0 ? Number.NaN : (x - 1e-7) ** 2)).x).toBeCloseTo(1e-7, 15)
	})

	test("Brent's method on its own, to √ε", () => {
		expect(brentMin((x) => Math.cos(x), 3, 4).x).toBeCloseTo(Math.PI, 7)
	})
})

describe('minimum in several variables: the standard test functions', () => {
	const all = (n: number) => unbounded(n)
	const square = (lo: number, hi: number, n = 2): Box => ({ lo: new Array(n).fill(lo), hi: new Array(n).fill(hi) })
	const found = (f: (v: readonly number[]) => number, n: number, box: Box = all(n)) => {
		const result = minimizeND(f, n, box)
		if ('failure' in result) throw new Error(result.failure)
		return result
	}

	test('Rosenbrock: 0 at (1, 1)', () => {
		const { x, fx } = found(([a, b]) => (1 - a) ** 2 + 100 * (b - a * a) ** 2, 2)
		expect(x[0]).toBeCloseTo(1, 9)
		expect(x[1]).toBeCloseTo(1, 9)
		expect(fx).toBeLessThan(1e-20)
	})

	test('Booth: 0 at (1, 3); Matyas: 0 at (0, 0); Beale: 0 at (3, 0.5)', () => {
		const booth = found(([a, b]) => (a + 2 * b - 7) ** 2 + (2 * a + b - 5) ** 2, 2)
		expect(booth.x[0]).toBeCloseTo(1, 10)
		expect(booth.x[1]).toBeCloseTo(3, 10)
		const matyas = found(([a, b]) => 0.26 * (a * a + b * b) - 0.48 * a * b, 2)
		expect(Math.abs(matyas.x[0]) + Math.abs(matyas.x[1])).toBeLessThan(1e-8)
		const beale = found(([a, b]) => (1.5 - a + a * b) ** 2 + (2.25 - a + a * b * b) ** 2 + (2.625 - a + a * b ** 3) ** 2, 2, square(-4.5, 4.5))
		expect(beale.x[0]).toBeCloseTo(3, 9)
		expect(beale.x[1]).toBeCloseTo(0.5, 9)
	})

	test('Himmelblau: one of its four zeros, the one nearest 0, (3, 2)', () => {
		const { x, fx } = found(([a, b]) => (a * a + b - 11) ** 2 + (a + b * b - 7) ** 2, 2)
		expect(x[0]).toBeCloseTo(3, 9)
		expect(x[1]).toBeCloseTo(2, 9)
		expect(fx).toBeLessThan(1e-20)
	})

	test('McCormick within its box: −1.9133 at (−0.54719, −1.54719)', () => {
		const box: Box = { lo: [-1.5, -3], hi: [4, 4] }
		const { x, fx } = found(([a, b]) => Math.sin(a + b) + (a - b) ** 2 - 1.5 * a + 2.5 * b + 1, 2, box)
		expect(x[0]).toBeCloseTo(-0.54719755, 7)
		expect(x[1]).toBeCloseTo(-1.54719755, 7)
		expect(fx).toBeCloseTo(-1.913222954981037, 12)
	})

	test('Goldstein–Price within [−2, 2]²: 3 at (0, −1)', () => {
		const gp = ([a, b]: readonly number[]) =>
			(1 + (a + b + 1) ** 2 * (19 - 14 * a + 3 * a * a - 14 * b + 6 * a * b + 3 * b * b)) *
			(30 + (2 * a - 3 * b) ** 2 * (18 - 32 * a + 12 * a * a + 48 * b - 36 * a * b + 27 * b * b))
		const { x, fx } = found(gp, 2, square(-2, 2))
		expect(x[0]).toBeCloseTo(0, 8)
		expect(x[1]).toBeCloseTo(-1, 8)
		expect(fx).toBeCloseTo(3, 12)
	})

	test('three-hump camel and Rastrigin (many dips): 0 at the origin', () => {
		const camel = found(([a, b]) => 2 * a * a - 1.05 * a ** 4 + a ** 6 / 6 + a * b + b * b, 2, square(-5, 5))
		expect(Math.hypot(...camel.x)).toBeLessThan(1e-8)
		const rastrigin = found((v) => 10 * v.length + v.reduce((s, a) => s + a * a - 10 * Math.cos(2 * Math.PI * a), 0), 3, square(-5.12, 5.12, 3))
		expect(Math.hypot(...rastrigin.x)).toBeLessThan(1e-8)
	})

	test('no minimum where a fall only looks finished because of rounding; a true flat stretch is one', () => {
		expect(minimizeND(([a, b]) => Math.exp(-a - b), 2, all(2))).toEqual({ failure: 'unbounded' })
		expect(minimizeND(([a, b]) => Math.max(a + b, 0), 2, all(2))).toEqual({ x: [0, 0], fx: 0 })
		// Found away from the start, on a flat stretch the start is on too: still a minimum.
		const flat = minimizeND(([a, b]) => Math.max(a, 0) + Math.max(b, 0), 2, all(2))
		expect('fx' in flat && flat.fx).toBe(0)
	})

	test('a minimum pressed against a bound, and no minimum at all', () => {
		const pressed = found(([a, b]) => (a + 1) ** 2 + (b - 2) ** 2, 2, { lo: [0, 0], hi: [10, 10] })
		expect(pressed.x).toEqual([0, 2].map((v) => expect.closeTo(v, 9)))
		expect(minimizeND(([a, b]) => a + b, 2, all(2))).toEqual({ failure: 'unbounded' })
	})

	test("sharpening never steps towards a saddle, even one f can't tell from where it is", () => {
		// x² − y² + 10 at (0.001, 0.001): f is 10 there and at the saddle (0, 0), and Newton's step goes to the
		// saddle, but it isn't downhill (the Hessian isn't positive definite), so it isn't taken.
		const saddle = ([a, b]: readonly number[]) => a * a - b * b + 10
		const from = { x: [0.001, 0.001], fx: saddle([0.001, 0.001]) }
		expect(sharpenND(saddle, from, unbounded(2)).x).toEqual([0.001, 0.001])
	})

	test('a value is no higher than another within 1E−10 of their size, so near a minimum of 0 any rise counts', () => {
		expect(noHigher(3 + 3e-13, 3)).toBe(true)
		expect(noHigher(3 + 1e-9, 3)).toBe(false)
		expect(noHigher(1e-17, 0)).toBe(false)
	})

	test('the Halton starts are fixed: the same points on every run', () => {
		expect(halton(1, 2)).toEqual([0.5, 1 / 3])
		expect(halton(2, 2)).toEqual([0.25, 2 / 3])
	})
})
