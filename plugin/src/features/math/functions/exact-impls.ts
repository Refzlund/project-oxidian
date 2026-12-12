/*
	──────────────────────────────
	   Exact implementations
	──────────────────────────────
	What Sheets' own number functions answer inside EXACTLY (exact mode, `EvalContext.exact`): FACT,
	COMBIN, GCD, LCM, POWER, ABS, INT, MOD, QUOTIENT and the aggregates SUM, PRODUCT, MIN, MAX and
	AVERAGE give exact fractions and every digit of a big integer there. Outside EXACTLY they answer as
	Sheets does, floats (Math Q7): `FACT(25)` is 1.55112100433e+25 in notes and cells alike.

	→ KEY: an exact implementation only ever ADDS exactness. Whenever its operands aren't all exact (a
	  fraction-valued float, a quantity, text that isn't a number) or the call is one Sheets refuses (a
	  negative FACT, MOD by zero), it hands the very same arguments to the function's usual implementation,
	  so every error and every float answer is Sheets' own, word for word.
	→ KEY: an integer-valued float counts as exact, as in arithmetic (`math/arithmetic.ts`): `FACT($n)`
	  with `$n` = 25 keeps every digit inside EXACTLY.
	→ GOTCHA: an exact answer is worked out on the main thread while the note is typed only up to
	  `maxExactFactorial` for FACT (about 16,000 digits, a few milliseconds) and up to `maxExactBits` by
	  COMBIN's size bound. Past them it is a job ("Maths that never blocks typing", `number-theory.ts`
	  `integerJob`), up to an answer of `maxExactBits` (about 60,000 digits, which a note can still show
	  while typing); past that it is `#NUM!`.
*/

import { isCellError, type CellError } from '../../sheets/model'
import type { FunctionDefinition } from '../../sheets/engine/functions/definition'
import { aggregateArgument } from '../../sheets/engine/functions/arguments'
import { err, isMatrix, isRange, mapScalars, toNumber, type Scalar, type Value } from '../../sheets/engine/values'
import type { EvalContext } from '../../sheets/engine/evaluate'
import { bitLength, compareExact, exactFromInteger, exactOperate, maxExactBits } from '../kinds/exact'
import { binomialBits, factorialBits } from '../integers/sequences'
import { exact, isRich, type Exact } from '../value'
import { integerJob } from './number-theory'

/** The largest n whose factorial is worked out exactly (16,326 digits, under 10 ms on a desktop). */
export const maxExactFactorial = 5000

/** A function's usual implementation, which an exact one falls back to. */
type Usual = (args: Value[], ctx: EvalContext) => Value

/** Marks "not exactly": the usual implementation answers instead. */
const usual = Symbol('usual')

/** An exact answer, or `usual` when the function's usual implementation must answer. */
type Exactly<T> = T | typeof usual

/*
	──────────────────────────────
	          Operands
	──────────────────────────────
*/

/** A value as an exact operand: an exact value, or an integer-valued number; `usual` for anything else. */
function exactOperand(value: Scalar, name: string, position: number): Exactly<Exact | CellError> {
	if (isRich(value)) return value.kind === 'exact' ? value : usual
	const number = toNumber(value, name, position)
	if (isCellError(number)) return number
	return exactFromInteger(number) ?? usual
}

/**
 * The operands of an aggregate (SUM, GCD…), read as `collectNumbers` reads them: in a range or array only
 * numbers count and errors propagate; a direct argument is coerced (`"5"`, TRUE); an omitted one is skipped.
 * `usual` when one isn't exact, so the usual implementation (with its unit and text rules) answers.
 */
function aggregateOperands(args: readonly Value[], name: string): Exactly<Exact[] | CellError> {
	const operands: Exact[] = []
	const add = (value: Scalar, position: number | null): Exactly<CellError | null> => {
		if (isCellError(value)) return value
		if (isRich(value)) {
			if (value.kind !== 'exact') return usual
			operands.push(value)
			return null
		}
		let number: number | CellError
		if (position === null) {
			// Inside a range: only numbers count, text, TRUE and blanks are skipped.
			if (typeof value !== 'number') return null
			number = value
		} else number = aggregateArgument(value, name, position)
		if (isCellError(number)) return number
		const operand = exactFromInteger(number)
		if (!operand) return usual
		operands.push(operand)
		return null
	}
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		if (isRange(arg) || isMatrix(arg)) {
			for (const row of isRange(arg) ? arg.values : arg) {
				for (const value of row) {
					const stop = add(value, null)
					if (stop !== null) return stop
				}
			}
		} else if (arg !== null) {
			const stop = add(arg, i + 1)
			if (stop !== null) return stop
		}
	}
	return operands
}

/**
 * An exact implementation of an aggregate: `answer` gets the exact operands, and may still say `usual`
 * (for none at all, where Sheets has its own answer).
 */
function aggregate(name: string, answer: (operands: Exact[]) => Exactly<Scalar>) {
	return (usualImpl: Usual) =>
		(args: Value[], ctx: EvalContext): Value => {
			const operands = aggregateOperands(args, name)
			if (operands === usual) return usualImpl(args, ctx)
			if (isCellError(operands)) return operands
			const result = answer(operands)
			return result === usual ? usualImpl(args, ctx) : result
		}
}

/** An exact implementation of a per-cell function (ABS, FACT…), over arrays cell by cell as the usual one. */
function perCell(name: string, answer: (...operands: Exact[]) => Exactly<Scalar>) {
	return (usualImpl: Usual) =>
		(args: Value[], ctx: EvalContext): Value =>
			mapScalars(args, (scalars) => {
				const operands: Exact[] = []
				for (let i = 0; i < scalars.length; i++) {
					const operand = exactOperand(scalars[i], name, i + 1)
					if (operand === usual) return usualCell(usualImpl, scalars, ctx)
					if (isCellError(operand)) return operand
					operands.push(operand)
				}
				const result = answer(...operands)
				return result === usual ? usualCell(usualImpl, scalars, ctx) : result
			})
}

/** The usual implementation's answer for one cell's arguments. */
function usualCell(usualImpl: Usual, scalars: Scalar[], ctx: EvalContext): Scalar {
	return usualImpl(scalars, ctx) as Scalar
}

/*
	──────────────────────────────
	        Exact maths
	──────────────────────────────
*/

/** The whole number toward zero (`TRUNC`). */
const truncated = (value: Exact): bigint => value.num / value.den

/** The whole number below (`INT`, `floor`). */
function floored(value: Exact): bigint {
	const toward = value.num / value.den
	return value.num < 0n && toward * value.den !== value.num ? toward - 1n : toward
}

/** The exact sum of two exact values. */
const plus = (a: Exact, b: Exact): Exact => exact(a.num * b.den + b.num * a.den, a.den * b.den)

/** The exact product of two exact values. */
const times = (a: Exact, b: Exact): Exact => exact(a.num * b.num, a.den * b.den)

/** The exact answer of an operator, or `usual` where exact arithmetic gives none (or an error, whose wording the usual one has). */
function exactly(op: '-' | '^', a: Exact, b: Exact): Exactly<Exact> {
	const answer = exactOperate(op, a, b)
	return answer === null || isCellError(answer) ? usual : answer
}

/** n! for a whole n ≥ 0: at once up to `maxExactFactorial`, by a job up to an answer of `maxExactBits`, else `#NUM!`. */
function factorial(n: bigint): Exact | CellError {
	if (n > BigInt(maxExactFactorial)) {
		if (factorialBits(Number(n)) > maxExactBits) return tooLarge('FACT')
		return integerJob<bigint, Exact>('integers.factorial', [n], (product) => exact(product))
	}
	let product = 1n
	for (let i = 2n; i <= n; i++) product *= i
	return exact(product)
}

/** C(n, k) for whole numbers 0 ≤ k ≤ n: at once while quick, by a job up to an answer of `maxExactBits`, else `#NUM!`. */
function combinations(n: bigint, k: bigint): Exact | CellError {
	const smaller = k < n - k ? k : n - k
	// C(n, k) < n^k, so k · bits(n) bounds the answer's size, and the loop's work with it.
	if (Number(smaller) * bitLength(n) > maxExactBits) {
		if (binomialBits(Number(n), Number(smaller)) > maxExactBits) return tooLarge('COMBIN')
		return integerJob<bigint, Exact>('integers.binomial', [n, smaller], (result) => exact(result))
	}
	let result = 1n
	for (let i = 1n; i <= smaller; i++) result = (result * (n - smaller + i)) / i
	return exact(result)
}

/** The error for an exact answer too large to show while the note is typed. */
const tooLarge = (name: string): CellError =>
	err('#NUM!', `Function ${name}: the answer would have more than 60,000 digits, too many to work out exactly here. Without EXACTLY it is a decimal.`)

/** The greatest common divisor of two whole numbers ≥ 0. */
function gcdOf(a: bigint, b: bigint): bigint {
	while (b !== 0n) [a, b] = [b, a % b]
	return a
}

/*
	──────────────────────────────
	   The implementations
	──────────────────────────────
*/

/** Each function's exact implementation, made from its usual one. */
const exactImplementations: Record<string, (usualImpl: Usual) => Usual> = {
	SUM: aggregate('SUM', (operands) => operands.reduce(plus, exact(0n))),
	// No numbers at all is 0 in Sheets, not the empty product 1: the usual implementation says so.
	PRODUCT: aggregate('PRODUCT', (operands) => (operands.length === 0 ? usual : operands.reduce(times, exact(1n)))),
	MIN: aggregate('MIN', (operands) => (operands.length === 0 ? usual : operands.reduce((a, b) => (compareExact(b, a) < 0 ? b : a)))),
	MAX: aggregate('MAX', (operands) => (operands.length === 0 ? usual : operands.reduce((a, b) => (compareExact(b, a) > 0 ? b : a)))),
	AVERAGE: aggregate('AVERAGE', (operands) => {
		if (operands.length === 0) return usual
		const total = operands.reduce(plus, exact(0n))
		return exact(total.num, total.den * BigInt(operands.length))
	}),
	GCD: aggregate('GCD', (operands) => {
		const whole = operands.map(truncated)
		if (whole.some((n) => n < 0n)) return usual
		return exact(whole.reduce(gcdOf, 0n))
	}),
	LCM: aggregate('LCM', (operands) => {
		const whole = operands.map(truncated)
		if (whole.some((n) => n < 0n)) return usual
		return exact(whole.reduce((total, n) => (total === 0n || n === 0n ? 0n : (total / gcdOf(total, n)) * n), 1n))
	}),
	ABS: perCell('ABS', (value) => exact(value.num < 0n ? -value.num : value.num, value.den)),
	INT: perCell('INT', (value) => exact(floored(value))),
	// Sheets' MOD takes the sign of the divisor: a − b·floor(a / b).
	MOD: perCell('MOD', (dividend, divisor) => {
		if (divisor.num === 0n) return usual
		const quotient = exact(dividend.num * divisor.den, dividend.den * divisor.num)
		return exactly('-', dividend, times(divisor, exact(floored(quotient))))
	}),
	QUOTIENT: perCell('QUOTIENT', (dividend, divisor) => (divisor.num === 0n ? usual : exact(truncated(exact(dividend.num * divisor.den, dividend.den * divisor.num))))),
	POWER: perCell('POWER', (base, exponent) => exactly('^', base, exponent)),
	FACT: perCell('FACT', (value) => {
		const n = truncated(value)
		return n < 0n ? usual : factorial(n)
	}),
	COMBIN: perCell('COMBIN', (total, chosen) => {
		const n = truncated(total)
		const k = truncated(chosen)
		return n < 0n || k < 0n || k > n ? usual : combinations(n, k)
	})
}

/** The names of the functions with an exact implementation, for the tests and the docs. */
export const exactFunctionNames: readonly string[] = Object.keys(exactImplementations)

/**
 * The definitions with their exact implementations attached (`FunctionDefinition.exact`), which
 * `callDefinition` uses in exact mode. Only a function that takes values has one.
 * @param definitions - every function, as the registry lists them
 */
export function withExactImplementations(definitions: FunctionDefinition[]): FunctionDefinition[] {
	return definitions.map((definition) => {
		const make = Object.hasOwn(exactImplementations, definition.name) ? exactImplementations[definition.name] : undefined
		return make && definition.call === 'values' ? { ...definition, exact: make(definition.impl) } : definition
	})
}
