/*
	──────────────────────────────
	        Math functions
	──────────────────────────────
	Sums, products and rounding. Rounding removes binary noise first, so ROUND(2.675, 2) is 2.68
	as in Sheets, not 2.67 as plain floating point would give.
*/

import { isCellError } from '../../model'
import { err, rangeNumber, toMatrix, type Scalar, type Value } from '../values'
import { collectNumbers, failed, numeric } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** How a rounding function moves a value that sits between two steps. */
type RoundingMode = 'nearest' | 'up' | 'down'

/**
 * Rounds to `places` decimals (negative: to tens, hundreds…). `nearest` rounds halves away from
 * zero, `up` away from zero, `down` toward zero.
 */
export function roundTo(value: number, places: number, mode: RoundingMode): number {
	const digits = Math.trunc(places)
	const factor = 10 ** Math.abs(digits)
	const scaled = digits >= 0 ? Math.abs(value) * factor : Math.abs(value) / factor
	const clean = Number(scaled.toPrecision(15))
	const step = mode === 'nearest' ? Math.round(clean) : mode === 'up' ? Math.ceil(clean) : Math.floor(clean)
	const magnitude = digits >= 0 ? step / factor : step * factor
	return value < 0 && magnitude !== 0 ? -magnitude : magnitude
}

/** A quotient without binary noise, so 0.3 / 0.1 counts as exactly 3 steps. */
const cleanQuotient = (a: number, b: number) => Number((a / b).toPrecision(15))

/** A product without binary noise (3 × 0.1 is 0.3). */
const cleanProduct = (a: number, b: number) => Number((a * b).toPrecision(15))

/** CEILING: up to a multiple of `factor`; a negative value with a negative factor rounds away from zero. */
function ceiling(value: number, factor: number): Scalar {
	if (factor === 0) return 0
	if (value > 0 && factor < 0) return err('#NUM!', 'CEILING parameter 2 must be positive when parameter 1 is positive.')
	if (value < 0 && factor < 0) return -cleanProduct(Math.ceil(cleanQuotient(-value, -factor)), -factor)
	return cleanProduct(Math.ceil(cleanQuotient(value, factor)), factor)
}

/** FLOOR: down to a multiple of `factor`; a negative value with a negative factor rounds toward zero. */
function floor(value: number, factor: number): Scalar {
	if (factor === 0) return err('#DIV/0!', 'Function FLOOR parameter 2 cannot be zero.')
	if (value > 0 && factor < 0) return err('#NUM!', 'FLOOR parameter 2 must be positive when parameter 1 is positive.')
	if (value < 0 && factor < 0) return -cleanProduct(Math.floor(cleanQuotient(-value, -factor)), -factor)
	return cleanProduct(Math.floor(cleanQuotient(value, factor)), factor)
}

/** SUMPRODUCT: multiplies same-sized arrays cell by cell and adds the products; text and blanks count as 0. */
function sumProduct(args: Value[]): Value {
	const matrices = args.map(toMatrix)
	const rows = matrices[0].length
	const cols = matrices[0][0].length
	for (const matrix of matrices) {
		if (matrix.length !== rows || matrix[0].length !== cols) {
			return err('#VALUE!', `SUMPRODUCT has mismatched range sizes. Expected row count: ${rows}. column count: ${cols}. Actual row count: ${matrix.length}, column count: ${matrix[0].length}.`)
		}
	}
	let total = 0
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			let product = 1
			for (const matrix of matrices) {
				const value = matrix[r][c]
				if (isCellError(value)) return value
				product *= rangeNumber(value) ?? (typeof value === 'boolean' ? Number(value) : 0)
			}
			total += product
		}
	}
	return total
}

/** Adds numbers. */
const sum = (numbers: number[]) => numbers.reduce((total, n) => total + n, 0)

/** The greatest common divisor of two whole numbers (Euclid). */
const gcdOf = (a: number, b: number): number => (b === 0 ? a : gcdOf(b, a % b))

/**
 * GCD / LCM: over every number of the arguments, each cut to a whole number; a negative one is
 * `#NUM!`.
 */
function divisors(name: 'GCD' | 'LCM') {
	return (args: Value[]): Value => {
		const numbers = collectNumbers(args, name)
		if (failed(numbers)) return numbers
		const whole = numbers.map(Math.trunc)
		if (whole.some((n) => n < 0)) return err('#NUM!', `Function ${name} parameter values should be positive or zero.`)
		if (name === 'GCD') return whole.reduce(gcdOf, 0)
		return whole.reduce((total, n) => (total === 0 || n === 0 ? 0 : (total / gcdOf(total, n)) * n), 1)
	}
}

/** MROUND: to the nearest multiple of `factor`, halves away from zero; signs must agree. */
function mround(value: number, factor: number): Scalar {
	if (value === 0 || factor === 0) return 0
	if (Math.sign(value) !== Math.sign(factor)) return err('#NUM!', 'Parameters of MROUND must have same signs (both positive or both negative).')
	return cleanProduct(roundTo(cleanQuotient(value, factor), 0, 'nearest'), factor)
}

/**
 * EVEN / ODD: away from zero to the next even or odd integer (ODD(0) is 1).
 * @param parity - 0 for even, 1 for odd
 */
function toParity(value: number, parity: 0 | 1): number {
	const sign = value < 0 ? -1 : 1
	let whole = Math.ceil(Number(Math.abs(value).toPrecision(15)))
	if (whole % 2 !== parity) whole++
	return sign * whole
}

/** FACT: n! for n cut to a whole number; negative n is `#NUM!` (too large becomes `#NUM!` through `numeric`). */
function factorial(value: number): Scalar {
	const n = Math.trunc(value)
	if (n < 0) return err('#NUM!', `Function FACT parameter 1 value is ${value}. It should be greater than or equal to 0.`)
	let product = 1
	for (let i = 2; i <= n && Number.isFinite(product); i++) product *= i
	return product
}

/** COMBIN: the ways to choose k of n items (both cut to whole numbers). */
function combinations(total: number, chosen: number): Scalar {
	const n = Math.trunc(total)
	const k = Math.trunc(chosen)
	if (n < 0 || k < 0 || k > n) return err('#NUM!', `Function COMBIN parameter 2 value is ${chosen}. It should be between 0 and ${n}.`)
	let result = 1
	for (let i = 1; i <= Math.min(k, n - k); i++) result = (result * (n - Math.min(k, n - k) + i)) / i
	return Math.round(result)
}

/** The math functions. */
export const mathFunctions: FunctionDefinition[] = [
	define('Math', 'SUM(value1, [value2, …])', 'Returns the sum of a series of numbers and/or cells.', (args) => {
		const numbers = collectNumbers(args, 'SUM')
		return failed(numbers) ? numbers : sum(numbers)
	}),
	define('Math', 'PRODUCT(factor1, [factor2, …])', 'Returns the result of multiplying a series of numbers together.', (args) => {
		const numbers = collectNumbers(args, 'PRODUCT')
		if (failed(numbers)) return numbers
		return numbers.length === 0 ? 0 : numbers.reduce((total, n) => total * n, 1)
	}),
	define('Math', 'SUMPRODUCT(array1, [array2, …])', 'Multiplies same-sized arrays cell by cell and returns the sum of the products.', sumProduct),
	define('Math', 'ROUND(value, [places])', 'Rounds a number to a number of decimal places, halves away from zero.', numeric('ROUND', (value, places = 0) => roundTo(value, places, 'nearest'))),
	define('Math', 'ROUNDUP(value, [places])', 'Rounds a number away from zero to a number of decimal places.', numeric('ROUNDUP', (value, places = 0) => roundTo(value, places, 'up'))),
	define('Math', 'ROUNDDOWN(value, [places])', 'Rounds a number toward zero to a number of decimal places.', numeric('ROUNDDOWN', (value, places = 0) => roundTo(value, places, 'down'))),
	define('Math', 'INT(value)', 'Rounds a number down to the nearest integer.', numeric('INT', (value) => Math.floor(value))),
	define('Math', 'TRUNC(value, [places])', 'Cuts a number off after a number of decimal places, without rounding.', numeric('TRUNC', (value, places = 0) => roundTo(value, places, 'down'))),
	define('Math', 'MOD(dividend, divisor)', 'Returns the remainder of a division, with the sign of the divisor.', numeric('MOD', (dividend, divisor) => {
		if (divisor === 0) return err('#DIV/0!', 'Function MOD parameter 2 cannot be zero.')
		const remainder = dividend - divisor * Math.floor(cleanQuotient(dividend, divisor))
		return Number(remainder.toPrecision(15))
	})),
	define('Math', 'ABS(value)', 'Returns the absolute value of a number.', numeric('ABS', Math.abs)),
	define('Math', 'POWER(base, exponent)', 'Returns a number raised to a power.', numeric('POWER', (base, exponent) => {
		if (base === 0 && exponent < 0) return err('#DIV/0!', 'Function POWER parameter 1 cannot be zero when parameter 2 is negative.')
		return base ** exponent
	})),
	define('Math', 'SQRT(value)', 'Returns the positive square root of a number.', numeric('SQRT', (value) =>
		value < 0 ? err('#NUM!', `Function SQRT parameter 1 value is negative. It should be positive or zero.`) : Math.sqrt(value)
	)),
	define('Math', 'EXP(exponent)', 'Returns e raised to a power.', numeric('EXP', Math.exp)),
	define('Math', 'LN(value)', 'Returns the natural logarithm of a number.', numeric('LN', (value) =>
		value <= 0 ? err('#NUM!', 'Function LN parameter 1 value should be positive.') : Math.log(value)
	)),
	define('Math', 'LOG(value, [base])', 'Returns the logarithm of a number in a base (10 when left out).', numeric('LOG', (value, base = 10) => {
		if (value <= 0) return err('#NUM!', 'Function LOG parameter 1 value should be positive.')
		if (base <= 0) return err('#NUM!', 'Function LOG parameter 2 value should be positive.')
		if (base === 1) return err('#DIV/0!', 'Function LOG parameter 2 cannot be 1.')
		return Number((Math.log(value) / Math.log(base)).toPrecision(15))
	})),
	define('Math', 'LOG10(value)', 'Returns the base-10 logarithm of a number.', numeric('LOG10', (value) =>
		value <= 0 ? err('#NUM!', 'Function LOG10 parameter 1 value should be positive.') : Math.log10(value)
	)),
	define('Math', 'PI()', 'Returns pi to 15 significant digits.', () => Math.PI),
	define('Math', 'RAND()', 'Returns a random number from 0 up to (but not including) 1.', (_args, ctx) => ctx.random(), { volatile: true }),
	define('Math', 'RANDBETWEEN(low, high)', 'Returns a random integer between two values, inclusive.', (args, ctx) =>
		numeric('RANDBETWEEN', (low, high) => {
			const lo = Math.ceil(low)
			const hi = Math.floor(high)
			if (lo > hi) return err('#NUM!', `Function RANDBETWEEN parameter 2 value ${high} should be greater than or equal to ${low}.`)
			return lo + Math.floor(ctx.random() * (hi - lo + 1))
		})(args),
		{ volatile: true }
	),
	define('Math', 'CEILING(value, [factor])', 'Rounds a number up to the nearest multiple of a factor (1 when left out).', numeric('CEILING', (value, factor = 1) => ceiling(value, factor))),
	define('Math', 'FLOOR(value, [factor])', 'Rounds a number down to the nearest multiple of a factor (1 when left out).', numeric('FLOOR', (value, factor = 1) => floor(value, factor))),
	define('Math', 'SIGN(value)', 'Returns -1 for a negative number, 1 for a positive one and 0 for zero.', numeric('SIGN', (value) => Math.sign(value))),
	// `+ 0` turns the -0 of QUOTIENT(-1, 2) into 0.
	define('Math', 'QUOTIENT(dividend, divisor)', 'Returns the whole-number part of a division, cutting off the remainder.', numeric('QUOTIENT', (dividend, divisor) =>
		divisor === 0 ? err('#DIV/0!', 'Function QUOTIENT parameter 2 cannot be zero.') : Math.trunc(cleanQuotient(dividend, divisor)) + 0
	)),
	define('Math', 'GCD(value1, [value2, …])', 'Returns the greatest common divisor of whole numbers.', divisors('GCD')),
	define('Math', 'LCM(value1, [value2, …])', 'Returns the least common multiple of whole numbers.', divisors('LCM')),
	define('Math', 'FACT(value)', 'Returns the factorial of a number.', numeric('FACT', factorial)),
	define('Math', 'COMBIN(n, k)', 'Returns the number of ways to choose k items from n, ignoring order.', numeric('COMBIN', combinations)),
	define('Math', 'MROUND(value, factor)', 'Rounds a number to the nearest multiple of a factor, halves away from zero.', numeric('MROUND', mround)),
	define('Math', 'EVEN(value)', 'Rounds a number away from zero to the next even integer.', numeric('EVEN', (value) => toParity(value, 0))),
	define('Math', 'ODD(value)', 'Rounds a number away from zero to the next odd integer.', numeric('ODD', (value) => toParity(value, 1))),
	define('Math', 'ISEVEN(value)', 'Returns TRUE when a number, cut to a whole number, is even.', numeric('ISEVEN', (value) => Math.trunc(value) % 2 === 0)),
	define('Math', 'ISODD(value)', 'Returns TRUE when a number, cut to a whole number, is odd.', numeric('ISODD', (value) => Math.trunc(value) % 2 !== 0))
]

