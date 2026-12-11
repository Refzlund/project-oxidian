/*
	──────────────────────────────
	       Complex numbers
	──────────────────────────────
	`re + im·i` in floating point. Notes show `5 + 1i` (always a number before the `i`); cells and the
	saved form use Sheets' text form `5+1i`, which Excel's and Sheets' IM functions read.

	→ NOTE: a complex answer stays complex even when its imaginary part comes out 0 (`(1+2i)(1-2i)`
	  is `5 + 0i`), so a value's kind never depends on rounding. Where only a real number will do, a
	  zero imaginary part is accepted (`complexToReal`).
*/

import type { CellError } from '../../sheets/model'
import { err } from '../../sheets/engine/values'
import type { TextStyle } from '../text-style'
import { complex, type Complex } from '../value'

/** The text of a complex number in a style: `5 + 1i`, `5+1i`, `-2i`. A zero real part is left out. */
export function complexText(value: Complex, style: TextStyle): string {
	if (value.re === 0 && value.im !== 0) return `${style.number(value.im)}i`
	const sign = value.im < 0 ? '-' : '+'
	const join = style.spaced ? ` ${sign} ` : sign
	return `${style.number(value.re)}${join}${style.number(Math.abs(value.im))}i`
}

/** A float as written in JavaScript (`String(n)`), so exact text keeps every digit. */
const numberSource = '[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?'
const fullPattern = new RegExp(`^(${numberSource})\\s*([-+])\\s*((?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?)i$`)
const imaginaryPattern = new RegExp(`^(${numberSource})i$`)

/** `5+1i`, `5 - 2i` or `3i` back as a complex number; null for anything else. */
export function readComplex(text: string): Complex | null {
	const trimmed = text.trim()
	const full = fullPattern.exec(trimmed)
	if (full) return complex(Number(full[1]), (full[2] === '-' ? -1 : 1) * Number(full[3]))
	const imaginary = imaginaryPattern.exec(trimmed)
	return imaginary ? complex(0, Number(imaginary[1])) : null
}

/** Whether two floats are the same number, NaN included. */
const sameNumber = (a: number, b: number): boolean => a === b || (Number.isNaN(a) && Number.isNaN(b))

/** Whether two complex numbers are equal, part by part. */
export function complexEquals(a: Complex, b: Complex): boolean {
	return sameNumber(a.re, b.re) && sameNumber(a.im, b.im)
}

/**
 * A complex number where a Sheets function wants a real number: its real part when the imaginary part
 * is 0, else `#VALUE!` pointing to the IM functions.
 * @param text - how the value is written (`3+4i`), for the message
 * @param fn - the function or operator name, for the message
 * @param position - the 1-based parameter position, for the message
 */
export function complexToReal(value: Complex, text: string, fn: string, position: number): number | CellError {
	if (value.im === 0) return value.re
	return err('#VALUE!', `Function ${fn} parameter ${position} expects a real number, but ${text} is complex. Use IMSQRT, IMABS and the other IM functions for complex numbers.`)
}

/** The operators complex arithmetic does. */
export type ComplexOperator = '+' | '-' | '*' | '/' | '^'

/**
 * One operator on two complex numbers.
 * @returns the answer, or an error: `#DIV/0!` for dividing by zero (or zero to a power with a
 *   non-positive real part), `#NUM!` when the answer isn't finite
 */
export function complexOperate(op: ComplexOperator, a: Complex, b: Complex): Complex | CellError {
	const answer = rawOperate(op, a, b)
	if ('error' in answer) return answer
	return Number.isFinite(answer.re) && Number.isFinite(answer.im) ? answer : err('#NUM!', 'The complex answer is not a finite number.')
}

/** `rawOperate` before the finiteness check. */
function rawOperate(op: ComplexOperator, a: Complex, b: Complex): Complex | CellError {
	switch (op) {
		case '+':
			return complex(a.re + b.re, a.im + b.im)
		case '-':
			return complex(a.re - b.re, a.im - b.im)
		case '*':
			return complex(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re)
		case '/':
			return complexDivide(a, b)
		case '^':
			return complexPower(a, b)
	}
}

/**
 * `a / b` by Smith's algorithm: dividing through by the larger part of `b` first, so `re² + im²` is never
 * formed, which overflows for `1e200 + 1e200i` and underflows to 0 for `1e-170 + 1e-170i`.
 */
function complexDivide(a: Complex, b: Complex): Complex | CellError {
	if (b.re === 0 && b.im === 0) return err('#DIV/0!', 'Function DIVIDE parameter 2 cannot be zero.')
	if (Math.abs(b.re) >= Math.abs(b.im)) {
		const ratio = b.im / b.re
		const scale = b.re + b.im * ratio
		return complex((a.re + a.im * ratio) / scale, (a.im - a.re * ratio) / scale)
	}
	const ratio = b.re / b.im
	const scale = b.re * ratio + b.im
	return complex((a.re * ratio + a.im) / scale, (a.im * ratio - a.re) / scale)
}

/** Whole exponents up to this size are done by repeated multiplication, so `i^2` is exactly -1. */
const exactPowerLimit = 1024

/** `a ^ b`: whole real exponents by repeated squaring, anything else through `exp(b · ln a)`. */
function complexPower(base: Complex, exponent: Complex): Complex | CellError {
	if (exponent.im === 0 && Number.isInteger(exponent.re) && Math.abs(exponent.re) <= exactPowerLimit) {
		const positive = wholePower(base, Math.abs(exponent.re))
		return exponent.re < 0 ? complexOperate('/', complex(1, 0), positive) : positive
	}
	if (base.re === 0 && base.im === 0) {
		return exponent.re > 0 ? complex(0, 0) : err('#DIV/0!', 'Zero cannot be raised to a power whose real part is not positive.')
	}
	const logSize = Math.log(Math.hypot(base.re, base.im))
	const angle = Math.atan2(base.im, base.re)
	const re = exponent.re * logSize - exponent.im * angle
	const im = exponent.re * angle + exponent.im * logSize
	const size = Math.exp(re)
	return complex(size * Math.cos(im), size * Math.sin(im))
}

/** `base ^ power` for a whole power ≥ 0, by repeated squaring. */
function wholePower(base: Complex, power: number): Complex {
	let result = complex(1, 0)
	let square = base
	for (let left = power; left > 0; left = Math.floor(left / 2)) {
		if (left % 2 === 1) result = rawOperate('*', result, square) as Complex
		square = rawOperate('*', square, square) as Complex
	}
	return result
}
