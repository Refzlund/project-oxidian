/*
	──────────────────────────────
	   Special functions (numbers)
	──────────────────────────────
	Plain-number special functions the spreadsheet functions are built on: the error function,
	gamma, the incomplete beta and gamma functions, and the normal, t, χ², F and binomial
	distributions built on them, plus zeta. No cell values here; `special.ts`,
	`distributions.ts` and friends read arguments and report errors.

	→ NOTE: these replace formula.js (jStat) where it measured wrong against Sheets or against
	  mpmath at 40 digits (2026-12-11, formula.js 4.6.1): its erfc loses relative precision in
	  the tails (ERFC(5) 1.53744e-12 against 1.537460e-12; ERFC(10) is 0); its gamma is off by
	  2.8e-9 (GAMMA(4.5) 11.63172843 against 11.631728397); its incomplete beta by up to 6e-9, so
	  its t, F and beta functions too (T.DIST.RT(1.96, 60) 0.0273224650 against Sheets'
	  0.027322464868265; F.DIST(1, 1, 1, TRUE) 0.50000001801 against 0.5; BETA.DIST(0.3, 0.5,
	  0.5) 0.369010117 against 0.369010120); its χ² and F right tails are computed as 1 − the
	  cumulative and lose everything far out; and its cumulative binomial is rounded to 10
	  decimals (BINOM.DIST(3, 100, 0.3, TRUE) gives 0 against 4.43e-12). Re-check before
	  switching back after an upgrade: the rows marked "formula.js:" in the tests fail on its
	  answers.
	→ Accuracy: about 1e-13 relative or better, measured against mpmath and scipy in the tests,
	  including χ², F and binomial at 10^8 to 10^10 degrees of freedom or trials.
	→ GOTCHA: Student's t far into its tail at a million or more degrees of freedom is the one
	  known weak spot: T.DIST.RT(5, 1E6) is off by 5e-9 relative and T.DIST.RT(5, 1E10) by 8e-8,
	  because the incomplete beta's continued fraction cancels at those sizes. Up to about 10^5
	  degrees of freedom, or for tails above 1e-3, it is accurate. Temme's uniform expansion
	  (TOMS 708's BGRAT) would close it.
*/

/*
	──────────────────────────────
	        Error function
	──────────────────────────────
*/

/** 2/√π. */
const twoOverRootPi = 2 / Math.sqrt(Math.PI)

/**
 * erf(x) by its series `2x/√π · e^(-x²) · Σ (2x²)ⁿ / (1·3·…·(2n+1))`, whose terms are all
 * positive, so nothing cancels. Used where |x| < 2.
 */
function erfSeries(x: number): number {
	const xx = x * x
	let term = 1
	let total = 1
	for (let n = 1; n < 200; n++) {
		term *= (2 * xx) / (2 * n + 1)
		total += term
		if (term < total * 1e-17) break
	}
	return twoOverRootPi * x * Math.exp(-xx) * total
}

/**
 * erfc(x) for x ≥ 2 by its continued fraction `e^(-x²)/√π · 1/(x + ½/(x + 1/(x + (3/2)/(x + …))))`,
 * evaluated with the modified Lentz method. Keeps full relative precision far into the tail.
 */
function erfcFraction(x: number): number {
	const tiny = 1e-300
	let f = x
	let c = x
	let d = 0
	for (let n = 1; n < 500; n++) {
		const a = n / 2
		d = x + a * d
		d = d === 0 ? tiny : 1 / d
		c = x + a / c
		if (c === 0) c = tiny
		const delta = c * d
		f *= delta
		if (Math.abs(delta - 1) < 1e-16) break
	}
	return Math.exp(-x * x) / (Math.sqrt(Math.PI) * f)
}

/** The error function erf(x). */
export function erf(x: number): number {
	if (Math.abs(x) < 2) return erfSeries(x)
	return x > 0 ? 1 - erfcFraction(x) : erfcFraction(-x) - 1
}

/** The complementary error function erfc(x) = 1 − erf(x), accurate in the tail. */
export function erfc(x: number): number {
	if (x >= 2) return erfcFraction(x)
	if (x <= -2) return 2 - erfcFraction(-x)
	return 1 - erfSeries(x)
}

/*
	──────────────────────────────
	            Gamma
	──────────────────────────────
	Lanczos' approximation (g = 7, 9 terms), with the reflection formula below ½.
*/

/** Lanczos' g and series coefficients for g = 7, n = 9 (Godfrey's set: about 15 digits for real x ≥ ½). */
const lanczosG = 7
const lanczos = [
	0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
	-0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
]

/** The Lanczos series sum for x ≥ ½ (with x already reduced by 1). */
function lanczosSum(x: number): number {
	let total = lanczos[0]
	for (let i = 1; i < lanczos.length; i++) total += lanczos[i] / (x + i)
	return total
}

/**
 * Γ(x) for real x. Integers up to 171 are exact products; poles (0, −1, −2…) give NaN and
 * results beyond the double range give Infinity, so callers report `#NUM!`.
 */
export function gamma(x: number): number {
	if (Number.isInteger(x)) {
		if (x <= 0) return Number.NaN
		if (x > 171) return Number.POSITIVE_INFINITY
		let product = 1
		for (let i = 2; i < x; i++) product *= i
		return product
	}
	if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x))
	const reduced = x - 1
	const t = reduced + lanczosG + 0.5
	// t^(x−½) overflows before Γ(x) does near 171; square a half power instead.
	const half = t ** ((reduced + 0.5) / 2)
	return Math.sqrt(2 * Math.PI) * half * (half * Math.exp(-t)) * lanczosSum(reduced)
}

/** ln|Γ(x)| for x > 0. */
export function lnGamma(x: number): number {
	if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lnGamma(1 - x)
	const reduced = x - 1
	const t = reduced + lanczosG + 0.5
	return 0.5 * Math.log(2 * Math.PI) + (reduced + 0.5) * Math.log(t) - t + Math.log(lanczosSum(reduced))
}

/** The beta function B(a, b) = Γ(a)Γ(b)/Γ(a+b); NaN at the poles. */
export function betaFunction(a: number, b: number): number {
	if (a > 0 && b > 0) return Math.exp(lnGamma(a) + lnGamma(b) - lnGamma(a + b))
	return (gamma(a) * gamma(b)) / gamma(a + b)
}

/*
	──────────────────────────────
	      Saddle-point terms
	──────────────────────────────
	Catherine Loader's method ("Fast and accurate computation of binomial probabilities", 2000,
	as in R's dbinom): xᵃ(1−x)ᵇ/B(a, b) and xᵃe⁻ˣ/Γ(a) without subtracting log-gammas, which
	cancel. ln Γ(a+b) − ln Γ(a) − ln Γ(b) loses about 1e-16 × a, so at a billion degrees of
	freedom it alone was off by 1e-7.
*/

/** The error of Stirling's formula: ln Γ(n+1) − ((n + ½) ln n − n + ln √(2π)). */
function stirlingError(n: number): number {
	if (n <= 15) return lnGamma(n + 1) - (n + 0.5) * Math.log(n) + n - 0.5 * Math.log(2 * Math.PI)
	const nn = n * n
	return (1 / 12 - (1 / 360 - (1 / 1260 - (1 / 1680 - 1 / 1188 / nn) / nn) / nn) / nn) / n
}

/** x ln(x/m) + m − x, the deviance term, computed without cancellation when x is near m. */
function deviance(x: number, m: number): number {
	if (Math.abs(x - m) < 0.1 * (x + m)) {
		let v = (x - m) / (x + m)
		let total = (x - m) * v
		let power = 2 * x * v
		v *= v
		for (let j = 1; j < 1000; j++) {
			power *= v
			const next = total + power / (2 * j + 1)
			if (next === total) return next
			total = next
		}
		return total
	}
	return x * Math.log(x / m) + m - x
}

/**
 * Γ(n+1)/(Γ(k+1)Γ(n−k+1)) · pᵏ(1−p)ⁿ⁻ᵏ for real 0 < k < n and 0 < p < 1: the binomial
 * probability, extended to real counts.
 * @param q - 1 − p, when the caller knows it more exactly than `1 - p` computes it
 */
function binomialTerm(k: number, n: number, p: number, q = 1 - p): number {
	const logTerm = stirlingError(n) - stirlingError(k) - stirlingError(n - k) - deviance(k, n * p) - deviance(n - k, n * q)
	return Math.exp(logTerm) * Math.sqrt(n / (2 * Math.PI * k * (n - k)))
}

/** λᵃe⁻λ/Γ(a+1) for real a > 0: the Poisson probability, extended to real counts. */
function poissonTerm(a: number, lambda: number): number {
	return Math.exp(-stirlingError(a) - deviance(a, lambda)) / Math.sqrt(2 * Math.PI * a)
}

/** How many terms a series or continued fraction around a parameter this large may need. */
const iterationLimit = (size: number) => 1000 + Math.ceil(100 * Math.sqrt(size))

/*
	──────────────────────────────
	   Regularized incomplete beta
	──────────────────────────────
*/

/**
 * The continued fraction of the incomplete beta function (modified Lentz), for x < (a+1)/(a+b+2).
 * @param complement - 1 − x, exactly
 */
function betaFraction(x: number, a: number, b: number, complement: number): number {
	const tiny = 1e-300
	let c = 1
	// 1 − (a+b)x/(a+1), rearranged so it doesn't cancel when a is large and x near 1.
	let d = (1 - b + (a + b) * complement) / (a + 1)
	if (Math.abs(d) < tiny) d = tiny
	d = 1 / d
	let h = d
	const limit = iterationLimit(Math.max(a, b))
	for (let m = 1; m <= limit; m++) {
		const m2 = 2 * m
		let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2))
		d = 1 + aa * d
		if (Math.abs(d) < tiny) d = tiny
		c = 1 + aa / c
		if (Math.abs(c) < tiny) c = tiny
		d = 1 / d
		h *= d * c
		aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1))
		d = 1 + aa * d
		if (Math.abs(d) < tiny) d = tiny
		c = 1 + aa / c
		if (Math.abs(c) < tiny) c = tiny
		d = 1 / d
		const delta = d * c
		h *= delta
		if (Math.abs(delta - 1) < 1e-16) break
	}
	return h
}

/**
 * The hypergeometric series 2F1(a+b, 1; a+1; x) = Σ ∏ (a+b+j)x/(a+1+j), for (a+b)x small. All its
 * terms are positive, so nothing cancels.
 */
function betaSeries(x: number, a: number, b: number): number {
	let term = 1
	let total = 1
	const limit = iterationLimit(a + b)
	for (let n = 1; n < limit; n++) {
		term *= ((a + b + n - 1) * x) / (a + n)
		total += term
		if (term < total * 1e-17) break
	}
	return total
}

/**
 * The regularized incomplete beta function I_x(a, b) for 0 ≤ x ≤ 1, a, b > 0.
 * @param complement - 1 − x. → Pass it whenever it is known exactly: near x = 1, `1 - x` keeps
 *   only a few digits (at a billion degrees of freedom T.DIST.RT lost 8 of them that way).
 */
export function incompleteBeta(x: number, a: number, b: number, complement = 1 - x): number {
	if (x <= 0) return 0
	if (complement <= 0) return 1
	// xᵃ(1−x)ᵇ/B(a, b) = ab/(a+b) × the binomial term of a successes in a + b trials at chance x.
	const front = ((a * b) / (a + b)) * binomialTerm(a, a + b, x, complement)
	const seriesBelow = (a + b) * x < 100 && x < 0.5
	const seriesAbove = (a + b) * complement < 100 && complement < 0.5
	if (seriesBelow) return (front * betaSeries(x, a, b)) / a
	if (x < (a + 1) / (a + b + 2)) {
		// The continued fraction cancels when a + b is huge (about 4e-17 × (a + b) relative: T.DIST.RT
		// at a billion degrees of freedom lost 8 digits), so there prefer 1 − the series from above,
		// unless the result is so small that the subtraction would lose more.
		if (seriesAbove && a + b > 1e4) {
			const fromAbove = 1 - (front * betaSeries(complement, b, a)) / b
			if (fromAbove > 1e-3) return fromAbove
		}
		return (front * betaFraction(x, a, b, complement)) / a
	}
	if (seriesAbove) return 1 - (front * betaSeries(complement, b, a)) / b
	return 1 - (front * betaFraction(complement, b, a, x)) / b
}

/*
	──────────────────────────────
	  Regularized incomplete gamma
	──────────────────────────────
	P(a, x) by its series below x = a + 1, Q(a, x) = 1 − P by its continued fraction above, so
	whichever is small is computed directly and keeps its relative precision.
*/

/** xᵃe⁻ˣ/Γ(a), the factor both expansions share: a × the Poisson term of a at x. */
const gammaFront = (a: number, x: number) => a * poissonTerm(a, x)

/** P(a, x) by series, for x < a + 1. */
function gammaSeries(a: number, x: number): number {
	let term = 1 / a
	let total = term
	const limit = iterationLimit(Math.max(a, x))
	for (let n = 1; n < limit; n++) {
		term *= x / (a + n)
		total += term
		if (Math.abs(term) < Math.abs(total) * 1e-17) break
	}
	return total * gammaFront(a, x)
}

/** Q(a, x) by continued fraction (modified Lentz), for x ≥ a + 1. */
function gammaFraction(a: number, x: number): number {
	const tiny = 1e-300
	let b = x + 1 - a
	let c = 1 / tiny
	let d = 1 / b
	let h = d
	const limit = iterationLimit(Math.max(a, x))
	for (let i = 1; i < limit; i++) {
		const an = -i * (i - a)
		b += 2
		d = an * d + b
		if (Math.abs(d) < tiny) d = tiny
		c = b + an / c
		if (Math.abs(c) < tiny) c = tiny
		d = 1 / d
		const delta = d * c
		h *= delta
		if (Math.abs(delta - 1) < 1e-16) break
	}
	return gammaFront(a, x) * h
}

/** The regularized lower incomplete gamma function P(a, x), for a > 0, x ≥ 0. */
export function lowerGamma(a: number, x: number): number {
	if (x <= 0) return 0
	return x < a + 1 ? gammaSeries(a, x) : 1 - gammaFraction(a, x)
}

/** The regularized upper incomplete gamma function Q(a, x) = 1 − P(a, x), accurate when small. */
export function upperGamma(a: number, x: number): number {
	if (x <= 0) return 1
	return x < a + 1 ? 1 - gammaSeries(a, x) : gammaFraction(a, x)
}

/*
	──────────────────────────────
	     Solving for an inverse
	──────────────────────────────
*/

/**
 * The x ≥ 0 where a monotone function of x reaches a target, by doubling an upper bound from 1
 * and then bisecting to full double precision (bisection can't diverge, and its ~100 steps cost
 * little next to a spreadsheet recalculation).
 * @param increasing - whether `fn` rises with x (a cumulative distribution) or falls (a right tail)
 * @returns Infinity when no finite x reaches the target
 */
export function solveMonotone(fn: (x: number) => number, target: number, increasing: boolean): number {
	const below = (x: number) => (increasing ? fn(x) < target : fn(x) > target)
	let low = 0
	let high = 1
	while (below(high)) {
		low = high
		high *= 2
		if (high > 1e300) return Number.POSITIVE_INFINITY
	}
	for (let i = 0; i < 2000; i++) {
		const middle = (low + high) / 2
		if (middle === low || middle === high) break
		if (below(middle)) low = middle
		else high = middle
	}
	return (low + high) / 2
}

/*
	──────────────────────────────
	    χ², F, beta, binomial
	──────────────────────────────
*/

/** The χ² cumulative distribution with k degrees of freedom. */
export const chiSquaredCdf = (x: number, k: number) => lowerGamma(k / 2, x / 2)

/** The χ² right tail with k degrees of freedom. */
export const chiSquaredRightTail = (x: number, k: number) => upperGamma(k / 2, x / 2)

/** The χ² density with k degrees of freedom (Infinity at 0 for k < 2). */
export function chiSquaredPdf(x: number, k: number): number {
	if (x === 0) return k < 2 ? Number.POSITIVE_INFINITY : k === 2 ? 0.5 : 0
	return Math.exp((k / 2 - 1) * Math.log(x) - x / 2 - (k / 2) * Math.LN2 - lnGamma(k / 2))
}

/** The F cumulative distribution with d1 and d2 degrees of freedom. */
export const fCdf = (x: number, d1: number, d2: number) => (x <= 0 ? 0 : incompleteBeta((d1 * x) / (d1 * x + d2), d1 / 2, d2 / 2, d2 / (d1 * x + d2)))

/** The F right tail, computed directly so it keeps its precision when small. */
export const fRightTail = (x: number, d1: number, d2: number) => (x <= 0 ? 1 : incompleteBeta(d2 / (d2 + d1 * x), d2 / 2, d1 / 2, (d1 * x) / (d2 + d1 * x)))

/** The F density with d1 and d2 degrees of freedom (Infinity at 0 for d1 < 2). */
export function fPdf(x: number, d1: number, d2: number): number {
	if (x === 0) return d1 < 2 ? Number.POSITIVE_INFINITY : d1 === 2 ? 1 : 0
	const logDensity =
		(d1 / 2) * Math.log(d1 * x) + (d2 / 2) * Math.log(d2) - ((d1 + d2) / 2) * Math.log(d1 * x + d2) - (lnGamma(d1 / 2) + lnGamma(d2 / 2) - lnGamma((d1 + d2) / 2))
	return Math.exp(logDensity) / x
}

/** The x in [0, 1] where the regularized incomplete beta I_x(a, b) reaches p. */
export function inverseIncompleteBeta(p: number, a: number, b: number): number {
	let low = 0
	let high = 1
	for (let i = 0; i < 2000; i++) {
		const middle = (low + high) / 2
		if (middle === low || middle === high) break
		if (incompleteBeta(middle, a, b) < p) low = middle
		else high = middle
	}
	return (low + high) / 2
}

/** The binomial probability of exactly k successes in n trials (whole 0 ≤ k ≤ n). */
export function binomialPmf(k: number, n: number, p: number): number {
	if (p === 0) return k === 0 ? 1 : 0
	if (p === 1) return k === n ? 1 : 0
	if (k === 0) return Math.exp(n * Math.log1p(-p))
	if (k === n) return p ** n
	return binomialTerm(k, n, p)
}

/** The binomial probability of at most k successes in n trials: I_(1−p)(n − k, k + 1). */
export function binomialCdf(k: number, n: number, p: number): number {
	if (k >= n) return 1
	if (p === 0) return 1
	if (p === 1) return 0
	return incompleteBeta(1 - p, n - k, k + 1, p)
}

/*
	──────────────────────────────
	   Normal and t distributions
	──────────────────────────────
*/

/** The standard normal cumulative distribution Φ(z), accurate in both tails. */
export function normalCdf(z: number): number {
	return 0.5 * erfc(-z / Math.SQRT2)
}

/** The standard normal density φ(z). */
export function normalPdf(z: number): number {
	return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI)
}

/**
 * The right tail P(T > t) of Student's t distribution.
 * @param df - degrees of freedom, any positive real (Welch's test uses fractional ones)
 */
export function tRightTail(t: number, df: number): number {
	// df/(df + t²) and its complement t²/(df + t²), with t² kept from overflowing beyond |t| = 1e154.
	const squared = t * t
	const x = Number.isFinite(squared) ? df / (df + squared) : df / t / t
	const complement = Number.isFinite(squared) ? squared / (df + squared) : 1
	const tail = 0.5 * incompleteBeta(x, df / 2, 0.5, complement)
	return t > 0 ? tail : 1 - tail
}

/** Student's t density at t with `df` degrees of freedom. */
export function tPdf(t: number, df: number): number {
	const logScale = lnGamma((df + 1) / 2) - lnGamma(df / 2) - 0.5 * Math.log(df * Math.PI)
	return Math.exp(logScale - ((df + 1) / 2) * Math.log1p((t * t) / df))
}

/**
 * The t with P(T > t) = q, for 0 < q < 1: bracketed, then Newton steps kept inside the
 * bracket (bisecting when a step would leave it).
 */
export function tInverseRightTail(q: number, df: number): number {
	if (q === 0.5) return 0
	if (q > 0.5) return -tInverseRightTail(1 - q, df)
	let low = 0
	let high = 1
	while (tRightTail(high, df) > q) {
		low = high
		high *= 2
		if (high > 1e300) return Number.POSITIVE_INFINITY
	}
	let t = (low + high) / 2
	for (let i = 0; i < 300; i++) {
		const miss = tRightTail(t, df) - q
		if (miss > 0) low = t
		else high = t
		const step = miss / tPdf(t, df)
		let next = t + step
		if (!(next > low && next < high)) next = (low + high) / 2
		if (Math.abs(next - t) <= 1e-15 * Math.abs(next)) return next
		t = next
	}
	return t
}

/*
	──────────────────────────────
	        Riemann zeta
	──────────────────────────────
	Borwein's acceleration of the alternating (eta) series, and the reflection formula for s < −1.
	→ GOTCHA: not reflection near 0: it needs ζ(1 − s), and 1 − s rounds away the digits of a
	  small s, so ZETA(1E-12) came out −0.500011 instead of −0.5000000000009.
*/

/** Borwein's d_k coefficients for n = 60 terms (error about 5.8^-60). */
const borweinTerms = 60
const borweinD = (() => {
	const n = borweinTerms
	const d: number[] = []
	let total = 0
	let term = 1 / n
	for (let i = 0; i <= n; i++) {
		if (i > 0) term *= ((n + i - 1) * 4 * (n - i + 1)) / ((2 * i - 1) * (2 * i))
		total += term
		d.push(n * total)
	}
	return d
})()

/** ζ(s) for real s; NaN at the pole s = 1. */
export function zeta(s: number): number {
	if (s === 1) return Number.NaN
	if (s === 0) return -0.5
	if (s < 0 && Number.isInteger(s) && s % 2 === 0) return 0
	if (s < -1) {
		// 2ˢ πˢ⁻¹ Γ(1−s) in logs: Γ(1−s) alone overflows below s = −170 while ζ(s) doesn't until −260.
		const logScale = s * Math.LN2 + (s - 1) * Math.log(Math.PI) + lnGamma(1 - s)
		return Math.sin((Math.PI * s) / 2) * zeta(1 - s) * Math.exp(logScale)
	}
	if (s > 60) return 1 + 2 ** -s + 3 ** -s
	const n = borweinTerms
	const dn = borweinD[n]
	let eta = 0
	for (let k = 0; k < n; k++) eta += ((k % 2 === 0 ? 1 : -1) * (borweinD[k] - dn)) / (k + 1) ** s
	eta = -eta / dn
	return eta / -Math.expm1((1 - s) * Math.LN2)
}
