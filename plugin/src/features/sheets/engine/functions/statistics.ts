/*
	──────────────────────────────
	    Statistical functions
	──────────────────────────────
	Averages, counts, extremes and spread over ranges. Inside ranges only numbers count (text,
	TRUE and blanks are skipped); see `collectNumbers` for direct arguments.
*/

import { identityOf } from '../../../math/compare'
import { valueKey } from '../../../math/value-key'
import { isCellError, type CellError } from '../../model'
import { complexSolutions, err, isMatrix, isRange, rangeNumber, toNumber, unitConflict, type Scalar, type Value } from '../values'
import { aggregateArgument, collectNumbers, collectValues, failed, noteUnit } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** Adds numbers. */
const sum = (numbers: number[]) => numbers.reduce((total, n) => total + n, 0)

/** The mean of numbers (callers check there is at least one). */
const mean = (numbers: number[]) => sum(numbers) / numbers.length

/** The sum of squared distances from the mean, computed in two passes for precision. */
function squaredDeviations(numbers: number[]): number {
	const average = mean(numbers)
	return numbers.reduce((total, n) => total + (n - average) ** 2, 0)
}

/**
 * Variance or standard deviation of aggregate arguments.
 * @param sample - divide by n − 1 (STDEV, VAR) instead of n (STDEVP, VARP)
 * @param root - take the square root (standard deviation)
 */
function spread(name: string, sample: boolean, root: boolean) {
	return (args: Value[]): Value => {
		const numbers = collectNumbers(args, name)
		if (failed(numbers)) return numbers
		const divisor = sample ? numbers.length - 1 : numbers.length
		if (divisor <= 0) return err('#DIV/0!', `Evaluation of function ${name} caused a divide by zero error.`)
		const variance = squaredDeviations(numbers) / divisor
		return root ? Math.sqrt(variance) : variance
	}
}

/** COUNT: numbers in ranges; direct arguments count when they are numbers, TRUE/FALSE or numeric text. Errors are skipped. */
function count(args: Value[]): Value {
	let total = 0
	for (const arg of args) {
		if (isRange(arg) || isMatrix(arg)) {
			for (const value of collectValues([arg])) if (rangeNumber(value) !== null) total++
		} else if (arg !== null && !isCellError(arg) && typeof aggregateArgument(arg, 'COUNT', 1) === 'number') total++
	}
	return total
}

/**
 * The numbers of AVERAGEA/MAXA/MINA arguments: inside references and arrays text counts as 0 and
 * TRUE/FALSE as 1/0 (blanks are skipped); direct arguments are coerced as for SUM.
 */
function collectNumbersA(args: readonly Value[], name: string): number[] | CellError {
	const numbers: number[] = []
	const units = new Set<string>()
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		// A list of solutions with a complex one is refused, as by `collectNumbers`, not read with it as 0.
		const refused = complexSolutions(arg, name, i + 1)
		if (refused) return refused
		if (isRange(arg) || isMatrix(arg)) {
			for (const value of collectValues([arg])) {
				if (isCellError(value)) return value
				const number = rangeNumber(value)
				if (number !== null) numbers.push(number)
				else if (typeof value === 'boolean') numbers.push(value ? 1 : 0)
				// (A rich value with no number, such as a complex number, would be text in Sheets.)
				else if (value !== null) numbers.push(0)
				noteUnit(units, value)
			}
			continue
		}
		if (arg === null) continue
		const number = aggregateArgument(arg, name, i + 1)
		if (isCellError(number)) return number
		numbers.push(number)
		noteUnit(units, arg)
	}
	return unitConflict(units) ?? numbers
}

/**
 * GEOMEAN / HARMEAN: a mean of positive numbers only (`#NUM!` for zero or less, or no numbers).
 * @param combine - the mean of the (all positive) numbers
 */
function positiveMean(name: string, combine: (numbers: number[]) => number) {
	return (args: Value[]): Value => {
		const numbers = collectNumbers(args, name)
		if (failed(numbers)) return numbers
		if (numbers.length === 0) return err('#NUM!', `${name} has no valid input data.`)
		if (numbers.some((n) => n <= 0)) return err('#NUM!', `Function ${name} parameter values should be positive.`)
		return Number(combine(numbers).toPrecision(15))
	}
}

/** A key that tells values apart for COUNTUNIQUE: the value with its type, text keeping its case (as UNIQUE). */
const distinctKey = (value: Scalar) => valueKey(identityOf(value))

/** The statistical functions (the conditional ones live in `conditional.ts`). */
export const statisticsFunctions: FunctionDefinition[] = [
	define('Statistical', 'AVERAGE(value1, [value2, …])', 'Returns the numerical average of a series of numbers, ignoring text.', (args) => {
		const numbers = collectNumbers(args, 'AVERAGE')
		if (failed(numbers)) return numbers
		if (numbers.length === 0) return err('#DIV/0!', 'Evaluation of function AVERAGE caused a divide by zero error.')
		return mean(numbers)
	}),
	define('Statistical', 'COUNT(value1, [value2, …])', 'Counts the numbers in a series of values and ranges.', count),
	define('Statistical', 'COUNTA(value1, [value2, …])', 'Counts the values that are not blank, including text, errors and empty text.', (args) => {
		let total = 0
		for (const arg of args) {
			if (isRange(arg) || isMatrix(arg)) {
				for (const value of collectValues([arg])) if (value !== null) total++
			} else if (arg !== null) total++
		}
		return total
	}),
	define('Statistical', 'COUNTBLANK(range)', 'Counts the blank cells (and empty text) in a range.', (args) => {
		let total = 0
		for (const value of collectValues(args)) if (value === null || value === '') total++
		return total
	}),
	define('Statistical', 'MIN(value1, [value2, …])', 'Returns the smallest number in a series (0 when there are none).', (args) => {
		const numbers = collectNumbers(args, 'MIN')
		if (failed(numbers)) return numbers
		return numbers.length === 0 ? 0 : numbers.reduce((a, b) => (b < a ? b : a))
	}),
	define('Statistical', 'MAX(value1, [value2, …])', 'Returns the largest number in a series (0 when there are none).', (args) => {
		const numbers = collectNumbers(args, 'MAX')
		if (failed(numbers)) return numbers
		return numbers.length === 0 ? 0 : numbers.reduce((a, b) => (b > a ? b : a))
	}),
	define('Statistical', 'MEDIAN(value1, [value2, …])', 'Returns the middle number of a series (the mean of the two middle ones for an even count).', (args) => {
		const numbers = collectNumbers(args, 'MEDIAN')
		if (failed(numbers)) return numbers
		if (numbers.length === 0) return err('#NUM!', 'MEDIAN has no valid input data.')
		const sorted = [...numbers].sort((a, b) => a - b)
		const middle = Math.floor(sorted.length / 2)
		return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
	}),
	define('Statistical', 'MODE(value1, [value2, …])', 'Returns the most common number in a series (the first one found on a tie).', (args) => {
		const numbers = collectNumbers(args, 'MODE')
		if (failed(numbers)) return numbers
		const counts = new Map<number, number>()
		for (const n of numbers) counts.set(n, (counts.get(n) ?? 0) + 1)
		let most = 0
		for (const seen of counts.values()) if (seen > most) most = seen
		if (most < 2) return err('#N/A', 'No mode found: no value appears more than once.')
		return numbers.find((n) => counts.get(n) === most) as number
	}),
	define('Statistical', 'STDEV(value1, [value2, …])', 'Returns the standard deviation of a sample.', spread('STDEV', true, true)),
	define('Statistical', 'STDEVP(value1, [value2, …])', 'Returns the standard deviation of a whole population.', spread('STDEVP', false, true)),
	define('Statistical', 'VAR(value1, [value2, …])', 'Returns the variance of a sample.', spread('VAR', true, false)),
	define('Statistical', 'VARP(value1, [value2, …])', 'Returns the variance of a whole population.', spread('VARP', false, false)),
	define('Statistical', 'AVERAGEA(value1, [value2, …])', 'Returns the average of a series, counting text as 0 and TRUE as 1.', (args) => {
		const numbers = collectNumbersA(args, 'AVERAGEA')
		if (failed(numbers)) return numbers
		if (numbers.length === 0) return err('#DIV/0!', 'Evaluation of function AVERAGEA caused a divide by zero error.')
		return mean(numbers)
	}),
	define('Statistical', 'MAXA(value1, [value2, …])', 'Returns the largest value of a series, counting text as 0 and TRUE as 1 (0 when there are none).', (args) => {
		const numbers = collectNumbersA(args, 'MAXA')
		if (failed(numbers)) return numbers
		return numbers.length === 0 ? 0 : numbers.reduce((a, b) => (b > a ? b : a))
	}),
	define('Statistical', 'MINA(value1, [value2, …])', 'Returns the smallest value of a series, counting text as 0 and TRUE as 1 (0 when there are none).', (args) => {
		const numbers = collectNumbersA(args, 'MINA')
		if (failed(numbers)) return numbers
		return numbers.length === 0 ? 0 : numbers.reduce((a, b) => (b < a ? b : a))
	}),
	define('Statistical', 'SUMSQ(value1, [value2, …])', 'Returns the sum of the squares of a series of numbers.', (args) => {
		const numbers = collectNumbers(args, 'SUMSQ')
		if (failed(numbers)) return numbers
		return numbers.reduce((total, n) => total + n * n, 0)
	}),
	define('Statistical', 'COUNTUNIQUE(value1, [value2, …])', 'Counts the distinct values (numbers, text, booleans) in a series, ignoring blanks; text keeps its case.', (args) => {
		const seen = new Set<string>()
		for (const value of collectValues(args)) if (value !== null) seen.add(distinctKey(value))
		return seen.size
	}),
	define('Statistical', 'GEOMEAN(value1, [value2, …])', 'Returns the geometric mean of a series of positive numbers.', positiveMean('GEOMEAN', (numbers) => Math.exp(mean(numbers.map(Math.log))))),
	define('Statistical', 'HARMEAN(value1, [value2, …])', 'Returns the harmonic mean of a series of positive numbers.', positiveMean('HARMEAN', (numbers) => numbers.length / sum(numbers.map((n) => 1 / n))))
]
