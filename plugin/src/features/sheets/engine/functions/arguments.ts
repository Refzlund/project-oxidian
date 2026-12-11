/*
	──────────────────────────────
	      Reading arguments
	──────────────────────────────
	The two ways Sheets reads function arguments:
	- per cell: ROUND, LEFT, YEAR… take one value each; given an array they work on every cell and
	  return an array (Oxidian evaluates every formula as Sheets' ARRAYFORMULA would).
	- aggregates: SUM, COUNT, MAX… take whole ranges. Inside a reference or array, text, TRUE and
	  blanks are skipped; typed directly as an argument, text is coerced (`SUM("5")` is 5).
*/

import { isCellError, type CellError } from '../../model'
import type { EvalContext } from '../evaluate'
import { err, isMatrix, isRange, mapScalars, toBoolean, toNumber, toScalar, toText, type Scalar, type Value } from '../values'

/** A per-cell function lifted to take arrays: it runs on every cell, broadcasting smaller arguments. */
export function lifted(fn: (scalars: Scalar[], ctx: EvalContext) => Scalar): (args: Value[], ctx: EvalContext) => Value {
	return (args, ctx) => mapScalars(args, (scalars) => fn(scalars, ctx))
}

/**
 * A per-cell function of numbers. Each argument is coerced like arithmetic (blank 0, TRUE 1,
 * numeric text); the first that can't be gives `#VALUE!` naming the function and parameter.
 * A result that isn't a finite number is `#NUM!`.
 */
export function numeric(name: string, fn: (...numbers: number[]) => Scalar): (args: Value[]) => Value {
	return (args) =>
		mapScalars(args, (scalars) => {
			const numbers: number[] = []
			for (let i = 0; i < scalars.length; i++) {
				const number = toNumber(scalars[i], name, i + 1)
				if (isCellError(number)) return number
				numbers.push(number)
			}
			return finite(fn(...numbers), name)
		})
}

/** A numeric result, or `#NUM!` when it is infinite or not a number. */
export function finite(value: Scalar, name: string): Scalar {
	if (typeof value === 'number' && !Number.isFinite(value)) return err('#NUM!', `${name} produced a result that is not a finite number.`)
	return value
}

/**
 * The numbers of aggregate arguments (SUM, AVERAGE, MAX…). Inside references and arrays only
 * numbers count and errors propagate; direct arguments are coerced (`SUM("5", TRUE)` is 6), and
 * text that isn't a number is `#VALUE!`. Omitted arguments (`SUM(1,)`) are skipped.
 */
export function collectNumbers(args: readonly Value[], name: string): number[] | CellError {
	const numbers: number[] = []
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		if (isRange(arg) || isMatrix(arg)) {
			const rows = isRange(arg) ? arg.values : arg
			for (const row of rows) {
				for (const value of row) {
					if (typeof value === 'number') numbers.push(value)
					else if (isCellError(value)) return value
				}
			}
			continue
		}
		if (arg === null) continue
		const number = toNumber(arg, name, i + 1)
		if (isCellError(number)) return number
		numbers.push(number)
	}
	return numbers
}

/** Every value of the arguments, references and arrays flattened row by row, direct values as they are. */
export function collectValues(args: readonly Value[]): Scalar[] {
	const values: Scalar[] = []
	for (const arg of args) {
		if (isRange(arg) || isMatrix(arg)) {
			const rows = isRange(arg) ? arg.values : arg
			for (const row of rows) for (const value of row) values.push(value)
		} else values.push(arg)
	}
	return values
}

/** An optional numeric argument (its top-left value), or `fallback` when it wasn't given. */
export function numberArg(args: readonly Value[], index: number, fallback: number, name: string): number | CellError {
	if (index >= args.length) return fallback
	return toNumber(toScalar(args[index]), name, index + 1)
}

/** An optional boolean argument (its top-left value), or `fallback` when it wasn't given. */
export function booleanArg(args: readonly Value[], index: number, fallback: boolean, name: string): boolean | CellError {
	if (index >= args.length) return fallback
	return toBoolean(toScalar(args[index]), name, index + 1)
}

/** An argument's top-left value as text. */
export function textArg(args: readonly Value[], index: number): string | CellError {
	return toText(toScalar(args[index]))
}

/**
 * `#NUM!` for a numeric argument outside its domain, worded as Sheets words it.
 * @param position - the 1-based parameter
 * @param should - what it should be: "greater than 0", "between 0 and 1 exclusive"
 */
export function outOfRange(name: string, position: number, value: number, should: string): CellError {
	return err('#NUM!', `Function ${name} parameter ${position} value is ${value}. It should be ${should}.`)
}

/** Whether a value read from an argument is an error, narrowing the success type. */
export const failed = (value: unknown): value is CellError => isCellError(value)
