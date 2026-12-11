/*
	──────────────────────────────
	   Ranks, percentiles and k-th
	──────────────────────────────
	Where a number sits in a data set: LARGE/SMALL (the k-th value), RANK, PERCENTILE, QUARTILE and
	PERCENTRANK. The data argument is read like an aggregate's (inside ranges only numbers count).

	→ NOTE: the per-value argument (LARGE's n, RANK's value, PERCENTILE's percentile) may be an
	  array; the function then runs once per value and spills, as Sheets does inside ARRAYFORMULA.
*/

import { isCellError, type CellError } from '../../model'
import { err, mapScalars, toNumber, type Scalar, type Value } from '../values'
import { collectNumbers, failed, numberArg } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** The numbers of a data argument, ascending. */
function sortedData(data: Value, name: string): number[] | CellError {
	const numbers = collectNumbers([data], name)
	if (failed(numbers)) return numbers
	return numbers.sort((a, b) => a - b)
}

/**
 * Runs `fn` for every value of a per-value argument (spilling for arrays), after reading the data.
 * @param position - the per-value argument's 1-based position, for coercion messages
 */
function perValue(name: string, args: Value[], dataIndex: number, position: number, fn: (sorted: number[], value: number) => Scalar): Value {
	const sorted = sortedData(args[dataIndex], name)
	if (failed(sorted)) return sorted
	return mapScalars([args[position - 1]], ([scalar]) => {
		const value = toNumber(scalar, name, position)
		return isCellError(value) ? value : fn(sorted, value)
	})
}

/** LARGE / SMALL: the k-th largest or smallest number. A fractional k rounds up, as in Sheets. */
function kth(name: 'LARGE' | 'SMALL') {
	return (args: Value[]): Value =>
		perValue(name, args, 0, 2, (sorted, n) => {
			const k = Math.ceil(n)
			if (k < 1 || k > sorted.length) return err('#NUM!', `Function ${name} parameter 2 value ${n} is out of range.`)
			return name === 'SMALL' ? sorted[k - 1] : sorted[sorted.length - k]
		})
}

/** RANK / RANK.AVG: a value's 1-based position in the data, largest first unless ascending; ties share the best rank or their average. */
function rank(name: string, average: boolean) {
	return (args: Value[]): Value => {
		const ascending = numberArg(args, 2, 0, name)
		if (failed(ascending)) return ascending
		return perValue(name, args, 1, 1, (sorted, value) => {
			const below = sorted.filter((n) => n < value).length
			const equal = sorted.filter((n) => n === value).length
			if (equal === 0) return err('#N/A', `${name}'s value ${value} is not in the data.`)
			const before = ascending !== 0 ? below : sorted.length - below - equal
			return average ? before + (equal + 1) / 2 : before + 1
		})
	}
}

/** The inclusive percentile of sorted data: linear between the two nearest ranks (Sheets' PERCENTILE). */
function percentileInclusive(sorted: number[], p: number): number {
	const rankAt = p * (sorted.length - 1)
	const low = Math.floor(rankAt)
	const fraction = rankAt - low
	return low + 1 < sorted.length ? sorted[low] + fraction * (sorted[low + 1] - sorted[low]) : sorted[low]
}

/** PERCENTILE / PERCENTILE.INC: the value at a percentile from 0 to 1, inclusive. */
function percentile(name: string) {
	return (args: Value[]): Value =>
		perValue(name, args, 0, 2, (sorted, p) => {
			if (sorted.length === 0) return err('#NUM!', `${name} has no valid input data.`)
			if (p < 0 || p > 1) return err('#NUM!', `Function ${name} parameter 2 value ${p} is out of range.`)
			return percentileInclusive(sorted, p)
		})
}

/** PERCENTILE.EXC: the value at a percentile strictly between the first and last rank (rank p × (n + 1)). */
function percentileExclusive(args: Value[]): Value {
	return perValue('PERCENTILE.EXC', args, 0, 2, (sorted, p) => {
		const rankAt = p * (sorted.length + 1)
		if (sorted.length === 0 || rankAt < 1 || rankAt > sorted.length) return err('#NUM!', `Function PERCENTILE.EXC parameter 2 value ${p} is out of range.`)
		const low = Math.floor(rankAt)
		const fraction = rankAt - low
		return low < sorted.length ? sorted[low - 1] + fraction * (sorted[low] - sorted[low - 1]) : sorted[low - 1]
	})
}

/** QUARTILE: the minimum (0), first quartile (1), median (2), third quartile (3) or maximum (4). */
function quartile(args: Value[]): Value {
	return perValue('QUARTILE', args, 0, 2, (sorted, q) => {
		const which = Math.trunc(q)
		if (sorted.length === 0) return err('#NUM!', 'QUARTILE has no valid input data.')
		if (which < 0 || which > 4) return err('#NUM!', `Function QUARTILE parameter 2 value ${q} is out of range.`)
		return percentileInclusive(sorted, which / 4)
	})
}

/**
 * PERCENTRANK: where a value sits in the data from 0 to 1 (inclusive), interpolating between
 * data points, cut (not rounded) to `significance` digits. A value outside the data is `#N/A`.
 */
function percentRank(args: Value[]): Value {
	const significance = numberArg(args, 2, 3, 'PERCENTRANK')
	if (failed(significance)) return significance
	const digits = Math.trunc(significance)
	if (digits < 1) return err('#NUM!', `Function PERCENTRANK parameter 3 value ${significance} should be greater than or equal to 1.`)
	return perValue('PERCENTRANK', args, 0, 2, (sorted, value) => {
		const n = sorted.length
		if (n === 0) return err('#NUM!', 'PERCENTRANK has no valid input data.')
		if (value < sorted[0] || value > sorted[n - 1]) return err('#N/A', `PERCENTRANK's value ${value} is outside the data.`)
		if (n === 1) return 1
		let position = sorted.findIndex((number) => number >= value)
		if (sorted[position] !== value) position = position - 1 + (value - sorted[position - 1]) / (sorted[position] - sorted[position - 1])
		const factor = 10 ** digits
		return Math.floor(Number(((position / (n - 1)) * factor).toPrecision(15))) / factor
	})
}

/** The ranking and percentile functions. */
export const rankingFunctions: FunctionDefinition[] = [
	define('Statistical', 'LARGE(data, n)', 'Returns the n-th largest number of a data set.', kth('LARGE')),
	define('Statistical', 'SMALL(data, n)', 'Returns the n-th smallest number of a data set.', kth('SMALL')),
	define('Statistical', 'RANK(value, data, [is_ascending])', 'Returns the rank of a value in a data set, largest first unless ascending; ties share the best rank.', rank('RANK', false)),
	define('Statistical', 'RANK.EQ(value, data, [is_ascending])', 'Returns the rank of a value in a data set, largest first unless ascending; ties share the best rank.', rank('RANK.EQ', false)),
	define('Statistical', 'RANK.AVG(value, data, [is_ascending])', 'Returns the rank of a value in a data set, largest first unless ascending; ties get their average rank.', rank('RANK.AVG', true)),
	define('Statistical', 'PERCENTILE(data, percentile)', 'Returns the value at a percentile (0 to 1) of a data set, interpolating between values.', percentile('PERCENTILE')),
	define('Statistical', 'PERCENTILE.INC(data, percentile)', 'Returns the value at a percentile (0 to 1) of a data set, interpolating between values.', percentile('PERCENTILE.INC')),
	define('Statistical', 'PERCENTILE.EXC(data, percentile)', 'Returns the value at a percentile of a data set, excluding 0 and 1.', percentileExclusive),
	define('Statistical', 'QUARTILE(data, quartile_number)', 'Returns the minimum (0), a quartile (1–3) or the maximum (4) of a data set.', quartile),
	define('Statistical', 'PERCENTRANK(data, value, [significant_digits])', 'Returns where a value sits in a data set, from 0 to 1, cut to 3 digits unless told otherwise.', percentRank)
]
