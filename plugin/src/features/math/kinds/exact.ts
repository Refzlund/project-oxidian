/*
	──────────────────────────────
	   Exact fractions and big integers
	──────────────────────────────
	A rational number held as two bigints, so `1/3 * 3` is exactly 1 and `2^100` keeps all 31 digits.
	A big integer is a fraction with denominator 1; the two are one kind.

	→ KEY: results stay exact only while every operand is exact or an integer-valued float. Any other
	  float makes the answer a float (`math/arithmetic.ts`), as the design's mixed-arithmetic rule says.
	→ GOTCHA: `exactPower` refuses (returns null) past `maxExactBits`, so `2^10000000` becomes a float
	  (and `#NUM!`) instead of freezing the main thread on a bigint with millions of digits.
*/

import type { CellError } from '../../sheets/model'
import { err } from '../../sheets/engine/values'
import { exact, type Exact } from '../value'

/** The largest result, in bits, an exact power may have (about 60,000 digits); beyond it the power is a float. */
export const maxExactBits = 200_000

/** Parts up to this many bits convert to floats on their own (well inside a float's 1024-bit range). */
const floatSafeBits = 1000

/** Bits of quotient `exactToNumber` keeps when it divides as integers: more than a float's 53, so rounding happens once. */
const quotientBits = 64

/** The number of bits in a bigint's magnitude (0 for 0n). */
export function bitLength(value: bigint): number {
	return value === 0n ? 0 : (value < 0n ? -value : value).toString(2).length
}

/**
 * An integer-valued float as an exact value, so `$third * 3` stays exact. Null for a fraction, for a
 * float too large to be an exact integer (beyond 2^53), and for Infinity and NaN.
 */
export function exactFromInteger(value: number): Exact | null {
	return Number.isSafeInteger(value) ? exact(BigInt(value)) : null
}

/**
 * An exact value as the nearest float. When a part is too large to be a float on its own, the quotient is
 * found by one integer division to `quotientBits` bits and then scaled, so `10^305 / 7` is 1.43e304 and
 * `10^400 / 10^399` is 10, not `Infinity / Infinity`.
 */
export function exactToNumber(value: Exact): number {
	const numBits = bitLength(value.num)
	const denBits = bitLength(value.den)
	if (numBits <= floatSafeBits && denBits <= floatSafeBits) return Number(value.num) / Number(value.den)
	// Shift so the integer quotient has about `quotientBits` bits: value ≈ quotient · 2^-up.
	const up = quotientBits - (numBits - denBits)
	const quotient = up >= 0 ? (value.num << BigInt(up)) / value.den : value.num / (value.den << BigInt(-up))
	// (Scaled in two halves, so a scale past a float's range can't overflow or underflow before the product.)
	const half = Math.trunc(up / 2)
	return Number(quotient) * 2 ** -half * 2 ** -(up - half)
}

/**
 * The float that IS this exact value, or null when none is: `1/2` is 0.5, but `1/3` has no float, nor has a
 * whole number past 2^53. (A float is a numerator below 2^53 over a power of two.)
 */
export function exactAsFloat(value: Exact): number | null {
	const powerOfTwo = (value.den & (value.den - 1n)) === 0n
	if (!powerOfTwo || bitLength(value.num) > 53 || bitLength(value.den) > floatSafeBits) return null
	return Number(value.num) / Number(value.den)
}

/** Whether an exact value is a whole number (a big integer). */
export const isWhole = (value: Exact): boolean => value.den === 1n

/** The exact text: `1/3`, `-7/2`, or every digit of a big integer. It reads back through `readExactFraction`. */
export function exactText(value: Exact): string {
	return isWhole(value) ? value.num.toString() : `${value.num}/${value.den}`
}

/** The shape `exactText` writes: an optional minus, digits, and an optional `/digits`. */
const fractionPattern = /^(-?\d+)(?:\/(\d+))?$/

/** Exact text (`1/3`, `-12`, `1267650600228229401496703205376`) back as an exact value; null for anything else or a zero denominator. */
export function readExactFraction(text: string): Exact | null {
	const match = fractionPattern.exec(text.trim())
	if (!match) return null
	const den = match[2] === undefined ? 1n : BigInt(match[2])
	return den === 0n ? null : exact(BigInt(match[1]), den)
}

/** A decimal as written: sign, whole digits, fraction digits, and an E-notation exponent (`-1.5e+20`). */
const decimalPattern = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/

/**
 * The exact value of a decimal as written: `0.1` is 1/10, `1.5e3` is 1500, `98765432109876543210` keeps
 * every digit. This is what a literal means inside EXACTLY, where `0.1 + 0.2` must be exactly 3/10.
 * @returns null for text that isn't a decimal, and for one whose exponent would make an exact value past
 *   `maxExactBits` (`1e999999`): the caller keeps the float, as an exact power that large does
 * @example exactFromDecimal('0.25') // 1/4
 */
export function exactFromDecimal(text: string): Exact | null {
	const match = decimalPattern.exec(text.trim())
	if (!match || (match[2] === '' && (match[3] ?? '') === '')) return null
	const fraction = match[3] ?? ''
	const shift = Number(match[4] ?? 0) - fraction.length
	const digits = BigInt(`${match[2]}${fraction}` || '0')
	// A power of ten has about 3.33 bits per digit; past the cap it is a float, never a frozen tab.
	if (Math.abs(shift) * 3.33 > maxExactBits) return null
	const scale = 10n ** BigInt(Math.abs(shift))
	const signed = match[1] === '-' ? -digits : digits
	return shift >= 0 ? exact(signed * scale) : exact(signed, scale)
}

/**
 * A float as the decimal it is written as (`String(n)`, the shortest text that reads back as it): 0.1 is
 * 1/10, not the binary fraction 3602879701896397/36028797018963968. Null for Infinity and NaN.
 */
export function exactFromNumber(value: number): Exact | null {
	return Number.isFinite(value) ? exactFromDecimal(String(value)) : null
}

/** Whether two exact values are equal; both are reduced, so the parts are compared directly. */
export function exactEquals(a: Exact, b: Exact): boolean {
	return a.num === b.num && a.den === b.den
}

/** Two exact values in order, exactly: negative, 0 or positive. */
export function compareExact(a: Exact, b: Exact): number {
	const left = a.num * b.den
	const right = b.num * a.den
	return left === right ? 0 : left < right ? -1 : 1
}

/** The operators exact arithmetic does. `%` is the note remainder (sign of the left side, as JavaScript's). */
export type ExactOperator = '+' | '-' | '*' | '/' | '%' | '^'

/**
 * One operator on two exact values.
 * @returns the exact answer; an error for division by zero; or null when the answer can't be exact (a
 *   fractional power, or a power larger than `maxExactBits`), so the caller works it out in floats
 */
export function exactOperate(op: ExactOperator, a: Exact, b: Exact): Exact | CellError | null {
	switch (op) {
		case '+':
			return exact(a.num * b.den + b.num * a.den, a.den * b.den)
		case '-':
			return exact(a.num * b.den - b.num * a.den, a.den * b.den)
		case '*':
			return exact(a.num * b.num, a.den * b.den)
		case '/':
			return b.num === 0n ? divisionByZero() : exact(a.num * b.den, a.den * b.num)
		case '%': {
			if (b.num === 0n) return err('#DIV/0!', 'Function MOD parameter 2 cannot be zero.')
			// bigint division truncates toward zero, as JavaScript's % does for floats.
			const quotient = (a.num * b.den) / (a.den * b.num)
			return exact(a.num * b.den - quotient * b.num * a.den, a.den * b.den)
		}
		case '^':
			return exactPower(a, b)
	}
}

/** `a ^ b` for a whole exponent; null for a fractional exponent or an answer past `maxExactBits`. */
function exactPower(base: Exact, exponent: Exact): Exact | CellError | null {
	if (!isWhole(exponent)) return null
	const power = exponent.num < 0n ? -exponent.num : exponent.num
	if (base.num === 0n) return exponent.num < 0n ? err('#DIV/0!', 'Zero cannot be raised to a negative power.') : exact(power === 0n ? 1n : 0n)
	const bits = Math.max(bitLength(base.num), bitLength(base.den)) * Number(power)
	if (bits > maxExactBits) return null
	const num = base.num ** power
	const den = base.den ** power
	return exponent.num < 0n ? exact(den, num) : exact(num, den)
}

/** The division-by-zero error, in Sheets' wording. */
const divisionByZero = (): CellError => err('#DIV/0!', 'Function DIVIDE parameter 2 cannot be zero.')
