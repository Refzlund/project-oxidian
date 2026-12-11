/*
	──────────────────────────────
	      Number bases (radix)
	──────────────────────────────
	BASE and DECIMAL convert between unsigned numbers and text in any base from 2 to 36. The
	BIN2DEC… family converts between binary, octal, decimal and hexadecimal, signed in two's
	complement over 10 digits, as Google Sheets does: binary spans -512…511, octal -2²⁹…2²⁹−1,
	hexadecimal -2³⁹…2³⁹−1.

	→ NOTE: not formula.js: its results are lower case (`DEC2HEX(-54)` gives "ffffffffca"), where
	  Sheets writes "FFFFFFFFCA".
*/

import { isCellError } from '../../model'
import { err, toNumber, toText, type Scalar } from '../values'
import { finite, lifted } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** The digits of the signed bases, which all use 10 of them. */
const signedDigits = 10

/** The bases the signed family converts between, by the letters in their names. */
const radixOf = { BIN: 2, OCT: 8, DEC: 10, HEX: 16 } as const

/** A base the signed family names. */
type Radix = keyof typeof radixOf

/** `#NUM!` naming the function. */
const invalid = (name: string, reason: string) => err('#NUM!', `Function ${name} ${reason}`)

/**
 * Reads a signed number written in a base: text (or a number's digits) of at most 10 digits,
 * where 10 digits with the top digit's sign bit set are negative (two's complement).
 */
function readSigned(value: Scalar, radix: number, name: string): number | Scalar {
	const text = toText(value)
	if (isCellError(text)) return text
	const digits = text.trim().toUpperCase()
	if (digits.length > signedDigits) return invalid(name, `parameter 1 has more than ${signedDigits} digits.`)
	if (!isDigitsOf(digits, radix)) return invalid(name, `parameter 1 ('${text}') is not a number in base ${radix}.`)
	const unsigned = digits === '' ? 0 : parseInt(digits, radix)
	const span = radix ** signedDigits
	return unsigned >= span / 2 ? unsigned - span : unsigned
}

/** Whether text holds only digits of a base (0-9, then A-Z, upper case). */
function isDigitsOf(text: string, radix: number): boolean {
	for (const char of text) {
		const digit = parseInt(char, 36)
		if (Number.isNaN(digit) || digit >= radix) return false
	}
	return true
}

/**
 * Writes a whole number in a signed base: negatives as 10-digit two's complement (`places`
 * ignored), others left-padded to `places` digits.
 * @param places - the fewest digits, or undefined for no padding
 */
function writeSigned(value: number, radix: number, places: number | undefined, name: string): Scalar {
	const span = radix ** signedDigits
	if (value < -span / 2 || value >= span / 2) return invalid(name, `result ${value} does not fit in ${signedDigits} digits of base ${radix}.`)
	if (value < 0) return (span + value).toString(radix).toUpperCase()
	const digits = value.toString(radix).toUpperCase()
	if (places === undefined) return digits
	if (places < digits.length || places > signedDigits) return invalid(name, `parameter 2 value is ${places}. The result needs ${digits.length} to ${signedDigits} digits.`)
	return digits.padStart(places, '0')
}

/** One of the twelve conversions, BIN2DEC to OCT2HEX. */
function signedConversion(from: Radix, to: Radix) {
	const name = `${from}2${to}`
	return lifted(([input, placesArg]) => {
		let value: number | Scalar
		if (from === 'DEC') {
			const number = toNumber(input, name, 1)
			value = isCellError(number) ? number : Math.trunc(number)
		} else value = readSigned(input, radixOf[from], name)
		if (typeof value !== 'number') return value
		if (to === 'DEC') return value

		let places: number | undefined
		if (placesArg !== undefined) {
			const number = toNumber(placesArg, name, 2)
			if (isCellError(number)) return number
			places = Math.trunc(number)
		}
		return writeSigned(value, radixOf[to], places, name)
	})
}

/** BASE: a non-negative whole number as text in a base from 2 to 36, optionally zero-padded. */
const base = lifted(([valueArg, baseArg, lengthArg]) => {
	const value = toNumber(valueArg, 'BASE', 1)
	const radix = toNumber(baseArg, 'BASE', 2)
	const length = lengthArg === undefined ? 0 : toNumber(lengthArg, 'BASE', 3)
	if (isCellError(value)) return value
	if (isCellError(radix)) return radix
	if (isCellError(length)) return length
	const whole = Math.trunc(value)
	const wholeRadix = Math.trunc(radix)
	const wholeLength = Math.trunc(length)
	if (whole < 0 || whole > Number.MAX_SAFE_INTEGER) return invalid('BASE', `parameter 1 value is ${value}. It should be a whole number from 0 to 2^53.`)
	if (wholeRadix < 2 || wholeRadix > 36) return invalid('BASE', `parameter 2 value is ${radix}. Valid values are between 2 and 36 inclusive.`)
	if (wholeLength < 0 || wholeLength > 255) return invalid('BASE', `parameter 3 value is ${length}. Valid values are between 0 and 255 inclusive.`)
	return whole.toString(wholeRadix).toUpperCase().padStart(wholeLength, '0')
})

/** DECIMAL: text in a base from 2 to 36 (any case) as a number. */
const decimal = lifted(([valueArg, baseArg]) => {
	const text = toText(valueArg)
	const radix = toNumber(baseArg, 'DECIMAL', 2)
	if (isCellError(text)) return text
	if (isCellError(radix)) return radix
	const wholeRadix = Math.trunc(radix)
	if (wholeRadix < 2 || wholeRadix > 36) return invalid('DECIMAL', `parameter 2 value is ${radix}. Valid values are between 2 and 36 inclusive.`)
	if (text.length > 255) return err('#VALUE!', 'Function DECIMAL parameter 1 is longer than 255 characters.')
	const digits = text.trim().toUpperCase()
	if (!isDigitsOf(digits, wholeRadix)) return invalid('DECIMAL', `parameter 1 ('${text}') is not a number in base ${wholeRadix}.`)
	let total = 0
	for (const char of digits) total = total * wholeRadix + parseInt(char, 36)
	return finite(total, 'DECIMAL')
})

/** BIN2DEC, BIN2HEX… with their signatures: to-decimal conversions take no `significant_digits`. */
const signedFunctions = (['BIN', 'OCT', 'DEC', 'HEX'] as const).flatMap((from) =>
	(['BIN', 'OCT', 'DEC', 'HEX'] as const)
		.filter((to) => to !== from)
		.map((to) => {
			const name = `${from}2${to}`
			const argument = from === 'DEC' ? 'decimal_number' : `signed_${{ BIN: 'binary', OCT: 'octal', HEX: 'hexadecimal' }[from]}_number`
			const signature = to === 'DEC' ? `${name}(${argument})` : `${name}(${argument}, [significant_digits])`
			const names = { BIN: 'binary', OCT: 'octal', DEC: 'decimal', HEX: 'hexadecimal' }
			return define('Engineering', signature, `Converts a signed ${names[from]} number to ${names[to]}.`, signedConversion(from, to))
		})
)

/** The number base functions. */
export const radixFunctions: FunctionDefinition[] = [
	define('Math', 'BASE(value, base, [min_length])', 'Converts a non-negative whole number to text in a base from 2 to 36.', base),
	define('Math', 'DECIMAL(value, base)', 'Converts text in a base from 2 to 36 to a decimal number.', decimal),
	...signedFunctions
]
