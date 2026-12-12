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

/*
	──────────────────────────────
	      Sheets' text form
	──────────────────────────────
	How Sheets' IM functions read and write a complex number as text: `3+4i`, `1-i`, `-i`, `2.5j`, `4`,
	with no spaces, the coefficient 1 left out (`4+i`), and `j` kept when the input used it. Reading takes
	E notation in either case (`1E+21+2i`), since that is how Sheets writes large parts.
*/

/** The imaginary unit a text used: Sheets reads both and writes back the one it was given. */
export type ImaginaryUnit = 'i' | 'j'

/** A number as Sheets writes one inside complex text, unsigned. */
const sheetsNumber = '(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?'
/** Sheets' complex text: an optional real part, then an optional signed imaginary part ending in `i` or `j`. */
const sheetsComplexPattern = new RegExp(`^([-+]?${sheetsNumber})?(?:([-+]?)(${sheetsNumber})?([ij]))?$`)

/**
 * Sheets' complex text (`3+4i`, `1-i`, `-i`, `2j`, `4`) as a complex number and the unit it used (null for
 * a real number). Null for anything else: spaces, as Sheets' IM functions refuse those, and a part past a
 * float's range (`1E+400`), which has no complex number.
 * @example readSheetsComplex('1-i') // { value: 1 - 1i, unit: 'i' }
 */
export function readSheetsComplex(text: string): { value: Complex; unit: ImaginaryUnit | null } | null {
	const read = readComplexParts(text)
	return read && Number.isFinite(read.value.re) && Number.isFinite(read.value.im) ? read : null
}

/** `readSheetsComplex` before the range check. */
function readComplexParts(text: string): { value: Complex; unit: ImaginaryUnit | null } | null {
	const match = sheetsComplexPattern.exec(text)
	if (!match || text === '') return null
	const [, real, sign, coefficient] = match
	const unit = match[4] as ImaginaryUnit | undefined
	if (!unit) return real === undefined ? null : { value: complex(Number(real), 0), unit: null }
	if (sign === '') {
		// No sign between two parts: a lone imaginary part (`4i`, `-2.5j`), its sign read with it, or two
		// numbers run together (`3.5.5i`), which is no complex number.
		if (coefficient !== undefined) return null
		return { value: complex(0, real === undefined ? 1 : Number(real)), unit }
	}
	const size = coefficient === undefined ? 1 : Number(coefficient)
	return { value: complex(real === undefined ? 0 : Number(real), sign === '-' ? -size : size), unit }
}

/**
 * A complex number as Sheets' IM functions write it: `4+3i`, `4+i`, `-i`, `2i`, `4` (no imaginary part),
 * `0`, each part with up to 15 significant digits.
 * @param number - how a part is written: Sheets' `numberToText`
 */
export function sheetsComplexText(value: Complex, unit: ImaginaryUnit, number: (value: number) => string): string {
	const imaginary = (im: number) => (im === 1 ? unit : im === -1 ? `-${unit}` : `${number(im)}${unit}`)
	if (value.im === 0) return number(value.re)
	if (value.re === 0) return imaginary(value.im)
	const size = Math.abs(value.im)
	return `${number(value.re)}${value.im < 0 ? '-' : '+'}${size === 1 ? '' : number(size)}${unit}`
}

/*
	──────────────────────────────
	   Elementary functions
	──────────────────────────────
	The principal value of each, as Sheets' IM functions define them. Written for accuracy where a direct
	formula loses it: the square root avoids the polar form, so IMSQRT(-4) is exactly 2i (formula.js gives
	1.2e-16 - 2i, the wrong root with noise). Each answer is checked finite (`#NUM!` otherwise).
*/

/** An answer, or `#NUM!` naming the function when a part isn't finite. */
export function finiteAnswer(value: Complex, fn: string): Complex | CellError {
	return Number.isFinite(value.re) && Number.isFinite(value.im) ? value : err('#NUM!', `Function ${fn} gives a complex number that is not finite.`)
}

/** The modulus |z|, without overflow for large parts. */
export const complexAbs = (value: Complex): number => Math.hypot(value.re, value.im)

/** The principal square root: the one with a non-negative real part (and a positive imaginary part for a negative real number). */
export function complexSqrt(value: Complex): Complex {
	const { re, im } = value
	if (re === 0 && im === 0) return complex(0, 0)
	const size = Math.sqrt((complexAbs(value) + Math.abs(re)) / 2)
	if (re >= 0) return complex(size, im / (2 * size))
	return complex(Math.abs(im) / (2 * size), im < 0 ? -size : size)
}

/** e^z. */
export function complexExp(value: Complex, fn = 'IMEXP'): Complex | CellError {
	const size = Math.exp(value.re)
	return finiteAnswer(complex(size * Math.cos(value.im), size * Math.sin(value.im)), fn)
}

/** The principal natural logarithm; `#NUM!` for 0, which has none. */
export function complexLn(value: Complex, fn = 'IMLN'): Complex | CellError {
	if (value.re === 0 && value.im === 0) return err('#NUM!', `Function ${fn} parameter 1 cannot be zero: zero has no logarithm.`)
	return complex(Math.log(complexAbs(value)), Math.atan2(value.im, value.re))
}

/** sin z = sin a cosh b + i cos a sinh b. */
const sinOf = ({ re, im }: Complex): Complex => complex(Math.sin(re) * Math.cosh(im), Math.cos(re) * Math.sinh(im))

/** cos z = cos a cosh b − i sin a sinh b. */
const cosOf = ({ re, im }: Complex): Complex => complex(Math.cos(re) * Math.cosh(im), -Math.sin(re) * Math.sinh(im))

/** sinh z = sinh a cos b + i cosh a sin b. */
const sinhOf = ({ re, im }: Complex): Complex => complex(Math.sinh(re) * Math.cos(im), Math.cosh(re) * Math.sin(im))

/** cosh z = cosh a cos b + i sinh a sin b. */
const coshOf = ({ re, im }: Complex): Complex => complex(Math.cosh(re) * Math.cos(im), Math.sinh(re) * Math.sin(im))

/** The trigonometric and hyperbolic functions by Sheets' name, each built from sin, cos, sinh and cosh. */
export type ComplexTrigonometry = 'IMSIN' | 'IMCOS' | 'IMTAN' | 'IMSEC' | 'IMCSC' | 'IMCOT' | 'IMSINH' | 'IMCOSH' | 'IMTANH' | 'IMSECH' | 'IMCSCH' | 'IMCOTH'

/**
 * A trigonometric or hyperbolic function of a complex number. A quotient whose divisor is 0 (IMCOT(0)) is
 * `#NUM!`, as is an answer that isn't finite.
 */
export function complexTrigonometry(fn: ComplexTrigonometry, value: Complex): Complex | CellError {
	const ratio = (top: Complex, bottom: Complex): Complex | CellError => {
		if (bottom.re === 0 && bottom.im === 0) return err('#NUM!', `Function ${fn} is not defined at ${sheetsComplexText(value, 'i', String)}.`)
		const answer = complexOperate('/', top, bottom)
		return 'error' in answer ? answer : finiteAnswer(answer, fn)
	}
	const one = complex(1, 0)
	switch (fn) {
		case 'IMSIN':
			return finiteAnswer(sinOf(value), fn)
		case 'IMCOS':
			return finiteAnswer(cosOf(value), fn)
		case 'IMTAN':
			return ratio(sinOf(value), cosOf(value))
		case 'IMSEC':
			return ratio(one, cosOf(value))
		case 'IMCSC':
			return ratio(one, sinOf(value))
		case 'IMCOT':
			return ratio(cosOf(value), sinOf(value))
		case 'IMSINH':
			return finiteAnswer(sinhOf(value), fn)
		case 'IMCOSH':
			return finiteAnswer(coshOf(value), fn)
		case 'IMTANH':
			return ratio(sinhOf(value), coshOf(value))
		case 'IMSECH':
			return ratio(one, coshOf(value))
		case 'IMCSCH':
			return ratio(one, sinhOf(value))
		case 'IMCOTH':
			return ratio(coshOf(value), sinhOf(value))
	}
}
