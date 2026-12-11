/*
	──────────────────────────────
	   Discrete distributions
	──────────────────────────────
	Google Sheets' binomial, Poisson, hypergeometric and negative binomial distributions, with
	their older names. Counts are truncated to whole numbers, as in Sheets.

	→ NOTE: none of these use formula.js, which measured wrong for every one: it rounds the
	  cumulative binomial to 10 decimals (BINOM.DIST(3, 100, 0.3, TRUE) gave 0 against
	  4.425e-12); its hypergeometric returns nothing once the population is large
	  (HYPGEOM.DIST(40, 500, 100, 1000, FALSE) gave undefined against 0.009154617493); its
	  Poisson and negative binomial overflow λᵏ/k! (POISSON.DIST(150, 150, FALSE) was #NUM!
	  against 0.0325554) and sum one term per count for the cumulative (POISSON.DIST(1E9, 1E9,
	  TRUE) ran for over 20 seconds). Here every probability is a saddle-point term or an
	  incomplete beta or gamma function from `special-math.ts`.
	→ GOTCHA: Sheets documents a default of FALSE (the probability of exactly that count) for an
	  omitted `cumulative` (BINOMDIST, F.DIST); the same default is used for every function here
	  whose `cumulative` Sheets lets you omit.
*/

import { failed, numeric, outOfRange } from './arguments'
import { define, type FunctionDefinition } from './definition'
import { binomialCdf, binomialPmf, negativeBinomialCdf, negativeBinomialPmf, poissonCdf, poissonPmf } from './special-math'

/** Counts above this can't be told apart as whole numbers in a double. */
const largestCount = Number.MAX_SAFE_INTEGER

/**
 * The hypergeometric probability of exactly k successes in n draws from a population of
 * `total` with `good` successes, as R's dhyper: three binomial probabilities at chance n/total,
 * which stay accurate where log-factorials would cancel.
 */
function hypergeometricPmf(k: number, n: number, good: number, total: number): number {
	const p = n / total
	return (binomialPmf(k, good, p) * binomialPmf(n - k, total - good, p)) / binomialPmf(n, total, p)
}

/**
 * P(at most k successes), summing outward from k through the tail away from the mean, where the
 * terms shrink fast, rather than through every count from the smallest (which took seconds at
 * k = 5e6).
 */
function hypergeometricCdf(k: number, n: number, good: number, total: number, fewest: number, most: number): number {
	const start = hypergeometricPmf(k, n, good, total)
	if (k < (n * good) / total) {
		let term = start
		let sum = term
		for (let i = k; i > fewest; i--) {
			term *= (i * (total - good - n + i)) / ((good - i + 1) * (n - i + 1))
			sum += term
			if (term < sum * 1e-17) break
		}
		return Math.min(sum, 1)
	}
	let term = start
	let upper = 0
	for (let i = k; i < most; i++) {
		term *= ((good - i) * (n - i)) / ((i + 1) * (total - good - n + i + 1))
		upper += term
		if (term < upper * 1e-17) break
	}
	return Math.max(0, 1 - upper)
}

/** A probability argument: from 0 to 1 inclusive. */
function chance(name: string, position: number, value: number) {
	return value >= 0 && value <= 1 ? value : outOfRange(name, position, value, 'between 0 and 1 inclusive')
}

/** BINOM.DIST / BINOMDIST. */
const binomialDist = (name: string) =>
	numeric(name, (successes, trials, p, cumulative = 0) => {
		const k = Math.trunc(successes)
		const n = Math.trunc(trials)
		if (n < 0 || n > largestCount) return outOfRange(name, 2, trials, 'from 0 to 2^53')
		if (k < 0 || k > n) return outOfRange(name, 1, successes, `between 0 and the number of trials, ${n}`)
		const checked = chance(name, 3, p)
		if (failed(checked)) return checked
		return cumulative ? binomialCdf(k, n, checked) : binomialPmf(k, n, checked)
	})

/** BINOM.INV / CRITBINOM: the fewest successes whose cumulative probability reaches a target. */
const binomialInv = (name: string) =>
	numeric(name, (trials, p, target) => {
		const n = Math.trunc(trials)
		if (n < 0 || n > largestCount) return outOfRange(name, 1, trials, 'from 0 to 2^53')
		const checked = chance(name, 2, p)
		if (failed(checked)) return checked
		const goal = chance(name, 3, target)
		if (failed(goal)) return goal
		// The cumulative probability rises with the count, so bisect for the first count reaching the goal.
		let low = 0
		let high = n
		while (low < high) {
			const middle = Math.floor((low + high) / 2)
			if (binomialCdf(middle, n, checked) < goal) low = middle + 1
			else high = middle
		}
		return low
	})

/** POISSON.DIST / POISSON. */
const poissonDist = (name: string) =>
	numeric(name, (x, mean, cumulative = 0) => {
		const events = Math.trunc(x)
		if (events < 0) return outOfRange(name, 1, x, 'greater than or equal to 0')
		if (mean < 0) return outOfRange(name, 2, mean, 'greater than or equal to 0')
		return cumulative ? poissonCdf(events, mean) : poissonPmf(events, mean)
	})

/** HYPGEOM.DIST / HYPGEOMDIST: successes in draws without replacement. */
const hypergeometricDist = (name: string) =>
	numeric(name, (successes, draws, successesInPopulation, population, cumulative = 0) => {
		const k = Math.trunc(successes)
		const n = Math.trunc(draws)
		const good = Math.trunc(successesInPopulation)
		const total = Math.trunc(population)
		if (total <= 0 || total > largestCount) return outOfRange(name, 4, population, 'from 1 to 2^53')
		if (n <= 0 || n > total) return outOfRange(name, 2, draws, `between 1 and the population size, ${total}`)
		if (good <= 0 || good > total) return outOfRange(name, 3, successesInPopulation, `between 1 and the population size, ${total}`)
		const fewest = Math.max(0, n - (total - good))
		const most = Math.min(n, good)
		if (k < fewest || k > most) return outOfRange(name, 1, successes, `between ${fewest} and ${most}`)

		return cumulative ? hypergeometricCdf(k, n, good, total, fewest, most) : hypergeometricPmf(k, n, good, total)
	})

/** NEGBINOM.DIST / NEGBINOMDIST: failures before a number of successes. */
const negativeBinomialDist = (name: string) =>
	numeric(name, (failures, successes, p, cumulative = 0) => {
		const f = Math.trunc(failures)
		const s = Math.trunc(successes)
		if (f < 0) return outOfRange(name, 1, failures, 'greater than or equal to 0')
		if (s < 1) return outOfRange(name, 2, successes, 'greater than or equal to 1')
		const checked = chance(name, 3, p)
		if (failed(checked)) return checked
		return cumulative ? negativeBinomialCdf(f, s, checked) : negativeBinomialPmf(f, s, checked)
	})

/** The discrete distributions. */
export const discreteDistributionFunctions: FunctionDefinition[] = [
	define('Statistical', 'BINOM.DIST(num_successes, num_trials, prob_success, [cumulative])', 'Returns the binomial probability of exactly (or, cumulative, at most) a number of successes.', binomialDist('BINOM.DIST')),
	define('Statistical', 'BINOMDIST(num_successes, num_trials, prob_success, [cumulative])', 'Returns the binomial probability of exactly (or, cumulative, at most) a number of successes.', binomialDist('BINOMDIST')),
	define('Statistical', 'BINOM.INV(num_trials, prob_success, target_prob)', 'Returns the fewest successes whose cumulative binomial probability reaches a target.', binomialInv('BINOM.INV')),
	define('Statistical', 'CRITBINOM(num_trials, prob_success, target_prob)', 'Returns the fewest successes whose cumulative binomial probability reaches a target.', binomialInv('CRITBINOM')),
	define('Statistical', 'POISSON.DIST(x, mean, [cumulative])', 'Returns the Poisson probability of exactly (or, cumulative, at most) x events.', poissonDist('POISSON.DIST')),
	define('Statistical', 'POISSON(x, mean, [cumulative])', 'Returns the Poisson probability of exactly (or, cumulative, at most) x events.', poissonDist('POISSON')),
	define('Statistical', 'HYPGEOM.DIST(num_successes, num_draws, successes_in_pop, pop_size, [cumulative])', 'Returns the probability of a number of successes in draws without replacement.', hypergeometricDist('HYPGEOM.DIST')),
	define('Statistical', 'HYPGEOMDIST(num_successes, num_draws, successes_in_pop, pop_size, [cumulative])', 'Returns the probability of a number of successes in draws without replacement.', hypergeometricDist('HYPGEOMDIST')),
	define('Statistical', 'NEGBINOM.DIST(num_failures, num_successes, prob_success, [cumulative])', 'Returns the probability of a number of failures before a number of successes.', negativeBinomialDist('NEGBINOM.DIST')),
	define('Statistical', 'NEGBINOMDIST(num_failures, num_successes, prob_success, [cumulative])', 'Returns the probability of a number of failures before a number of successes.', negativeBinomialDist('NEGBINOMDIST'))
]
