/*
	──────────────────────────────
	  Conditional aggregates
	──────────────────────────────
	SUMIF, COUNTIFS, AVERAGEIF, MINIFS and friends: aggregate the cells whose matching cells meet
	criteria (see `criteria.ts` for what a criterion means).

	→ NOTE: the *IFS functions require every range to be the same size, as Sheets does. SUMIF and
	  AVERAGEIF read their optional sum range from its top-left corner at the criteria range's size.
*/

import { isCellError, type CellError } from '../../model'
import { criterionTest } from '../criteria'
import { err, isMulti, mapScalars, rangeNumber, toMatrix, toScalar, unitConflict, type Matrix, type Scalar, type Value } from '../values'
import { noteUnit } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** Which cells of a range meet all criteria, as a row-major list of flags; or an error. */
function matching(name: string, pairs: { range: Matrix; criterion: Scalar }[]): boolean[] | CellError {
	const rows = pairs[0].range.length
	const cols = pairs[0].range[0].length
	for (const pair of pairs) {
		if (pair.range.length !== rows || pair.range[0].length !== cols) {
			return err('#VALUE!', `Array arguments to ${name} are of different size.`)
		}
	}
	const flags = new Array<boolean>(rows * cols).fill(true)
	for (const pair of pairs) {
		const test = criterionTest(pair.criterion)
		for (let r = 0; r < rows; r++) {
			for (let c = 0; c < cols; c++) {
				const index = r * cols + c
				if (flags[index] && !test(pair.range[r][c])) flags[index] = false
			}
		}
	}
	return flags
}

/** `range, criterion` argument pairs starting at `from`. */
function pairsFrom(args: Value[], from: number): { range: Matrix; criterion: Scalar }[] {
	const pairs: { range: Matrix; criterion: Scalar }[] = []
	for (let i = from; i + 1 < args.length; i += 2) pairs.push({ range: toMatrix(args[i]), criterion: toScalar(args[i + 1]) })
	return pairs
}

/** The value at a row-major index of a matrix read at another matrix's width; blank outside it. */
function valueAt(matrix: Matrix, index: number, cols: number): Scalar {
	const row = Math.floor(index / cols)
	const col = index % cols
	return matrix[row]?.[col] ?? null
}

/**
 * The numbers to aggregate: values of `target` where the flags are set (numbers only; an error
 * there propagates).
 */
function selectedNumbers(target: Matrix, flags: boolean[], cols: number): number[] | CellError {
	const numbers: number[] = []
	const units = new Set<string>()
	for (let i = 0; i < flags.length; i++) {
		if (!flags[i]) continue
		const value = valueAt(target, i, cols)
		const number = rangeNumber(value)
		if (number !== null) numbers.push(number)
		else if (isCellError(value)) return value
		noteUnit(units, value)
	}
	return unitConflict(units) ?? numbers
}

/** What to do with the selected numbers. */
type Aggregate = (numbers: number[], name: string) => Scalar

/** The aggregates: sum; average (`#DIV/0!` with nothing selected); smallest and largest (0 with nothing selected). */
const sumOf: Aggregate = (numbers) => numbers.reduce((total, n) => total + n, 0)
const averageOf: Aggregate = (numbers, name) =>
	numbers.length === 0 ? err('#DIV/0!', `Evaluation of function ${name} caused a divide by zero error.`) : (sumOf(numbers, name) as number) / numbers.length
const minOf: Aggregate = (numbers) => (numbers.length === 0 ? 0 : numbers.reduce((a, b) => (b < a ? b : a)))
const maxOf: Aggregate = (numbers) => (numbers.length === 0 ? 0 : numbers.reduce((a, b) => (b > a ? b : a)))

/** SUMIF / AVERAGEIF: `(range, criterion, [target_range])`. */
function singleCriterion(name: string, aggregate: Aggregate) {
	return (args: Value[]): Value => {
		const range = toMatrix(args[0])
		const flags = matching(name, [{ range, criterion: toScalar(args[1]) }])
		if (isCellError(flags)) return flags
		const target = args.length > 2 ? toMatrix(args[2]) : range
		const numbers = selectedNumbers(target, flags, range[0].length)
		return isCellError(numbers) ? numbers : aggregate(numbers, name)
	}
}

/** SUMIFS / AVERAGEIFS / MINIFS / MAXIFS: `(target_range, range1, criterion1, …)`. */
function multipleCriteria(name: string, aggregate: Aggregate) {
	return (args: Value[]): Value => {
		if (args.length % 2 === 0) return err('#N/A', `Wrong number of arguments to ${name}: ranges and criteria must come in pairs.`)
		const target = toMatrix(args[0])
		const pairs = pairsFrom(args, 1)
		if (pairs.some((pair) => pair.range.length !== target.length || pair.range[0].length !== target[0].length)) {
			return err('#VALUE!', `Array arguments to ${name} are of different size.`)
		}
		const flags = matching(name, pairs)
		if (isCellError(flags)) return flags
		const numbers = selectedNumbers(target, flags, target[0].length)
		return isCellError(numbers) ? numbers : aggregate(numbers, name)
	}
}

/**
 * Runs a conditional aggregate once per criterion when criteria are arrays
 * (`COUNTIF(A:A, {"a"; "b"})` gives two counts), as Sheets does inside ARRAYFORMULA.
 * @param isCriterion - which argument positions hold criteria
 */
function perCriterion(isCriterion: (index: number) => boolean, fn: (args: Value[]) => Value) {
	return (args: Value[]): Value => {
		const arrays = args.map((_, i) => i).filter((i) => isCriterion(i) && isMulti(args[i]))
		if (arrays.length === 0) return fn(args)
		return mapScalars(
			arrays.map((i) => args[i]),
			(criteria) => {
				const call = [...args]
				arrays.forEach((position, k) => (call[position] = criteria[k]))
				return toScalar(fn(call))
			}
		)
	}
}

/** Criterion positions: SUMIF-style (the second argument), *IFS with a target range first (3rd, 5th…), COUNTIFS (2nd, 4th…). */
const secondArgument = (i: number) => i === 1
const afterTarget = (i: number) => i >= 2 && i % 2 === 0
const oddPositions = (i: number) => i % 2 === 1

/** The conditional aggregate functions. */
export const conditionalFunctions: FunctionDefinition[] = [
	define('Math', 'SUMIF(range, criterion, [sum_range])', 'Returns the sum of the cells that meet a criterion.', perCriterion(secondArgument, singleCriterion('SUMIF', sumOf))),
	define('Math', 'SUMIFS(sum_range, criteria_range1, criterion1, [criteria_range2, criterion2, …])', 'Returns the sum of the cells that meet several criteria.', perCriterion(afterTarget, multipleCriteria('SUMIFS', sumOf))),
	define('Statistical', 'AVERAGEIF(criteria_range, criterion, [average_range])', 'Returns the average of the cells that meet a criterion.', perCriterion(secondArgument, singleCriterion('AVERAGEIF', averageOf))),
	define('Statistical', 'AVERAGEIFS(average_range, criteria_range1, criterion1, [criteria_range2, criterion2, …])', 'Returns the average of the cells that meet several criteria.', perCriterion(afterTarget, multipleCriteria('AVERAGEIFS', averageOf))),
	define('Statistical', 'COUNTIF(range, criterion)', 'Counts the cells that meet a criterion.', perCriterion(secondArgument, (args) => {
		const flags = matching('COUNTIF', [{ range: toMatrix(args[0]), criterion: toScalar(args[1]) }])
		return isCellError(flags) ? flags : flags.filter(Boolean).length
	})),
	define('Statistical', 'COUNTIFS(criteria_range1, criterion1, [criteria_range2, criterion2, …])', 'Counts the cells that meet several criteria.', perCriterion(oddPositions, (args) => {
		if (args.length % 2 === 1) return err('#N/A', 'Wrong number of arguments to COUNTIFS: ranges and criteria must come in pairs.')
		const flags = matching('COUNTIFS', pairsFrom(args, 0))
		return isCellError(flags) ? flags : flags.filter(Boolean).length
	})),
	define('Statistical', 'MINIFS(range, criteria_range1, criterion1, [criteria_range2, criterion2, …])', 'Returns the smallest number among the cells that meet criteria (0 when none do).', perCriterion(afterTarget, multipleCriteria('MINIFS', minOf))),
	define('Statistical', 'MAXIFS(range, criteria_range1, criterion1, [criteria_range2, criterion2, …])', 'Returns the largest number among the cells that meet criteria (0 when none do).', perCriterion(afterTarget, multipleCriteria('MAXIFS', maxOf)))
]
