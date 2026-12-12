/*
	──────────────────────────────
	      Logical functions
	──────────────────────────────
	IF and its relatives evaluate only the branch they take, so `IF(A1=0, 0, 1/A1)` never
	computes the division. Given an array condition, IF picks per cell.
*/

import { isBusy, isCellError } from '../../model'
import {
	compareValues,
	err,
	isMatrix,
	isMulti,
	isRange,
	mapScalars,
	rangeNumber,
	toBoolean,
	toScalar,
	type Scalar,
	type Value
} from '../values'
import { lifted } from './arguments'
import { define, defineLazy, type FunctionDefinition, type Thunk } from './definition'

/**
 * The truth values of AND/OR/XOR arguments: inside ranges, booleans and numbers count (text and
 * blanks are skipped); direct arguments are coerced. No values at all is `#VALUE!`.
 */
function truthValues(args: Value[], name: string): boolean[] | Scalar {
	const values: boolean[] = []
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		if (isRange(arg) || isMatrix(arg)) {
			const rows = isRange(arg) ? arg.values : arg
			for (const row of rows) {
				for (const value of row) {
					if (isCellError(value)) return value
					const number = rangeNumber(value)
					if (typeof value === 'boolean') values.push(value)
					else if (number !== null) values.push(number !== 0)
				}
			}
			continue
		}
		if (arg === null) continue
		const truth = toBoolean(arg, name, i + 1)
		if (isCellError(truth)) return truth
		values.push(truth)
	}
	if (values.length === 0) return err('#VALUE!', `${name} has no valid input data.`)
	return values
}

/** IF: the second argument when the first is true, else the third (FALSE when left out). */
function ifFunction(args: Thunk[]): Value {
	const condition = args[0]()
	const otherwise = () => (args.length > 2 ? args[2]() : false)
	if (isMulti(condition)) {
		return mapScalars([condition, args[1](), otherwise()], ([test, yes, no]) => {
			const truth = toBoolean(test, 'IF', 1)
			return isCellError(truth) ? truth : truth ? yes : no
		})
	}
	const truth = toBoolean(toScalar(condition), 'IF', 1)
	if (isCellError(truth)) return truth
	return truth ? args[1]() : otherwise()
}

/** IFS: the value after the first true condition; `#N/A` when none is true. */
function ifsFunction(args: Thunk[]): Value {
	if (args.length % 2 === 1) return err('#N/A', 'Wrong number of arguments to IFS: conditions and values must come in pairs.')
	for (let i = 0; i < args.length; i += 2) {
		const truth = toBoolean(toScalar(args[i]()), 'IFS', i + 1)
		if (isCellError(truth)) return truth
		if (truth) return args[i + 1]()
	}
	return err('#N/A', 'No match.')
}

/**
 * IFERROR / IFNA: the first argument unless it is an error (any error, or only `#N/A`), then
 * the second (blank when left out). Per cell for arrays.
 *
 * → KEY: an answer still being worked out (`#BUSY!`) is not caught but passed on: caught, the
 *   fallback would show until the answer arrived and then flip to it.
 */
function errorFallback(onlyNotAvailable: boolean) {
	return (args: Thunk[]): Value => {
		const value = args[0]()
		const catches = (v: Scalar) => isCellError(v) && !isBusy(v) && (!onlyNotAvailable || v.error === '#N/A')
		const fallback = () => (args.length > 1 ? args[1]() : null)
		if (isMulti(value)) {
			const alternative = toScalar(fallback())
			return mapScalars([value], ([v]) => (catches(v) ? alternative : v))
		}
		return catches(toScalar(value)) ? fallback() : value
	}
}

/** SWITCH: the value paired with the first case equal to the expression, else the default, else `#N/A`. */
function switchFunction(args: Thunk[]): Value {
	const subject = toScalar(args[0]())
	if (isCellError(subject)) return subject
	let i = 1
	for (; i + 1 < args.length; i += 2) {
		const option = toScalar(args[i]())
		if (isCellError(option)) return option
		if (typeof option === typeof subject && compareValues(subject, option) === 0) return args[i + 1]()
	}
	return i < args.length ? args[i]() : err('#N/A', 'No match.')
}

/** The logical functions. */
export const logicalFunctions: FunctionDefinition[] = [
	defineLazy('Logical', 'IF(logical_expression, value_if_true, [value_if_false])', 'Returns one value when a condition is true and another when it is false.', ifFunction),
	defineLazy('Logical', 'IFS(condition1, value1, [condition2, value2, …])', 'Returns the value of the first condition that is true.', ifsFunction),
	defineLazy('Logical', 'IFERROR(value, [value_if_error])', 'Returns the first value unless it is an error, then the second (blank when left out).', errorFallback(false)),
	defineLazy('Logical', 'IFNA(value, value_if_na)', 'Returns the first value unless it is #N/A, then the second.', errorFallback(true)),
	define('Logical', 'AND(logical_expression1, [logical_expression2, …])', 'Returns TRUE when every argument is true.', (args) => {
		const values = truthValues(args, 'AND')
		return Array.isArray(values) ? values.every(Boolean) : values
	}),
	define('Logical', 'OR(logical_expression1, [logical_expression2, …])', 'Returns TRUE when any argument is true.', (args) => {
		const values = truthValues(args, 'OR')
		return Array.isArray(values) ? values.some(Boolean) : values
	}),
	define('Logical', 'XOR(logical_expression1, [logical_expression2, …])', 'Returns TRUE when an odd number of arguments are true.', (args) => {
		const values = truthValues(args, 'XOR')
		return Array.isArray(values) ? values.filter(Boolean).length % 2 === 1 : values
	}),
	define('Logical', 'NOT(logical_expression)', 'Returns the opposite of a logical value.', lifted(([value]) => {
		const truth = toBoolean(value, 'NOT', 1)
		return isCellError(truth) ? truth : !truth
	})),
	defineLazy('Logical', 'SWITCH(expression, case1, value1, [case2, value2, …], [default])', 'Returns the value paired with the first case that equals the expression, or a default.', switchFunction),
	define('Logical', 'TRUE()', 'Returns the logical value TRUE.', () => true),
	define('Logical', 'FALSE()', 'Returns the logical value FALSE.', () => false)
]
