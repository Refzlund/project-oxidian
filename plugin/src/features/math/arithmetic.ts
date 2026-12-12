/*
	──────────────────────────────
	   Arithmetic on rich values
	──────────────────────────────
	`operate` is where both evaluators send an operator when either operand is rich: the sheet
	evaluator (`sheets/engine/evaluate.ts` `binary`) and the note evaluator (`variables/expression.ts`).
	Each first turns its plain operands into numbers by its own dialect's rules, so `"5" + 1/3` reads
	the text as Sheets does in a formula and as notes do in a note.

	The kinds are tried from the most specific: a date, then a quantity, then a complex number, then
	exact. So `date + 1/2` is a date-time, `date + 3 weeks` a date, `5 km * 1/2` a quantity, `1/2 + 1i`
	complex.

	→ KEY: plain numbers never come here: the evaluators keep their own, unchanged, float paths.
	→ KEY: an integer-valued float combines exactly (`$third * 3` is exactly 1); any other float makes
	  the answer a float.
*/

import { err } from '../sheets/engine/values'
import type { CellError } from '../sheets/model'
import { complexOperate } from './kinds/complex'
import { anchoredOnToday, dateOperate, zonedDifference } from './kinds/date'
import { exactFromInteger, exactOperate, exactToNumber } from './kinds/exact'
import { quantityInDays, quantityOperate } from './kinds/quantity'
import { complex, type Complex, type DateValue, type Exact, type Rich, type Scalar } from './value'

/** The arithmetic operators. `%` is the note remainder; Sheets formulas have no binary `%`. */
export type ArithmeticOperator = '+' | '-' | '*' | '/' | '^' | '%'

/** Whether an operator is one `operate` does. */
export const isArithmeticOperator = (op: string): op is ArithmeticOperator => op === '+' || op === '-' || op === '*' || op === '/' || op === '^' || op === '%'

/** An operand as the evaluators hand it over: a number (their own coercion already done) or a rich value. */
export type Operand = number | Rich

/**
 * One arithmetic operator on two operands, at least one of them rich.
 * @returns the answer (rich or a plain number), or an error value: `#DIV/0!`, `#NUM!` for an answer
 *   that isn't finite, `#VALUE!` for kinds the operator can't combine
 * @example operate('*', exact(1n, 3n), 3) // exact 1
 * @example operate('+', exact(1n, 3n), 0.5) // 0.8333333333333334
 */
export function operate(op: ArithmeticOperator, a: Operand, b: Operand): Scalar {
	const refused = refusal(op, a) ?? refusal(op, b)
	if (refused) return refused
	if (isKind(a, 'date') || isKind(b, 'date')) return withDates(op, a, b)
	if (isKind(a, 'quantity') || isKind(b, 'quantity')) return withQuantities(op, a, b)
	if (isKind(a, 'complex') || isKind(b, 'complex')) return withComplex(op, a, b)
	return withExact(op, a as number | Exact, b as number | Exact)
}

/** Whether an operand is a rich value of a kind. */
function isKind<K extends Rich['kind']>(value: Operand, kind: K): value is Extract<Rich, { kind: K }> {
	return typeof value !== 'number' && value.kind === kind
}

/** The error for an operand whose kind arithmetic doesn't take (yet), or null when it does. */
function refusal(op: ArithmeticOperator, value: Operand): CellError | null {
	if (typeof value === 'number') return null
	switch (value.kind) {
		case 'expression':
			return err('#VALUE!', `An expression can't be used with ${op} here. Symbolic functions such as SIMPLIFY work with expressions.`)
		case 'solutions':
			return err('#VALUE!', `A list of solutions can't be used with ${op}. Pick one solution with INDEX.`)
		case 'interval':
			return err('#VALUE!', `An interval can't be used with ${op}.`)
		default:
			return null
	}
}

/** A number, or an exact value as its float; null for the kinds that have no plain number here. */
function asFloat(value: Operand): number | null {
	if (typeof value === 'number') return value
	return value.kind === 'exact' ? exactToNumber(value) : null
}

/** Date arithmetic: date ± days (or a duration: `3 weeks`), date − date; anything else on the serials. */
function withDates(op: ArithmeticOperator, a: Operand, b: Operand): Scalar {
	const zoned = [a, b].find((side): side is DateValue => isKind(side, 'date') && side.zone !== undefined)
	if (zoned) return withZonedTime(op, a, b, zoned)
	const left = isKind(a, 'date') ? a : days(a)
	const right = isKind(b, 'date') ? b : days(b)
	if (left === null || right === null) return err('#VALUE!', `A date can only be used with ${op} together with a number, a duration or another date.`)
	const answer = dateOperate(op, left, right)
	if (answer !== null) return answer
	return floatOperate(op, typeof left === 'number' ? left : left.serial, typeof right === 'number' ? right : right.serial)
}

/**
 * Arithmetic with a time that has a zone (`15:00 CET`): two of them subtract (by the moments they mean), and one
 * moves by a duration, put on today's date when that moves it off its own day. Anything else is refused: a plain
 * number (`9:30 CET + 2 + 2`, which notes held as prose before times were read), and a date or time with no zone,
 * whose clock is the device's own.
 * @param zoned - the operand that has a zone
 */
function withZonedTime(op: ArithmeticOperator, a: Operand, b: Operand, zoned: DateValue): Scalar {
	const now = Date.now()
	if (isKind(a, 'date') && isKind(b, 'date')) {
		const apart = op === '-' ? zonedDifference(a, b, now) : null
		if (apart !== null) return apart
		return err('#VALUE!', 'Times with a zone only subtract, and only from each other: write the zone of each, as in 17:00 CET - 08:00 PST.')
	}
	const duration = isKind(a, 'quantity') ? a : isKind(b, 'quantity') ? b : null
	const durationDays = duration && quantityInDays(duration)
	// `dateOperate` moves it by `+` either way round and by time - duration, and answers null to anything else.
	const moved = typeof durationDays === 'number' ? dateOperate(op, isKind(a, 'date') ? a : durationDays, isKind(b, 'date') ? b : durationDays) : null
	if (moved === null || typeof moved === 'number') return err('#VALUE!', 'A time with a zone moves only by a duration, as in 15:00 CET + 2 hours.')
	return anchoredOnToday(zoned, moved, now)
}

/** A date's partner as days: a number, an exact value's float, or a duration (`3 weeks` is 21); null otherwise. */
function days(value: Operand): number | null {
	return isKind(value, 'quantity') ? quantityInDays(value) : asFloat(value)
}

/** Quantity arithmetic: same-unit sums, scaling; an exact factor is used as its float. */
function withQuantities(op: ArithmeticOperator, a: Operand, b: Operand): Scalar {
	const left = isKind(a, 'quantity') ? a : asFloat(a)
	const right = isKind(b, 'quantity') ? b : asFloat(b)
	if (left === null || right === null) return err('#VALUE!', `A quantity can't be used with ${op} together with a complex number.`)
	const answer = quantityOperate(op, left, right)
	if (typeof answer === 'number') return finite(answer)
	if ('error' in answer) return answer
	return Number.isFinite(answer.value) ? answer : notFinite()
}

/** Complex arithmetic; a real operand is a complex number with no imaginary part. */
function withComplex(op: ArithmeticOperator, a: Operand, b: Operand): Scalar {
	if (op === '%') return err('#VALUE!', 'The remainder % has no meaning for complex numbers.')
	return complexOperate(op, asComplex(a), asComplex(b))
}

/** An operand as a complex number (only numbers, exact values and complex numbers reach here). */
function asComplex(value: Operand): Complex {
	if (typeof value !== 'number' && value.kind === 'complex') return value
	return complex(asFloat(value) as number, 0)
}

/** Exact arithmetic, falling back to floats for a fractional float, a fractional power or one too large. */
function withExact(op: ArithmeticOperator, a: number | Exact, b: number | Exact): Scalar {
	const left = typeof a === 'number' ? exactFromInteger(a) : a
	const right = typeof b === 'number' ? exactFromInteger(b) : b
	if (left && right) {
		const answer = exactOperate(op, left, right)
		if (answer !== null) return answer
	}
	return floatOperate(op, asFloat(a) as number, asFloat(b) as number)
}

/**
 * One operator on two floats, with Sheets' errors: dividing (or taking a remainder) by zero is
 * `#DIV/0!`, zero to a negative power is `#DIV/0!`, a non-finite answer is `#NUM!`.
 */
export function floatOperate(op: ArithmeticOperator, a: number, b: number): number | CellError {
	switch (op) {
		case '+':
			return finite(a + b)
		case '-':
			return finite(a - b)
		case '*':
			return finite(a * b)
		case '/':
			return b === 0 ? err('#DIV/0!', 'Function DIVIDE parameter 2 cannot be zero.') : finite(a / b)
		case '%':
			return b === 0 ? err('#DIV/0!', 'Function MOD parameter 2 cannot be zero.') : finite(a % b)
		case '^':
			return a === 0 && b < 0 ? err('#DIV/0!', 'Function POW parameter 1 cannot be zero when parameter 2 is negative.') : finite(a ** b)
	}
}

/** A float answer, or `#NUM!` when it isn't finite. */
const finite = (value: number): number | CellError => (Number.isFinite(value) ? value : notFinite())

/** The error for an answer that isn't a finite number. */
const notFinite = (): CellError => err('#NUM!', 'The answer is not a real, finite number.')
