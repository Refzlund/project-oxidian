/*
	──────────────────────────────
	      Numeric integration
	──────────────────────────────
	A definite integral of a real function, finite or infinite bounds, by globally adaptive
	Gauss–Kronrod quadrature (the 7-point Gauss rule inside the 15-point Kronrod rule, as QUADPACK's
	QAG): the interval with the largest error estimate is halved until the estimate is small enough.

	→ KEY: the answer says whether it can be trusted (`ok`). It isn't when the error estimate stays above
	  the tolerance within the budget (a divergent integral, a pole inside, a function too rough), or when
	  the function has no value at a point inside the interval. A caller refuses then; it never shows the
	  untrusted number.
	→ KEY: an infinite range is cut at a point c ≥ 1 away from 0, and its infinite part mapped onto (0, 1] by
	  `x = c/t`, so the far end lands at t → 0, where floats are finest: the mapped integrand of `x^(-1.5)` is
	  `t^(-0.5)`, which halving near 0 resolves (`x = t/(1 - t)` puts it at t → 1, where a float holds only 16
	  digits, and gives up). The rule never evaluates an end, so a function singular at a bound (`1/√x` at
	  0) is fine too.
	→ NOTE: each finite piece is cut into `presplit` equal parts first. One 15-point rule over [-1000, 1000]
	  can miss a peak one unit wide between its points and report 0 with a small error; parts see more of it.
	  Cross-checking a symbolic answer against this one (`checks.ts`) is what catches the rest, and
	  `onlyZeros` says when every point the rule looked at was 0: the one miss a caller can see.
*/

/** How closely to work an integral out, and how much work it may take. */
export interface Tolerance {
	/** The error allowed relative to the integral's size. */
	relative: number
	/** The error allowed whatever the size (an integral near 0). */
	absolute: number
	/** The most intervals the integral may be cut into. */
	maxIntervals: number
	/** How many equal parts each piece is cut into before adapting. */
	presplit: number
}

/** The tolerance for a definite integral answered on its own: about 13 digits. */
export const standardTolerance: Tolerance = { relative: 1e-13, absolute: 1e-15, maxIntervals: 2000, presplit: 16 }

/** An integral worked out numerically. */
export interface Quadrature {
	/** The integral's value. */
	value: number
	/** The estimated error of `value`. */
	error: number
	/** Whether the estimate met the tolerance and the function had a value everywhere it was asked. */
	ok: boolean
	/** How many times the function was called. */
	evaluations: number
	/**
	 * Why it isn't ok, for the person: it diverges (the estimate never settles, or the function is infinite
	 * at a point inside), or the function has no value at a point inside.
	 */
	problem?: 'diverges' | 'no value'
	/** A point inside the interval where the function had no value or was infinite. */
	at?: number
	/**
	 * Set when every value the function gave was 0. A trusted 0 then says only that the points the rule
	 * looked at were 0: a peak narrow enough to fall between them (`e^(-(x - 1000)²)` over ℝ underflows to 0
	 * at every one) reads as 0 too, so a caller with nothing else to go on refuses it.
	 */
	onlyZeros?: true
}

/** Gauss–Kronrod 7-15: the Kronrod nodes on [0, 1] (the Gauss nodes are the odd-numbered ones; the last is the center). */
const kronrodNodes = [
	0.991455371120812639206854697526329, 0.949107912342758524526189684047851, 0.864864423359769072789712788640926, 0.741531185599394439863864773280788, 0.58608723546769113029414483825873,
	0.405845151377397166906606412076961, 0.207784955007898467600689403773245, 0
]
const kronrodWeights = [
	0.02293532201052922496373200805897, 0.063092092629978553290700663189204, 0.104790010322250183839876322541518, 0.140653259715525918745189590510238, 0.16900472663926790282658342659855,
	0.190350578064785409913256402421014, 0.204432940075298892414161999234649, 0.209482141084727828012999174891714
]
const gaussWeights = [0.129484966168869693270611432679082, 0.27970539148927666790146777142378, 0.381830050505118944950369775488975, 0.417959183673469387755102040816327]

/** A finite piece of the range in its own variable t: the integrand there and the map back to x. */
interface Piece {
	g: (t: number) => number
	a: number
	b: number
	x: (t: number) => number
}

/** One interval, ready to be halved: its piece, its ends in that piece's t, its estimate and its error. */
interface Interval {
	piece: Piece
	a: number
	b: number
	value: number
	error: number
}

/**
 * @description The integral of `f` from `from` to `to` (either may be ±Infinity; `from > to` gives the
 * negative of the other way round).
 * @param f - the function; NaN where it has no value. A non-finite value at a point the rule asks for makes
 *   the answer untrusted, as such a point is inside the interval.
 * @example integrate((x) => x * x, 0, 3).value // 9
 */
export function integrate(f: (x: number) => number, from: number, to: number, tolerance: Tolerance = standardTolerance): Quadrature {
	if (Number.isNaN(from) || Number.isNaN(to)) return { value: Number.NaN, error: Number.POSITIVE_INFINITY, ok: false, evaluations: 0, problem: 'no value' }
	if (from === to) return { value: 0, error: 0, ok: true, evaluations: 0 }
	if (from > to) {
		const reversed = integrate(f, to, from, tolerance)
		return { ...reversed, value: -reversed.value }
	}
	return adapt(pieces(f, from, to), tolerance)
}

/**
 * @description Why a trusted result may be a peak the rule stepped over, or null: every value it saw was 0
 * (`onlyZeros`), or it came out no larger than the tolerance's absolute error, so it can't be told from 0.
 * The second is a peak whose far tail the rule saw: `e^(-(x - 100)²)` over ℝ comes out 8e-223, not √π. A
 * caller with no exact answer to compare refuses either.
 * @param tolerance - the tolerance the result was worked out with
 */
export function missedPeakReason(result: Quadrature, tolerance: Tolerance): string | null {
	if (!result.ok) return null
	if (result.onlyZeros) return 'The integrand was 0 at every point the numbers looked at, so a narrow peak between them can’t be ruled out.'
	if (Math.abs(result.value) <= tolerance.absolute) return 'The integral came out too small for the numbers to tell from 0, as a narrow peak they stepped over would.'
	return null
}

/** The identity piece of [a, b]. */
const finite = (f: (x: number) => number, a: number, b: number): Piece => ({ g: f, a, b, x: (t) => t })

/** [c, ∞) for c > 0, as x = c/t on (0, 1]: dx = c/t² dt (the sign is taken up by running t from 0 to 1). */
function upward(f: (x: number) => number, c: number): Piece {
	const x = (t: number) => c / t
	return { g: (t) => scaled(f(x(t)), c / (t * t)), a: 0, b: 1, x }
}

/** (-∞, -c] for c > 0, as x = -c/t on (0, 1]. */
function downward(f: (x: number) => number, c: number): Piece {
	const x = (t: number) => -c / t
	return { g: (t) => scaled(f(x(t)), c / (t * t)), a: 0, b: 1, x }
}

/** The range from `from` to `to` (from < to) as finite pieces. */
function pieces(f: (x: number) => number, from: number, to: number): Piece[] {
	const lowerInfinite = from === Number.NEGATIVE_INFINITY
	const upperInfinite = to === Number.POSITIVE_INFINITY
	if (!lowerInfinite && !upperInfinite) return [finite(f, from, to)]
	if (lowerInfinite && upperInfinite) return [downward(f, 1), finite(f, -1, 1), upward(f, 1)]
	if (upperInfinite) {
		const cut = Math.max(from, 0) + 1
		return [finite(f, from, cut), upward(f, cut)]
	}
	const cut = Math.max(-to, 0) + 1
	return [downward(f, cut), finite(f, -cut, to)]
}

/**
 * A mapped value times its Jacobian. Far out the function is often exactly 0 (an underflowed `e^(-x²)`)
 * while the Jacobian overflows; 0 times it is 0, not NaN.
 * → GOTCHA: a Jacobian past the largest float times a value that ISN'T 0 is infinite, never 0. Halving
 *   towards t = 0 only reaches t² < 1e-308 when the integral won't settle (∫ 1/x to ∞ halves there
 *   for ever); taking that interval as 0 once read as convergence at 355 for ∫ 1/x from 1 to ∞.
 */
function scaled(value: number, jacobian: number): number {
	return value === 0 ? 0 : value * jacobian
}

/** Globally adaptive Gauss–Kronrod over the pieces. */
function adapt(all: Piece[], tolerance: Tolerance): Quadrature {
	let evaluations = 0
	let nonzero = false
	let trouble: { problem: 'diverges' | 'no value'; at: number } | undefined
	const rule = (piece: Piece, left: number, right: number): Interval => {
		const center = (left + right) / 2
		const half = (right - left) / 2
		let kronrod = 0
		let gauss = 0
		for (let i = 0; i < kronrodNodes.length; i++) {
			const offset = half * kronrodNodes[i]
			const points = offset === 0 ? [center] : [center - offset, center + offset]
			let sum = 0
			for (const point of points) {
				const value = piece.g(point)
				evaluations++
				if (value !== 0) nonzero = true
				if (!Number.isFinite(value) && !trouble) trouble = { problem: Number.isNaN(value) ? 'no value' : 'diverges', at: piece.x(point) }
				sum += value
			}
			kronrod += kronrodWeights[i] * sum
			// The Gauss nodes are the Kronrod nodes 1, 3, 5 and 7 (the center).
			if (i % 2 === 1) gauss += gaussWeights[(i - 1) / 2] * sum
		}
		return { piece, a: left, b: right, value: kronrod * half, error: Math.abs((kronrod - gauss) * half) }
	}
	const stopped = (): Quadrature => ({ value: Number.NaN, error: Number.POSITIVE_INFINITY, ok: false, evaluations, ...trouble! })

	const intervals: Interval[] = []
	for (const piece of all) {
		const width = (piece.b - piece.a) / tolerance.presplit
		for (let i = 0; i < tolerance.presplit; i++) {
			intervals.push(rule(piece, piece.a + i * width, i === tolerance.presplit - 1 ? piece.b : piece.a + (i + 1) * width))
		}
	}
	if (trouble) return stopped()

	for (;;) {
		const value = intervals.reduce((total, part) => total + part.value, 0)
		const error = intervals.reduce((total, part) => total + part.error, 0)
		if (error <= Math.max(tolerance.absolute, tolerance.relative * Math.abs(value))) return { value, error, ok: true, evaluations, ...(nonzero ? {} : { onlyZeros: true as const }) }
		if (intervals.length >= tolerance.maxIntervals) return { value, error, ok: false, evaluations, problem: 'diverges' }

		let worst = 0
		for (let i = 1; i < intervals.length; i++) if (intervals[i].error > intervals[worst].error) worst = i
		const { piece, a: left, b: right } = intervals[worst]
		const middle = (left + right) / 2
		// Halved past what floats can tell apart: a singularity the rule can't get closer to.
		if (!(middle > left && middle < right)) return { value, error, ok: false, evaluations, problem: 'diverges' }
		intervals.splice(worst, 1, rule(piece, left, middle), rule(piece, middle, right))
		if (trouble) return stopped()
	}
}
