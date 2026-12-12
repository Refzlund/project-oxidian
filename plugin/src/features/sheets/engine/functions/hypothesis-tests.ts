/*
	──────────────────────────────
	  Hypothesis tests, intervals
	──────────────────────────────
	Google Sheets' t, χ², F and z tests (each returns a p-value) and confidence-interval widths,
	with their older names. Inside ranges only numbers count, as in Sheets; a paired t-test pairs
	cells by position and skips a pair unless both are numbers.

	→ NOTE: not formula.js's T.TEST, which ignores `tails` and `type` (it always runs a
	  two-tailed test with unequal-variance standard errors and n1 + n2 − 2 degrees of freedom).
*/

import { isCellError, type CellError } from '../../model'
import { dimensions, err, flatten, rangeNumber, type Value } from '../values'
import { collectNumbers, failed, numberArg, numeric, outOfRange } from './arguments'
import { define, type FunctionDefinition } from './definition'
import { normalInverse } from './distributions'
import { chiSquaredRightTail, fCdf, fRightTail, normalCdf, tInverseRightTail, tRightTail } from './special-math'

/** `#DIV/0!` naming the function. */
const divideByZero = (name: string) => err('#DIV/0!', `Evaluation of function ${name} caused a divide by zero error.`)

/** The mean and sample variance of some numbers (callers ensure at least two). */
function sampleStats(numbers: number[]): { mean: number; variance: number } {
	const mean = numbers.reduce((total, n) => total + n, 0) / numbers.length
	const variance = numbers.reduce((total, n) => total + (n - mean) ** 2, 0) / (numbers.length - 1)
	return { mean, variance }
}

/** A t statistic and its degrees of freedom, or the error that stops the test. */
type TStatistic = { t: number; degrees: number } | CellError

/** The paired t statistic of two ranges read cell by cell. Different sizes are `#N/A`. */
function pairedT(first: Value, second: Value, name: string): TStatistic {
	const xs = flatten(first)
	const ys = flatten(second)
	if (xs.length !== ys.length) return err('#N/A', `${name} paired test needs two ranges with the same number of cells.`)
	const differences: number[] = []
	for (let i = 0; i < xs.length; i++) {
		const x = xs[i]
		const y = ys[i]
		if (isCellError(x)) return x
		if (isCellError(y)) return y
		// A rich value counts by the number it stands for (an exact fraction's float); text and blanks are skipped.
		const [a, b] = [rangeNumber(x), rangeNumber(y)]
		if (a !== null && b !== null) differences.push(a - b)
	}
	if (differences.length < 2) return divideByZero(name)
	const { mean, variance } = sampleStats(differences)
	if (variance === 0) return divideByZero(name)
	return { t: mean / Math.sqrt(variance / differences.length), degrees: differences.length - 1 }
}

/**
 * The two-sample t statistic.
 * @param equalVariance - pool the variances (type 2) or use Welch's degrees of freedom (type 3)
 */
function twoSampleT(xs: number[], ys: number[], equalVariance: boolean, name: string): TStatistic {
	if (xs.length < 2 || ys.length < 2) return divideByZero(name)
	const a = sampleStats(xs)
	const b = sampleStats(ys)
	if (equalVariance) {
		const degrees = xs.length + ys.length - 2
		const pooled = ((xs.length - 1) * a.variance + (ys.length - 1) * b.variance) / degrees
		if (pooled === 0) return divideByZero(name)
		return { t: (a.mean - b.mean) / Math.sqrt(pooled * (1 / xs.length + 1 / ys.length)), degrees }
	}
	const errorA = a.variance / xs.length
	const errorB = b.variance / ys.length
	if (errorA + errorB === 0) return divideByZero(name)
	const degrees = (errorA + errorB) ** 2 / (errorA ** 2 / (xs.length - 1) + errorB ** 2 / (ys.length - 1))
	return { t: (a.mean - b.mean) / Math.sqrt(errorA + errorB), degrees }
}

/** T.TEST / TTEST: the p-value of a paired, equal-variance or unequal-variance t-test. */
const tTest = (name: string) => (args: Value[]): Value => {
	const tailsArg = numberArg(args, 2, 0, name)
	if (failed(tailsArg)) return tailsArg
	const typeArg = numberArg(args, 3, 0, name)
	if (failed(typeArg)) return typeArg
	const tails = Math.trunc(tailsArg)
	const type = Math.trunc(typeArg)
	if (tails !== 1 && tails !== 2) return outOfRange(name, 3, tailsArg, '1 or 2')
	if (type < 1 || type > 3) return outOfRange(name, 4, typeArg, '1, 2 or 3')

	let statistic: TStatistic
	if (type === 1) statistic = pairedT(args[0], args[1], name)
	else {
		const xs = collectNumbers([args[0]], name)
		if (failed(xs)) return xs
		const ys = collectNumbers([args[1]], name)
		if (failed(ys)) return ys
		statistic = twoSampleT(xs, ys, type === 2, name)
	}
	if (isCellError(statistic)) return statistic
	return tails * tRightTail(Math.abs(statistic.t), statistic.degrees)
}

/** CHISQ.TEST / CHITEST: Pearson's χ² test of observed against expected counts. */
const chiSquaredTest = (name: string) => (args: Value[]): Value => {
	const size = dimensions(args[0])
	const expectedSize = dimensions(args[1])
	if (size.rows !== expectedSize.rows || size.cols !== expectedSize.cols) {
		return err('#N/A', `${name} needs observed and expected ranges of the same size.`)
	}
	if (size.rows === 1 && size.cols === 1) return err('#N/A', `${name} needs more than one category.`)
	const observed = flatten(args[0])
	const expected = flatten(args[1])
	let statistic = 0
	for (let i = 0; i < observed.length; i++) {
		if (isCellError(observed[i])) return observed[i]
		if (isCellError(expected[i])) return expected[i]
		// A rich value counts by the number it stands for (an exact fraction's float); text and blanks are skipped.
		const o = rangeNumber(observed[i])
		const e = rangeNumber(expected[i])
		if (o === null || e === null) continue
		if (e === 0) return divideByZero(name)
		statistic += (o - e) ** 2 / e
	}
	const degrees = size.rows > 1 && size.cols > 1 ? (size.rows - 1) * (size.cols - 1) : size.rows * size.cols - 1
	return chiSquaredRightTail(statistic, degrees)
}

/** F.TEST / FTEST: the two-tailed p-value that two samples have the same variance. */
const fTest = (name: string) => (args: Value[]): Value => {
	const xs = collectNumbers([args[0]], name)
	if (failed(xs)) return xs
	const ys = collectNumbers([args[1]], name)
	if (failed(ys)) return ys
	if (xs.length < 2 || ys.length < 2) return divideByZero(name)
	const a = sampleStats(xs).variance
	const b = sampleStats(ys).variance
	if (a === 0 || b === 0) return divideByZero(name)
	// Each tail computed directly: 1 − a tiny left tail would round to 1 and lose the answer.
	const left = fCdf(a / b, xs.length - 1, ys.length - 1)
	const right = fRightTail(a / b, xs.length - 1, ys.length - 1)
	return 2 * Math.min(left, right)
}

/** Z.TEST / ZTEST: the one-tailed p-value of a z-test of a sample mean against a value. */
const zTest = (name: string) => (args: Value[]): Value => {
	const numbers = collectNumbers([args[0]], name)
	if (failed(numbers)) return numbers
	const value = numberArg(args, 1, 0, name)
	if (failed(value)) return value
	if (numbers.length === 0) return err('#N/A', `${name} has no numbers in its data.`)
	let sigma: number | CellError
	if (args.length > 2 && args[2] !== null) sigma = numberArg(args, 2, 0, name)
	else if (numbers.length < 2) return divideByZero(name)
	else sigma = Math.sqrt(sampleStats(numbers).variance)
	if (failed(sigma)) return sigma
	if (sigma === 0) return divideByZero(name)
	if (sigma < 0) return outOfRange(name, 3, sigma, 'greater than 0')
	const mean = numbers.reduce((total, n) => total + n, 0) / numbers.length
	return normalCdf(-(mean - value) / (sigma / Math.sqrt(numbers.length)))
}

/** CONFIDENCE.NORM / CONFIDENCE: half the width of a normal confidence interval for the mean. */
const confidenceNormal = (name: string) =>
	numeric(name, (alpha, sd, size) => {
		if (alpha <= 0 || alpha >= 1) return outOfRange(name, 1, alpha, 'between 0 and 1 exclusive')
		if (sd <= 0) return outOfRange(name, 2, sd, 'greater than 0')
		const n = Math.trunc(size)
		if (n < 1) return outOfRange(name, 3, size, 'greater than or equal to 1')
		return (-normalInverse(alpha / 2) * sd) / Math.sqrt(n)
	})

/** CONFIDENCE.T: half the width of a Student's t confidence interval for the mean. */
const confidenceT = numeric('CONFIDENCE.T', (alpha, sd, size) => {
	if (alpha <= 0 || alpha >= 1) return outOfRange('CONFIDENCE.T', 1, alpha, 'between 0 and 1 exclusive')
	if (sd <= 0) return outOfRange('CONFIDENCE.T', 2, sd, 'greater than 0')
	const n = Math.trunc(size)
	if (n < 1) return outOfRange('CONFIDENCE.T', 3, size, 'greater than or equal to 1')
	if (n === 1) return divideByZero('CONFIDENCE.T')
	return (tInverseRightTail(alpha / 2, n - 1) * sd) / Math.sqrt(n)
})

/** The hypothesis tests and confidence intervals. */
export const hypothesisTestFunctions: FunctionDefinition[] = [
	define('Statistical', 'T.TEST(range1, range2, tails, type)', 'Returns the p-value of a t-test: type 1 paired, 2 equal variance, 3 unequal variance.', tTest('T.TEST')),
	define('Statistical', 'TTEST(range1, range2, tails, type)', 'Returns the p-value of a t-test: type 1 paired, 2 equal variance, 3 unequal variance.', tTest('TTEST')),
	define('Statistical', 'CHISQ.TEST(observed_range, expected_range)', "Returns the p-value of Pearson's chi-squared test of observed against expected counts.", chiSquaredTest('CHISQ.TEST')),
	define('Statistical', 'CHITEST(observed_range, expected_range)', "Returns the p-value of Pearson's chi-squared test of observed against expected counts.", chiSquaredTest('CHITEST')),
	define('Statistical', 'F.TEST(range1, range2)', 'Returns the two-tailed p-value of an F-test that two samples have the same variance.', fTest('F.TEST')),
	define('Statistical', 'FTEST(range1, range2)', 'Returns the two-tailed p-value of an F-test that two samples have the same variance.', fTest('FTEST')),
	define('Statistical', 'Z.TEST(data, value, [standard_deviation])', 'Returns the one-tailed p-value of a z-test of the data mean against a value.', zTest('Z.TEST')),
	define('Statistical', 'ZTEST(data, value, [standard_deviation])', 'Returns the one-tailed p-value of a z-test of the data mean against a value.', zTest('ZTEST')),
	define('Statistical', 'CONFIDENCE.NORM(alpha, standard_deviation, pop_size)', 'Returns half the width of a normal confidence interval for a mean.', confidenceNormal('CONFIDENCE.NORM')),
	define('Statistical', 'CONFIDENCE(alpha, standard_deviation, pop_size)', 'Returns half the width of a normal confidence interval for a mean.', confidenceNormal('CONFIDENCE')),
	define('Statistical', 'CONFIDENCE.T(alpha, standard_deviation, size)', "Returns half the width of a Student's t confidence interval for a mean.", confidenceT)
]
