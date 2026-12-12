/*
	──────────────────────────────
	    Infinite sums, numerically
	──────────────────────────────
	Σ a(k) for k from a whole number to ∞, and Π a(k) likewise, from the terms' values alone. What a
	series is decides how it is summed:
	- terms that shrink at least geometrically: added until they stop mattering;
	- terms that alternate in sign: the Cohen–Villegas–Zagier acceleration (Experimental Math. 9, 2000),
	  about 1.3 digits per term;
	- terms of one sign that shrink slowly (1/k²): the first ones added, the rest by Euler–Maclaurin, the
	  integral of a(x) from N to ∞ plus its correction terms. That needs a(x) between whole numbers too.

	→ KEY: every answer is worked out twice, with different amounts of work, and is trusted only when the
	  two agree (`ok`). A series whose terms don't tend to 0, or whose tail integral is seen to grow without
	  bound (Σ 1/k), is reported as diverging; one that can't be pinned down either way is `unknown`, never
	  called divergent for want of a value: Σ 1/k^1.01 and Σ sin(k)/k converge, too slowly or too unevenly
	  for these methods. A caller refuses both.
	→ NOTE: the terms are asked for at whole numbers only, except by Euler–Maclaurin, which asks between
	  them: a term with (-1)^k has no real value there, and alternates, so it never goes that way.
*/

import { numericDerivative } from './numeric-derivative'
import { integrate, type Tolerance } from './quadrature'

/** An infinite sum or product worked out numerically. */
export interface SeriesValue {
	/** Its value. */
	value: number
	/** The estimated error of `value`. */
	error: number
	/** Whether two ways of working it out agreed. */
	ok: boolean
	/** Why it isn't ok: it diverges, a term has no value, or it can't be told. */
	problem?: 'diverges' | 'no value' | 'unknown'
	/** The k of a term with no value, when that is the problem. */
	at?: number
}

/** The relative agreement two workings of one sum must reach. */
const agreement = 1e-10

/**
 * @description Σ term(k) for k = from, from + 1, … ∞.
 * @param term - a term's value at k (NaN where it has none). Asked at whole k, and between them only for a
 *   series of one sign that shrinks slowly.
 * @param from - the first k, a whole number
 * @example sumToInfinity((k) => 1 / (k * k), 1).value // π²/6, 1.6449340668482264
 */
export function sumToInfinity(term: (k: number) => number, from: number): SeriesValue {
	const head: number[] = []
	for (let k = from; k < from + 64; k++) {
		const value = term(k)
		if (!Number.isFinite(value)) return failure('no value', k)
		head.push(value)
	}
	// Geometric decay is told from the first terms, before looking far out: there a term may overflow
	// (1/FACT(k) at k = 1000 has no value) though the series was settled long before.
	const ratio = Math.abs(head[63] / head[62])
	if (head[63] === 0 || ratio < 0.9) return geometric(term, from)
	const signs = alternates(head.slice(32))
	const shrinking = tendsToZero(term, from, signs)
	if (shrinking !== true) return shrinking
	return signs ? alternating(term, from) : eulerMaclaurin(term, from)
}

/**
 * @description Π term(k) for k = from, from + 1, … ∞: the partial products of 64, 128 … 8192 factors,
 * extrapolated to infinitely many by Richardson's method in powers of 1/N (a convergent product's partial
 * products approach it so: Π (1 - 1/k²) to N is (N + 1)/(2N)). Trusted when the extrapolation settles.
 * → NOTE: not as the exponential of Σ ln term(k): far out the factors are 1 to within rounding, and
 *   `ln(1 - 1/k²)` there is noise that no tail integral can settle.
 * @example productToInfinity((k) => 1 - 1 / (k * k), 2).value // 0.5
 */
export function productToInfinity(term: (k: number) => number, from: number): SeriesValue {
	const levels = 8
	const partial: number[] = []
	let product = 1
	let k = from
	for (let level = 0; level < levels; level++) {
		for (const end = from + 64 * 2 ** level; k < end; k++) {
			const value = term(k)
			if (!Number.isFinite(value)) return failure('no value', k)
			product *= value
		}
		partial.push(product)
	}
	if (product === 0) return { value: 0, error: 0, ok: true }
	const far = term(from + 1e7)
	if (!(Math.abs(far - 1) < 1e-3)) return failure(Number.isNaN(far) ? 'no value' : 'diverges', from + 1e7)

	// Richardson: each column removes the next power of 1/N, as N doubles from row to row.
	let previous = [partial[0]]
	let best: SeriesValue = failure('unknown')
	for (let row = 1; row < levels; row++) {
		const current = [partial[row]]
		for (let column = 1; column <= row; column++) {
			const factor = 2 ** column
			current[column] = (factor * current[column - 1] - previous[column - 1]) / (factor - 1)
			const error = Math.abs(current[column] - previous[column - 1])
			if (Number.isFinite(current[column]) && error < best.error) best = { value: current[column], error, ok: true }
		}
		previous = current
	}
	return best.ok && best.error <= agreement * Math.max(1, Math.abs(best.value)) ? best : failure('unknown')
}

/** An answer that isn't ok. */
function failure(problem: 'diverges' | 'no value' | 'unknown', at?: number): SeriesValue {
	return { value: Number.NaN, error: Number.POSITIVE_INFINITY, ok: false, problem, ...(at !== undefined && { at }) }
}

/**
 * Whether the terms may tend to 0, comparing them 10^2 and 10^15 past the start: true, or the failure to
 * give. Terms that shrink by half or more are left to the method that sums them. Terms that grow or hold
 * their size diverge (Σ 1/k^0.01, Σ (-1)^k); but alternating terms that shrink by less than half may
 * still tend to 0 (Σ (-1)^k / k^0.01 converges), or may not (Σ (-1)^k (1 + 1/k)), which the numbers can't
 * tell: that is `unknown`.
 * @param alternating - whether the first terms alternate in sign
 */
function tendsToZero(term: (k: number) => number, from: number, alternating: boolean): true | SeriesValue {
	const near = largestNear(term, from + 100)
	if (typeof near !== 'number') return near
	const far = largestNear(term, from + 1e15)
	if (typeof far !== 'number') return far
	if (far < near / 2) return true
	return alternating && far < near ? failure('unknown') : failure('diverges')
}

/**
 * The largest size of the 8 terms from k on: one term alone may be near 0 by chance (sin k is, at k = 355),
 * which would read as shrinking or growing. ∞ for a term past the largest float.
 */
function largestNear(term: (k: number) => number, k: number): number | SeriesValue {
	let largest = 0
	for (let j = k; j < k + 8; j++) {
		const value = term(j)
		if (Number.isNaN(value)) return failure('no value', j)
		largest = Math.max(largest, Math.abs(value))
	}
	return largest
}

/** Whether terms alternate in sign, none of them 0. */
function alternates(terms: readonly number[]): boolean {
	return terms.every((value, i) => value !== 0 && (i === 0 || Math.sign(value) === -Math.sign(terms[i - 1])))
}

/** A series whose terms shrink at least geometrically: added until a whole run of them doesn't change the sum. */
function geometric(term: (k: number) => number, from: number): SeriesValue {
	let sum = 0
	let quiet = 0
	for (let k = from; k < from + 200_000; k++) {
		const value = term(k)
		if (!Number.isFinite(value)) return failure('no value', k)
		const next = sum + value
		quiet = Math.abs(value) <= 1e-17 * Math.abs(next) || value === 0 ? quiet + 1 : 0
		sum = next
		if (quiet >= 20) return { value: sum, error: 1e-16 * Math.abs(sum), ok: true }
	}
	return failure('unknown')
}

/**
 * An alternating series: the first terms added, the tail by Cohen–Villegas–Zagier's algorithm 1, done with
 * 24 and with 34 terms; trusted when the two agree.
 */
function alternating(term: (k: number) => number, from: number): SeriesValue {
	const start = from + 32
	let head = 0
	for (let k = from; k < start; k++) head += term(k)
	const sign = Math.sign(term(start))
	const size = (j: number) => sign * (j % 2 === 0 ? 1 : -1) * term(start + j)
	const tail = (n: number): number => {
		let d = (3 + Math.sqrt(8)) ** n
		d = (d + 1 / d) / 2
		let b = -1
		let c = -d
		let s = 0
		for (let k = 0; k < n; k++) {
			c = b - c
			s += c * size(k)
			b = ((k + n) * (k - n) * b) / ((k + 0.5) * (k + 1))
		}
		return (sign * s) / d
	}
	const coarse = head + tail(24)
	const fine = head + tail(34)
	if (!Number.isFinite(fine)) return failure('unknown')
	const error = Math.abs(fine - coarse)
	return error <= agreement * Math.max(1, Math.abs(fine)) ? { value: fine, error, ok: true } : failure('unknown')
}

/** How closely Euler–Maclaurin's tail integral is worked out. */
const tailTolerance: Tolerance = { relative: 1e-14, absolute: 1e-300, maxIntervals: 500, presplit: 4 }

/**
 * A slowly shrinking series of one sign: Σ_{k<N} a(k) + ∫_N^∞ a(x) dx + a(N)/2 − a′(N)/12 + a‴(N)/720, done
 * with N 64 and 128 past the start; trusted when the two agree. A tail integral that won't settle is a
 * diverging series only when `integralDiverges` shows it.
 */
function eulerMaclaurin(term: (k: number) => number, from: number): SeriesValue {
	const withCut = (cut: number): number | SeriesValue => {
		let head = 0
		for (let k = from; k < cut; k++) head += term(k)
		const integral = integrate(term, cut, Number.POSITIVE_INFINITY, tailTolerance)
		if (!integral.ok) return failure(integral.problem !== 'no value' && integralDiverges(term, from) ? 'diverges' : 'unknown')
		const first = numericDerivative(term, cut, 1).value
		const third = numericDerivative(term, cut, 3).value
		return head + integral.value + term(cut) / 2 - first / 12 + third / 720
	}
	const coarse = withCut(from + 64)
	if (typeof coarse !== 'number') return coarse
	const fine = withCut(from + 128)
	if (typeof fine !== 'number') return fine
	const error = Math.abs(fine - coarse)
	return Number.isFinite(fine) && error <= agreement * Math.max(1, Math.abs(fine)) ? { value: fine, error, ok: true } : failure('unknown')
}

/** The decades `integralDiverges` integrates over, as powers of 10 past the start. */
const decades = [3, 30, 100, 200, 300]

/**
 * Whether the integral test shows a series of one sign diverging: the integral of a(x) over a decade never
 * shrinks, from 10^3 out to 10^301 past the start (to rounding). Σ 1/k adds ln 10 every decade and Σ 1/√k
 * more and more. A quadrature that merely won't settle says nothing: Σ 1/k^1.01 converges though its tail
 * integral is too slow to work out, and its decades shrink by 2% each. Σ 1/(k ln k) diverges, but its
 * decades shrink too, so it is left unknown rather than claimed either way.
 * → NOTE: 1/k^(1 + ε) with ε below about 10^-12 would read as diverging; it adds up to more than 10^12.
 */
function integralDiverges(term: (k: number) => number, from: number): boolean {
	let previous = 0
	for (const power of decades) {
		const part = integrate(term, from + 10 ** power, from + 10 ** (power + 1))
		const size = Math.abs(part.value)
		if (!part.ok || !(size > 0) || size < (1 - 1e-9) * previous) return false
		previous = size
	}
	return true
}
