/*
	──────────────────────────────
	  Continuous distributions
	──────────────────────────────
	Google Sheets' density, cumulative and inverse functions for the normal, log-normal, Student's
	t, χ², F, gamma, beta, exponential and Weibull distributions, with the older names Sheets still
	accepts (NORMDIST, TDIST, CHIDIST…). Each works per cell on arrays. Degrees of freedom are
	truncated to whole numbers and must be 1 to 10^10, as in Sheets.

	→ NOTE: gamma, exponential and Weibull come from formula.js, measured against mpmath to 5e-11
	  or better. The rest use `special-math.ts`, because formula.js (jStat) measured wrong: the
	  normal tails (NORM.DIST(-7, 0, 1, TRUE) 1.2798096e-12 against 1.2798125e-12); T.DIST,
	  which is always #NUM! (it reads its third argument as TDIST's tails), and the other t
	  functions, off by ~1e-8; the F and beta functions, off by up to 6e-8 (F.DIST(1, 1, 1, TRUE)
	  0.50000001801 against 0.5); the χ² and F right tails, computed as 1 − the cumulative so they
	  lose everything far out (CHISQ.DIST.RT(80, 2) 0 against 4.248e-18); and its CHIDIST and
	  CHIINV, which return other quantities altogether (CHIDIST(12.3, 5) gave the density 0.01224).
	→ GOTCHA: Sheets' BETA.DIST is always cumulative, with optional bounds:
	  `BETA.DIST(value, alpha, beta, [lower_bound], [upper_bound])` — its help page's worked
	  example gives `BETA.DIST(0.3, 5, 1, -1, 1)` = 0.1160290625. Excel's has a `cumulative`
	  argument fourth; Sheets' function list echoes Excel's, but Sheets calculates the former.
	→ UNIFORM.DIST and UNIFORM.INV are Oxidian's own; Sheets has no uniform distribution.
*/

import * as formulajs from '@formulajs/formulajs'
import type { CellError } from '../../model'
import type { Scalar } from '../values'
import { failed, numeric, outOfRange } from './arguments'
import { define, type FunctionDefinition } from './definition'
import { fromFormulajs } from './formulajs'
import {
	chiSquaredCdf,
	chiSquaredPdf,
	chiSquaredRightTail,
	fCdf,
	fPdf,
	fRightTail,
	gammaPdf,
	incompleteBeta,
	inverseIncompleteBeta,
	lowerGamma,
	normalCdf,
	normalPdf,
	solveMonotone,
	tInverseRightTail,
	tLeftTail,
	tPdf,
	tRightTail
} from './special-math'

/*
	──────────────────────────────
	     Shared argument rules
	──────────────────────────────
*/

/** Degrees of freedom as Sheets reads them: truncated, from 1 to 10^10. */
export function degreesOfFreedom(name: string, position: number, value: number): number | CellError {
	const whole = Math.trunc(value)
	if (whole < 1 || whole > 1e10) return outOfRange(name, position, value, 'between 1 and 10^10')
	return whole
}

/** A probability for an inverse function: strictly between 0 and 1. */
function probability(name: string, value: number): number | CellError {
	return value > 0 && value < 1 ? value : outOfRange(name, 1, value, 'between 0 and 1 exclusive')
}

/** An x that can't be negative. */
function nonNegative(name: string, position: number, value: number): number | CellError {
	return value >= 0 ? value : outOfRange(name, position, value, 'greater than or equal to 0')
}

/** A scale such as a standard deviation: greater than 0. */
function positive(name: string, position: number, value: number): number | CellError {
	return value > 0 ? value : outOfRange(name, position, value, 'greater than 0')
}

/*
	──────────────────────────────
	           Normal
	──────────────────────────────
*/

/**
 * The z with Φ(z) = p, for 0 < p < 1: formula.js's estimate (off by up to 1e-4 in the far tail)
 * refined by Halley steps on `normalCdf` until they stop changing it. Upper-tail probabilities
 * are solved as the mirror of 1 − p, which is exact there, so Φ(z) − p never cancels.
 */
export function normalInverse(p: number): number {
	if (p === 0.5) return 0
	if (p > 0.5) return -normalInverse(1 - p)
	let z = formulajs.NORM.S.INV(p) as number
	for (let i = 0; i < 20; i++) {
		const ratio = (normalCdf(z) - p) / normalPdf(z)
		const step = ratio / (1 + (z * ratio) / 2)
		z -= step
		if (Math.abs(step) <= 1e-15 * Math.abs(z)) break
	}
	return z
}

/** NORM.DIST / NORMDIST. */
const normalDist = (name: string) =>
	numeric(name, (x, mean, sd, cumulative) => {
		const scale = positive(name, 3, sd)
		if (failed(scale)) return scale
		const z = (x - mean) / scale
		return cumulative ? normalCdf(z) : normalPdf(z) / scale
	})

/** NORM.INV / NORMINV. */
const normalInv = (name: string) =>
	numeric(name, (p, mean, sd) => {
		const checked = probability(name, p)
		if (failed(checked)) return checked
		const scale = positive(name, 3, sd)
		if (failed(scale)) return scale
		return mean + scale * normalInverse(checked)
	})

/** NORM.S.DIST / NORMSDIST: cumulative unless the second argument is FALSE. */
const standardNormalDist = (name: string) => numeric(name, (z, cumulative = 1) => (cumulative ? normalCdf(z) : normalPdf(z)))

/** NORM.S.INV / NORMSINV. */
const standardNormalInv = (name: string) =>
	numeric(name, (p) => {
		const checked = probability(name, p)
		return failed(checked) ? checked : normalInverse(checked)
	})

/** LOGNORM.DIST / LOGNORMDIST: cumulative unless the fourth argument is FALSE. */
const logNormalDist = (name: string) =>
	numeric(name, (x, mean, sd, cumulative = 1) => {
		if (x <= 0) return outOfRange(name, 1, x, 'greater than 0')
		const scale = positive(name, 3, sd)
		if (failed(scale)) return scale
		const z = (Math.log(x) - mean) / scale
		return cumulative ? normalCdf(z) : normalPdf(z) / (x * scale)
	})

/** LOGNORM.INV / LOGINV. */
const logNormalInv = (name: string) =>
	numeric(name, (p, mean, sd) => {
		const checked = probability(name, p)
		if (failed(checked)) return checked
		const scale = positive(name, 3, sd)
		if (failed(scale)) return scale
		return Math.exp(mean + scale * normalInverse(checked))
	})

/*
	──────────────────────────────
	          Student's t
	──────────────────────────────
*/

/** T.DIST: the left-tailed cumulative distribution, or the density. */
const tDist = numeric('T.DIST', (x, df, cumulative) => {
	const degrees = degreesOfFreedom('T.DIST', 2, df)
	if (failed(degrees)) return degrees
	return cumulative ? tLeftTail(x, degrees) : tPdf(x, degrees)
})

/** T.DIST.RT: P(T > x). */
const tDistRight = numeric('T.DIST.RT', (x, df) => {
	const degrees = degreesOfFreedom('T.DIST.RT', 2, df)
	return failed(degrees) ? degrees : tRightTail(x, degrees)
})

/** T.DIST.2T: P(|T| > x), for x ≥ 0. */
const tDistTwoTailed = numeric('T.DIST.2T', (x, df) => {
	if (x < 0) return outOfRange('T.DIST.2T', 1, x, 'greater than or equal to 0')
	const degrees = degreesOfFreedom('T.DIST.2T', 2, df)
	return failed(degrees) ? degrees : 2 * tRightTail(x, degrees)
})

/** TDIST: the one- or two-tailed probability for x ≥ 0. */
const tDistLegacy = numeric('TDIST', (x, df, tails) => {
	if (x < 0) return outOfRange('TDIST', 1, x, 'greater than or equal to 0')
	const degrees = degreesOfFreedom('TDIST', 2, df)
	if (failed(degrees)) return degrees
	const wholeTails = Math.trunc(tails)
	if (wholeTails !== 1 && wholeTails !== 2) return outOfRange('TDIST', 3, tails, '1 or 2')
	return wholeTails * tRightTail(x, degrees)
})

/** T.INV: the t whose left-tailed probability is p. */
const tInv = numeric('T.INV', (p, df) => {
	const checked = probability('T.INV', p)
	if (failed(checked)) return checked
	const degrees = degreesOfFreedom('T.INV', 2, df)
	return failed(degrees) ? degrees : -tInverseRightTail(checked, degrees)
})

/** T.INV.2T / TINV: the t ≥ 0 whose two-tailed probability is p. */
const tInvTwoTailed = (name: string) =>
	numeric(name, (p, df) => {
		const checked = probability(name, p)
		if (failed(checked)) return checked
		const degrees = degreesOfFreedom(name, 2, df)
		return failed(degrees) ? degrees : tInverseRightTail(checked / 2, degrees)
	})

/*
	──────────────────────────────
	          χ² and F
	──────────────────────────────
*/

/**
 * A χ² function of (x or probability, degrees of freedom, [cumulative]).
 * @param domain - what the first argument must be: x ≥ 0, or a probability strictly between 0 and 1
 */
function chiSquared(name: string, domain: 'x' | 'probability', compute: (first: number, degrees: number, cumulative: boolean) => number) {
	return numeric(name, (first, df, cumulative = 0) => {
		const checked = domain === 'x' ? nonNegative(name, 1, first) : probability(name, first)
		if (failed(checked)) return checked
		const degrees = degreesOfFreedom(name, 2, df)
		if (failed(degrees)) return degrees
		return compute(checked, degrees, cumulative !== 0)
	})
}

/** An F function of (x or probability, numerator and denominator degrees of freedom, [cumulative]). */
function fisher(name: string, domain: 'x' | 'probability', compute: (first: number, df1: number, df2: number, cumulative: boolean) => number) {
	return numeric(name, (first, df1, df2, cumulative = 0) => {
		const checked = domain === 'x' ? nonNegative(name, 1, first) : probability(name, first)
		if (failed(checked)) return checked
		const numerator = degreesOfFreedom(name, 2, df1)
		if (failed(numerator)) return numerator
		const denominator = degreesOfFreedom(name, 3, df2)
		if (failed(denominator)) return denominator
		return compute(checked, numerator, denominator, cumulative !== 0)
	})
}

/*
	──────────────────────────────
	  Gamma, beta, exponential…
	──────────────────────────────
*/

/** GAMMA.DIST / GAMMADIST. A density at 0 needs alpha > 1 (it is infinite below). */
const gammaDist = (name: string) =>
	numeric(name, (x, alpha, beta, cumulative) => {
		if (x < 0) return outOfRange(name, 1, x, 'greater than or equal to 0')
		const shape = positive(name, 2, alpha)
		if (failed(shape)) return shape
		const scale = positive(name, 3, beta)
		if (failed(scale)) return scale
		if (!cumulative && x === 0 && shape <= 1) return outOfRange(name, 1, x, 'greater than 0 when alpha is 1 or less')
		if (cumulative) return lowerGamma(shape, x / scale)
		return x === 0 ? (shape === 1 ? 1 / scale : 0) : gammaPdf(x, shape, scale)
	})

/** GAMMA.INV / GAMMAINV. */
const gammaInv = (name: string) =>
	numeric(name, (p, alpha, beta) => {
		if (p < 0 || p > 1) return outOfRange(name, 1, p, 'between 0 and 1 inclusive')
		const shape = positive(name, 2, alpha)
		if (failed(shape)) return shape
		const scale = positive(name, 3, beta)
		if (failed(scale)) return scale
		if (p === 0) return 0
		return scale * solveMonotone((y) => lowerGamma(shape, y), p, true)
	})

/** BETA.DIST / BETADIST: the cumulative beta distribution over [lower_bound, upper_bound]. */
const betaDist = (name: string) =>
	numeric(name, (x, alpha, beta, lower = 0, upper = 1) => {
		const shape = positive(name, 2, alpha)
		if (failed(shape)) return shape
		const shape2 = positive(name, 3, beta)
		if (failed(shape2)) return shape2
		if (lower >= upper) return outOfRange(name, 4, lower, `less than the upper bound ${upper}`)
		if (x < lower || x > upper) return outOfRange(name, 1, x, `between ${lower} and ${upper}`)
		return incompleteBeta((x - lower) / (upper - lower), shape, shape2)
	})

/** BETA.INV / BETAINV. */
const betaInv = (name: string) =>
	numeric(name, (p, alpha, beta, lower = 0, upper = 1) => {
		if (p < 0 || p > 1) return outOfRange(name, 1, p, 'between 0 and 1 inclusive')
		const shape = positive(name, 2, alpha)
		if (failed(shape)) return shape
		const shape2 = positive(name, 3, beta)
		if (failed(shape2)) return shape2
		if (lower >= upper) return outOfRange(name, 4, lower, `less than the upper bound ${upper}`)
		if (p === 0) return lower
		if (p === 1) return upper
		return lower + (upper - lower) * inverseIncompleteBeta(p, shape, shape2)
	})

/** EXPON.DIST / EXPONDIST. */
const exponentialDist = (name: string) =>
	numeric(name, (x, lambda, cumulative) => {
		if (x < 0) return outOfRange(name, 1, x, 'greater than or equal to 0')
		const rate = positive(name, 2, lambda)
		if (failed(rate)) return rate
		return fromFormulajs(formulajs.EXPON.DIST(x, rate, cumulative !== 0), name)
	})

/** WEIBULL.DIST / WEIBULL. */
const weibullDist = (name: string) =>
	numeric(name, (x, shape, scale, cumulative) => {
		if (x < 0) return outOfRange(name, 1, x, 'greater than or equal to 0')
		const k = positive(name, 2, shape)
		if (failed(k)) return k
		const lambda = positive(name, 3, scale)
		if (failed(lambda)) return lambda
		return fromFormulajs(formulajs.WEIBULL.DIST(x, k, lambda, cumulative !== 0), name)
	})

/** STANDARDIZE: how many standard deviations a value lies from the mean. */
const standardize = numeric('STANDARDIZE', (x, mean, sd): Scalar => {
	const scale = positive('STANDARDIZE', 3, sd)
	return failed(scale) ? scale : (x - mean) / scale
})

/** UNIFORM.DIST: the continuous uniform distribution on [lower, upper]. */
const uniformDist = numeric('UNIFORM.DIST', (x, lower, upper, cumulative) => {
	if (lower >= upper) return outOfRange('UNIFORM.DIST', 2, lower, `less than the upper bound ${upper}`)
	if (!cumulative) return x < lower || x > upper ? 0 : 1 / (upper - lower)
	return x <= lower ? 0 : x >= upper ? 1 : (x - lower) / (upper - lower)
})

/** UNIFORM.INV: the value of the uniform distribution on [lower, upper] at a cumulative probability. */
const uniformInv = numeric('UNIFORM.INV', (p, lower, upper) => {
	if (p < 0 || p > 1) return outOfRange('UNIFORM.INV', 1, p, 'between 0 and 1 inclusive')
	if (lower >= upper) return outOfRange('UNIFORM.INV', 2, lower, `less than the upper bound ${upper}`)
	return lower + p * (upper - lower)
})

/*
	──────────────────────────────
	         Definitions
	──────────────────────────────
*/

/** The continuous distributions. */
export const distributionFunctions: FunctionDefinition[] = [
	define('Statistical', 'NORM.DIST(x, mean, standard_deviation, cumulative)', 'Returns the normal distribution (cumulative, or density when cumulative is FALSE) at x.', normalDist('NORM.DIST')),
	define('Statistical', 'NORMDIST(x, mean, standard_deviation, cumulative)', 'Returns the normal distribution (cumulative, or density when cumulative is FALSE) at x.', normalDist('NORMDIST')),
	define('Statistical', 'NORM.INV(x, mean, standard_deviation)', 'Returns the value at which the normal cumulative distribution reaches a probability.', normalInv('NORM.INV')),
	define('Statistical', 'NORMINV(x, mean, standard_deviation)', 'Returns the value at which the normal cumulative distribution reaches a probability.', normalInv('NORMINV')),
	define('Statistical', 'NORM.S.DIST(x, [cumulative])', 'Returns the standard normal cumulative distribution (or density when cumulative is FALSE) at x.', standardNormalDist('NORM.S.DIST')),
	define('Statistical', 'NORMSDIST(x, [cumulative])', 'Returns the standard normal cumulative distribution (or density when cumulative is FALSE) at x.', standardNormalDist('NORMSDIST')),
	define('Statistical', 'NORM.S.INV(x)', 'Returns the value at which the standard normal cumulative distribution reaches a probability.', standardNormalInv('NORM.S.INV')),
	define('Statistical', 'NORMSINV(x)', 'Returns the value at which the standard normal cumulative distribution reaches a probability.', standardNormalInv('NORMSINV')),
	define('Statistical', 'LOGNORM.DIST(x, mean, standard_deviation, [cumulative])', 'Returns the log-normal cumulative distribution (or density when cumulative is FALSE) at x.', logNormalDist('LOGNORM.DIST')),
	define('Statistical', 'LOGNORMDIST(x, mean, standard_deviation, [cumulative])', 'Returns the log-normal cumulative distribution (or density when cumulative is FALSE) at x.', logNormalDist('LOGNORMDIST')),
	define('Statistical', 'LOGNORM.INV(x, mean, standard_deviation)', 'Returns the value at which the log-normal cumulative distribution reaches a probability.', logNormalInv('LOGNORM.INV')),
	define('Statistical', 'LOGINV(x, mean, standard_deviation)', 'Returns the value at which the log-normal cumulative distribution reaches a probability.', logNormalInv('LOGINV')),
	define('Statistical', 'STANDARDIZE(value, mean, standard_deviation)', 'Returns how many standard deviations a value lies from the mean.', standardize),

	define('Statistical', 'T.DIST(x, degrees_freedom, cumulative)', "Returns Student's t distribution at x: left-tailed cumulative, or the density.", tDist),
	define('Statistical', 'T.DIST.RT(x, degrees_freedom)', "Returns the right-tailed Student's t distribution at x.", tDistRight),
	define('Statistical', 'T.DIST.2T(x, degrees_freedom)', "Returns the two-tailed Student's t distribution at x.", tDistTwoTailed),
	define('Statistical', 'TDIST(x, degrees_freedom, tails)', "Returns the one- or two-tailed Student's t distribution at x.", tDistLegacy),
	define('Statistical', 'T.INV(probability, degrees_freedom)', "Returns the t at which the left-tailed Student's t distribution reaches a probability.", tInv),
	define('Statistical', 'T.INV.2T(probability, degrees_freedom)', "Returns the t at which the two-tailed Student's t distribution reaches a probability.", tInvTwoTailed('T.INV.2T')),
	define('Statistical', 'TINV(probability, degrees_freedom)', "Returns the t at which the two-tailed Student's t distribution reaches a probability.", tInvTwoTailed('TINV')),

	define('Statistical', 'CHISQ.DIST(x, degrees_freedom, cumulative)', 'Returns the left-tailed chi-squared distribution (cumulative, or the density) at x.', chiSquared('CHISQ.DIST', 'x', (x, df, cumulative) => (cumulative ? chiSquaredCdf(x, df) : chiSquaredPdf(x, df)))),
	define('Statistical', 'CHISQ.DIST.RT(x, degrees_freedom)', 'Returns the right-tailed chi-squared distribution at x.', chiSquared('CHISQ.DIST.RT', 'x', chiSquaredRightTail)),
	define('Statistical', 'CHIDIST(x, degrees_freedom)', 'Returns the right-tailed chi-squared distribution at x.', chiSquared('CHIDIST', 'x', chiSquaredRightTail)),
	define('Statistical', 'CHISQ.INV(probability, degrees_freedom)', 'Returns the x at which the left-tailed chi-squared distribution reaches a probability.', chiSquared('CHISQ.INV', 'probability', (p, df) => solveMonotone((x) => chiSquaredCdf(x, df), p, true))),
	define('Statistical', 'CHISQ.INV.RT(probability, degrees_freedom)', 'Returns the x at which the right-tailed chi-squared distribution reaches a probability.', chiSquared('CHISQ.INV.RT', 'probability', (p, df) => solveMonotone((x) => chiSquaredRightTail(x, df), p, false))),
	define('Statistical', 'CHIINV(probability, degrees_freedom)', 'Returns the x at which the right-tailed chi-squared distribution reaches a probability.', chiSquared('CHIINV', 'probability', (p, df) => solveMonotone((x) => chiSquaredRightTail(x, df), p, false))),

	define('Statistical', 'F.DIST(x, degrees_freedom1, degrees_freedom2, [cumulative])', 'Returns the left-tailed F distribution at x: the density, or cumulative when cumulative is TRUE.', fisher('F.DIST', 'x', (x, df1, df2, cumulative) => (cumulative ? fCdf(x, df1, df2) : fPdf(x, df1, df2)))),
	define('Statistical', 'F.DIST.RT(x, degrees_freedom1, degrees_freedom2)', 'Returns the right-tailed F distribution at x.', fisher('F.DIST.RT', 'x', fRightTail)),
	define('Statistical', 'FDIST(x, degrees_freedom1, degrees_freedom2)', 'Returns the right-tailed F distribution at x.', fisher('FDIST', 'x', fRightTail)),
	define('Statistical', 'F.INV(probability, degrees_freedom1, degrees_freedom2)', 'Returns the x at which the left-tailed F distribution reaches a probability.', fisher('F.INV', 'probability', (p, df1, df2) => solveMonotone((x) => fCdf(x, df1, df2), p, true))),
	define('Statistical', 'F.INV.RT(probability, degrees_freedom1, degrees_freedom2)', 'Returns the x at which the right-tailed F distribution reaches a probability.', fisher('F.INV.RT', 'probability', (p, df1, df2) => solveMonotone((x) => fRightTail(x, df1, df2), p, false))),
	define('Statistical', 'FINV(probability, degrees_freedom1, degrees_freedom2)', 'Returns the x at which the right-tailed F distribution reaches a probability.', fisher('FINV', 'probability', (p, df1, df2) => solveMonotone((x) => fRightTail(x, df1, df2), p, false))),

	define('Statistical', 'GAMMA.DIST(x, alpha, beta, cumulative)', 'Returns the gamma distribution (cumulative, or the density) at x.', gammaDist('GAMMA.DIST')),
	define('Statistical', 'GAMMADIST(x, alpha, beta, cumulative)', 'Returns the gamma distribution (cumulative, or the density) at x.', gammaDist('GAMMADIST')),
	define('Statistical', 'GAMMA.INV(probability, alpha, beta)', 'Returns the x at which the gamma cumulative distribution reaches a probability.', gammaInv('GAMMA.INV')),
	define('Statistical', 'GAMMAINV(probability, alpha, beta)', 'Returns the x at which the gamma cumulative distribution reaches a probability.', gammaInv('GAMMAINV')),
	define('Statistical', 'BETA.DIST(value, alpha, beta, [lower_bound], [upper_bound])', 'Returns the cumulative beta distribution at a value, over 0 to 1 or the given bounds.', betaDist('BETA.DIST')),
	define('Statistical', 'BETADIST(value, alpha, beta, [lower_bound], [upper_bound])', 'Returns the cumulative beta distribution at a value, over 0 to 1 or the given bounds.', betaDist('BETADIST')),
	define('Statistical', 'BETA.INV(probability, alpha, beta, [lower_bound], [upper_bound])', 'Returns the value at which the cumulative beta distribution reaches a probability.', betaInv('BETA.INV')),
	define('Statistical', 'BETAINV(probability, alpha, beta, [lower_bound], [upper_bound])', 'Returns the value at which the cumulative beta distribution reaches a probability.', betaInv('BETAINV')),
	define('Statistical', 'EXPON.DIST(x, lambda, cumulative)', 'Returns the exponential distribution (cumulative, or the density) at x.', exponentialDist('EXPON.DIST')),
	define('Statistical', 'EXPONDIST(x, lambda, cumulative)', 'Returns the exponential distribution (cumulative, or the density) at x.', exponentialDist('EXPONDIST')),
	define('Statistical', 'WEIBULL.DIST(x, shape, scale, cumulative)', 'Returns the Weibull distribution (cumulative, or the density) at x.', weibullDist('WEIBULL.DIST')),
	define('Statistical', 'WEIBULL(x, shape, scale, cumulative)', 'Returns the Weibull distribution (cumulative, or the density) at x.', weibullDist('WEIBULL')),
	define('Statistical', 'UNIFORM.DIST(x, lower_bound, upper_bound, cumulative)', 'Returns the continuous uniform distribution at x (an Oxidian function; Sheets has none).', uniformDist),
	define('Statistical', 'UNIFORM.INV(probability, lower_bound, upper_bound)', 'Returns the value at which the uniform cumulative distribution reaches a probability (an Oxidian function).', uniformInv)
]
