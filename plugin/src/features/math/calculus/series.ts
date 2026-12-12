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
 * products approach it so: Π (1 - 1/k²) to N is (N + 1)/(2N)). Trusted when the extrapolation settles and
 * the product of 16,384 factors is no further from it than that of 8,192.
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
	if (!best.ok || best.error > agreement * Math.max(1, Math.abs(best.value))) return failure('unknown')

	// As many factors again must bring the partial product no further from the value than it was: a factor
	// out of line past the ones extrapolated from (1 + e^(-(k - 10000)²)) would move it away.
	for (const end = from + 64 * 2 ** levels; k < end; k++) {
		const value = term(k)
		if (!Number.isFinite(value)) return failure('no value', k)
		product *= value
	}
	const before = Math.abs(partial[levels - 1] - best.value)
	return Math.abs(product - best.value) <= before + agreement * Math.max(1, Math.abs(best.value)) ? best : failure('unknown')
}

/** An answer that isn't ok. */
function failure(problem: 'diverges' | 'no value' | 'unknown', at?: number): SeriesValue {
	return { value: Number.NaN, error: Number.POSITIVE_INFINITY, ok: false, problem, ...(at !== undefined && { at }) }
}

/**
 * Whether the terms may tend to 0, comparing them 10^2 past the start with 10^7 and 10^15 past it: true,
 * or the failure to give.
 * - Terms that shrink by half or more by either far point are left to the method that sums them. Two far
 *   points, as one may be noise: sin(πk) is 10^-9 at k = 10^7 but anything at 10^15, where πk has no
 *   digits left after the point.
 * - Terms that are 0 near the start and far out are left to it too (they may stop at some k).
 * - Terms as large far out as near the start diverge (Σ 1, Σ (-1)^k, Σ k).
 * - Terms that shrink, but by less than half, may tend to 0 or not: alternating (Σ (-1)^k / k^0.01
 *   converges, Σ (-1)^k (1 + 1/k) doesn't), they are unknown; of one sign, they diverge only where the
 *   integral test shows it (Σ 1/k^0.01 does; Σ e^(-k/10^18) converges, to 10^18).
 * @param alternating - whether the first terms alternate in sign
 */
function tendsToZero(term: (k: number) => number, from: number, alternating: boolean): true | SeriesValue {
	const near = largestNear(term, from + 100)
	if (typeof near !== 'number') return near
	const middle = largestNear(term, from + 1e7)
	if (typeof middle !== 'number') return middle
	const far = largestNear(term, from + 1e15)
	if (typeof far !== 'number') return far
	const smallest = Math.min(middle, far)
	if (near === 0) return smallest === 0 ? true : failure('unknown')
	if (smallest < near / 2) return true
	if (smallest >= near) return failure('diverges')
	if (alternating) return failure('unknown')
	return integralDiverges(term, from) ? failure('diverges') : failure('unknown')
}

/**
 * The largest size of the 8 terms from k on: ∞ past the largest float, the failure to give where one has
 * no value. One term alone may be 0 or near it by chance, and read as terms that never shrink:
 * sin²(πk/2)/(k + 1)^1.5 is float noise (10⁻³²) at k = 100, and larger noise at 10⁷.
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

/**
 * Whether the terms 10^7 or 10^15 past the start are under half of those 100 past it, as `tendsToZero`
 * reads them, where they can be read: terms with no value far out (1/FACT(k), where FACT overflows) can't
 * say otherwise, and terms 0 100 past the start (a bump before them) leave nothing to compare.
 */
function farShrinks(term: (k: number) => number, from: number): boolean {
	const size = (k: number) => {
		const largest = largestNear(term, k)
		return typeof largest === 'number' ? largest : null
	}
	const near = size(from + 100)
	if (near === null || near === 0) return true
	const far = [size(from + 1e7), size(from + 1e15)].filter((each) => each !== null)
	return far.length === 0 || Math.min(...far) < near / 2
}

/** Whether terms alternate in sign, none of them 0. */
function alternates(terms: readonly number[]): boolean {
	return terms.every((value, i) => value !== 0 && (i === 0 || Math.sign(value) === -Math.sign(terms[i - 1])))
}

/** How many terms are always added one by one: a bump among them (e^(-(k - 1000)²)) is summed, not guessed. */
const termsRead = 4096

/**
 * A series whose first terms shrink at least geometrically: every term added up to `termsRead`, then on
 * until a whole run of them doesn't change the sum. Twenty quiet terms early on settle nothing: a term
 * further on may be a bump the first ones gave no sign of. A term with no value once the sum is quiet ends
 * it there (1/FACT(k) past k = 170, where FACT overflows), as nothing past it can be read.
 */
function geometric(term: (k: number) => number, from: number): SeriesValue {
	let sum = 0
	let quiet = 0
	let nonzero = false
	// Every term read was 0: the series may be 0, or have its terms further on than were read (as a
	// quadrature that saw only zeros, `Quadrature.onlyZeros`), so it is unknown. So is one whose terms far
	// out are no smaller than 100 past the start: Σ (2^-k + 10^-30) diverges, though its sum reads 1.
	const settled = (): SeriesValue => (nonzero && farShrinks(term, from) ? { value: sum, error: 1e-16 * Math.abs(sum), ok: true } : failure('unknown'))
	for (let k = from; k < from + 200_000; k++) {
		const value = term(k)
		if (!Number.isFinite(value)) return quiet >= 20 ? settled() : failure('no value', k)
		if (value !== 0) nonzero = true
		const next = sum + value
		quiet = Math.abs(value) <= 1e-17 * Math.abs(next) || value === 0 ? quiet + 1 : 0
		sum = next
		if (quiet >= 20 && k >= from + termsRead) return settled()
	}
	return failure('unknown')
}

/**
 * An alternating series: the first 32 terms added and the tail accelerated (`acceleratedFrom`); trusted
 * when the same with the first `termsRead` terms added agrees, so a term out of line among those (a bump)
 * is caught rather than smoothed over by the acceleration.
 */
function alternating(term: (k: number) => number, from: number): SeriesValue {
	const near = acceleratedFrom(term, from, from + 32)
	if (!near.ok) return near
	const far = acceleratedFrom(term, from, from + termsRead)
	const agreeing = far.ok && Math.abs(far.value - near.value) <= agreement * Math.max(1, Math.abs(near.value))
	return agreeing ? near : failure('unknown')
}

/**
 * An alternating series as its terms up to `start` added, and the rest by Cohen–Villegas–Zagier's
 * algorithm 1, done with 24 and with 34 terms; trusted when the two agree.
 */
function acceleratedFrom(term: (k: number) => number, from: number, start: number): SeriesValue {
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
 * with N 64, 128 and `termsRead` past the start; trusted when all three agree (the last adds a bump among
 * the first terms one by one, where the others integrate it). A tail integral that won't settle is a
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
	if (!Number.isFinite(fine) || error > agreement * Math.max(1, Math.abs(fine))) return failure('unknown')
	const read = withCut(from + termsRead)
	if (typeof read !== 'number' || !(Math.abs(read - fine) <= agreement * Math.max(1, Math.abs(fine)))) return failure('unknown')
	return { value: fine, error, ok: true }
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
