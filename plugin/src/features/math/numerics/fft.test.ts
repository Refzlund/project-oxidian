/*
	The DFT graded by known transform pairs (worked by hand from the definition), by a direct O(N²) DFT over
	seeded random vectors of every length up to 70 and a few large ones, and by its own identities: the
	inverse undoes it and Parseval's theorem holds.
*/

import { describe, expect, test } from 'bun:test'
import { fft, ifft, transform, turn, type ComplexVector } from './fft'

/** A vector from real parts and (optionally) imaginary parts. */
const vec = (re: number[], im: number[] = re.map(() => 0)): ComplexVector => ({ re: Float64Array.from(re), im: Float64Array.from(im) })

/** A vector as [re, im] pairs, for comparisons. */
const pairs = (v: ComplexVector) => [...v.re].map((re, k) => [re, v.im[k]])

/** A seeded generator (mulberry32), so every run draws the same vectors. */
function seeded(seed: number): () => number {
	let a = seed >>> 0
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** The DFT straight from its definition, each angle reduced exactly (kn mod N) before the cosine. */
function direct(x: ComplexVector, sign = -1): ComplexVector {
	const n = x.re.length
	const out = vec(new Array(n).fill(0))
	for (let k = 0; k < n; k++) {
		let re = 0
		let im = 0
		for (let j = 0; j < n; j++) {
			const [c, s] = turn((k * j) % n, n)
			const wi = sign * s
			re += x.re[j] * c - x.im[j] * wi
			im += x.re[j] * wi + x.im[j] * c
		}
		out.re[k] = re
		out.im[k] = im
	}
	return out
}

/** The largest |a − b| over both parts. */
function maxDifference(a: ComplexVector, b: ComplexVector): number {
	let worst = 0
	for (let k = 0; k < a.re.length; k++) worst = Math.max(worst, Math.abs(a.re[k] - b.re[k]), Math.abs(a.im[k] - b.im[k]))
	return worst
}

/** ‖x‖₂. */
const norm = (x: ComplexVector) => Math.sqrt([...x.re].reduce((sum, re, k) => sum + re * re + x.im[k] * x.im[k], 0))

describe('turn', () => {
	test('quarter and eighth turns are exact, any multiple of the turn reduces exactly', () => {
		expect(turn(0, 4)).toEqual([1, 0])
		expect(turn(1, 4)).toEqual([0, 1])
		expect(turn(2, 4)).toEqual([-1, 0])
		expect(turn(3, 4)).toEqual([0, -1])
		expect(turn(-1, 4)).toEqual([0, -1])
		expect(turn(5, 4)).toEqual([0, 1])
		expect(turn(1, 12)[0]).toBeCloseTo(Math.sqrt(3) / 2, 15)
		expect(turn(1, 12)[1]).toBeCloseTo(0.5, 15)
		// 2π·k/n for a k far past n: reducing first keeps every digit, where Math.cos(2π·k/n) would not.
		expect(turn(1_000_000_007, 1_000_000_000)[1]).toBeCloseTo(Math.sin((2 * Math.PI * 7) / 1e9), 20)
	})

	test('every octant agrees with Math.cos and Math.sin, and is the closer of the two to the true value', () => {
		// Math.cos(2πk/64) errs by up to a few ulps where 2πk/64 is large: its argument is rounded first.
		for (let k = 0; k < 64; k++) {
			const [c, s] = turn(k, 64)
			expect(Math.abs(c - Math.cos((2 * Math.PI * k) / 64))).toBeLessThan(1e-15)
			expect(Math.abs(s - Math.sin((2 * Math.PI * k) / 64))).toBeLessThan(1e-15)
		}
		// cos(11π/8) = −cos(3π/8) = −0.38268343236508977…; Math.cos gives −0.38268343236509034.
		expect(turn(44, 64)[0]).toBe(-0.3826834323650898)
	})
})

describe('known transform pairs', () => {
	test("the task's example: FFT({1, 0, −1, 0}) is exactly {0, 2, 0, 2}", () => {
		expect(pairs(fft(vec([1, 0, -1, 0])))).toEqual([
			[0, 0],
			[2, 0],
			[0, 0],
			[2, 0]
		])
	})

	test('{1, 2, 3, 4} → {10, −2+2i, −2, −2−2i}; an impulse → all ones; a constant → one spike', () => {
		expect(pairs(fft(vec([1, 2, 3, 4])))).toEqual([
			[10, 0],
			[-2, 2],
			[-2, 0],
			[-2, -2]
		])
		expect(pairs(fft(vec([1, 0, 0, 0, 0, 0, 0, 0])))).toEqual(new Array(8).fill([1, 0]))
		expect(pairs(transform(vec([3, 3, 3, 3, 3]), false))).toEqual([
			[15, 0],
			[0, 0],
			[0, 0],
			[0, 0],
			[0, 0]
		])
	})

	test('a length that is no power of two: {1, 2, 3} → {6, −1.5 ± (√3/2)i}', () => {
		const out = fft(vec([1, 2, 3]))
		expect(out.re[0]).toBeCloseTo(6, 14)
		expect(out.im[0]).toBeCloseTo(0, 14)
		expect(out.re[1]).toBeCloseTo(-1.5, 14)
		expect(out.im[1]).toBeCloseTo(Math.sqrt(3) / 2, 14)
		expect(out.re[2]).toBeCloseTo(-1.5, 14)
		expect(out.im[2]).toBeCloseTo(-Math.sqrt(3) / 2, 14)
	})

	test('a cosine of 3 cycles over 12 samples is N/2 at k = 3 and k = 9 and exactly 0 elsewhere', () => {
		const x = vec(Array.from({ length: 12 }, (_, n) => turn(3 * n, 12)[0]))
		const out = transform(x, false)
		expect([...out.re].map((v) => Math.round(v * 1e12) / 1e12)).toEqual([0, 0, 0, 6, 0, 0, 0, 0, 0, 6, 0, 0])
		expect([...out.im]).toEqual(new Array(12).fill(0))
	})

	test('a shifted impulse is a pure phase: e^(−2πi·k·m/N)', () => {
		const out = fft(vec([0, 0, 1, 0, 0, 0, 0]))
		for (let k = 0; k < 7; k++) {
			const [c, s] = turn(-2 * k, 7)
			expect(out.re[k]).toBeCloseTo(c, 14)
			expect(out.im[k]).toBeCloseTo(s, 14)
		}
	})

	test('IFFT gives the signal back with 1/N, and the inverse of {0, 2, 0, 2} is {1, 0, −1, 0}', () => {
		expect(pairs(transform(vec([0, 2, 0, 2]), true))).toEqual([
			[1, 0],
			[0, 0],
			[-1, 0],
			[0, 0]
		])
		expect(pairs(ifft(vec([10, -2, -2, -2], [0, 2, 0, -2])))).toEqual([
			[1, 0],
			[2, 0],
			[3, 0],
			[4, 0]
		])
	})

	test('lengths 0 and 1 are themselves', () => {
		expect(pairs(fft(vec([])))).toEqual([])
		expect(pairs(fft(vec([5], [2])))).toEqual([[5, 2]])
		expect(pairs(transform(vec([5], [2]), true))).toEqual([[5, 2]])
	})
})

describe('against the definition', () => {
	const random = seeded(20261212)
	const draw = (n: number) =>
		vec(
			Array.from({ length: n }, () => random() * 2 - 1),
			Array.from({ length: n }, () => random() * 2 - 1)
		)

	test('every length from 1 to 70, radix-2 and Bluestein alike, within 1e-14 of the vector size', () => {
		for (let n = 1; n <= 70; n++) {
			const x = draw(n)
			const scale = norm(x) * Math.sqrt(n)
			expect(maxDifference(fft(x), direct(x))).toBeLessThan(1e-14 * scale)
			const back = ifft(x)
			const unscaled = { re: back.re.map((v) => v * n), im: back.im.map((v) => v * n) }
			expect(maxDifference(unscaled, direct(x, 1))).toBeLessThan(1e-14 * scale)
		}
	})

	test('large lengths: 1000, 1024, 4097', () => {
		for (const n of [1000, 1024, 4097]) {
			const x = draw(n)
			expect(maxDifference(fft(x), direct(x))).toBeLessThan(1e-13 * norm(x) * Math.sqrt(n))
		}
	})

	test("IFFT(FFT(x)) is x and Parseval's sum holds, for a prime length", () => {
		const x = draw(997)
		expect(maxDifference(ifft(fft(x)), x)).toBeLessThan(1e-14)
		const X = fft(x)
		expect(norm(X) ** 2 / 997).toBeCloseTo(norm(x) ** 2, 9)
	})

	test("snapping noise leaves a genuine small part alone: it isn't below the transform's accuracy", () => {
		// The bound here is about 1.1E−14; a part of 1E−12 is real.
		const out = transform(vec([1, 1e-12, 0, 0]), false)
		expect(out.im[1]).toBe(-1e-12)
	})
})
