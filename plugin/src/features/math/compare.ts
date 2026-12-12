/*
	──────────────────────────────
	   Equality and order of values
	──────────────────────────────
	Three questions, kept apart because they have different answers:

	- `sameValue`: is it the same value? Structural, for change detection and caches, so a
	  recalculation that changes nothing looks like nothing (bigints by `===`, units as text,
	  expressions by canonical text, matrices element by element).
	- `equalValues` / `compareValues`: what `=` and `<` say. Exact against exact is exact; exact
	  against a float is at 15 digits, as Sheets compares; complex numbers only have `=` and `<>`.
	- `orderValues`: a total order that never fails, for the sort functions, MATCH and SWITCH.
	  Numbers, exact values, dates and quantities rank as numbers; the other rich kinds as their text.

	→ GOTCHA: errors are the caller's to propagate first. Every function here assumes neither side is
	  an error, except `sameValue`, which compares errors too.
*/

import { compareText, err } from '../sheets/engine/values'
import { isCellError, type CellError } from '../sheets/model'
import { complexEquals } from './kinds/complex'
import { dateEquals, zonedDifference } from './kinds/date'
import { compareExact, exactAsFloat, exactEquals, exactToNumber } from './kinds/exact'
import { compareQuantities, orderAmount, quantityEquals, unitsDiffer } from './kinds/quantity'
import { exactText } from './value-text'
import { isRich, type Exact, type Rich, type Scalar } from './value'

/** Whether two floats are the same number, NaN included. */
const sameNumber = (a: number, b: number): boolean => a === b || (Number.isNaN(a) && Number.isNaN(b))

/**
 * Whether two values are the same value, for change detection: plain values by `===` (NaN equals NaN,
 * errors by code and message), rich values kind by kind, arrays element by element.
 */
export function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true
	if (typeof a === 'number' && typeof b === 'number') return sameNumber(a, b)
	if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => sameValue(item, b[i]))
	if (isCellError(a) && isCellError(b)) return a.error === b.error && a.message === b.message
	return isRich(a) && isRich(b) && sameRich(a, b)
}

/** Whether two rich values are the same value. */
function sameRich(a: Rich, b: Rich): boolean {
	switch (a.kind) {
		case 'exact':
			return b.kind === 'exact' && exactEquals(a, b)
		case 'complex':
			return b.kind === 'complex' && complexEquals(a, b)
		case 'quantity':
			return b.kind === 'quantity' && quantityEquals(a, b)
		case 'date':
			return b.kind === 'date' && dateEquals(a, b)
		case 'expression':
			return b.kind === 'expression' && exactText(a) === exactText(b)
		case 'solutions':
			return b.kind === 'solutions' && sameValue(a.items, b.items)
		case 'interval':
			return b.kind === 'interval' && a.loOpen === b.loOpen && a.hiOpen === b.hiOpen && sameValue(a.lo, b.lo) && sameValue(a.hi, b.hi)
	}
}

/*
	──────────────────────────────
	       `=` and `<`
	──────────────────────────────
*/

/** A value that orders as a number: a float, or an exact value kept exact for comparing with another one. */
type Numeric = number | Exact

/**
 * The number a value orders as, for numbers, exact values, dates and dimensionless quantities; null for every
 * other kind (a quantity with a unit included: it only compares with its own unit). A blank is 0.
 */
function numeric(value: Scalar): Numeric | null {
	if (typeof value === 'number') return value
	if (value === null) return 0
	if (!isRich(value)) return null
	if (value.kind === 'exact') return value
	if (value.kind === 'date') return value.serial
	if (value.kind === 'quantity' && value.unit === '') return value.value
	return null
}

/** Two numerics in order: exact against exact exactly, anything else as floats at 15 significant digits, as Sheets compares. */
function compareNumeric(a: Numeric, b: Numeric): number {
	if (typeof a !== 'number' && typeof b !== 'number') return compareExact(a, b)
	const x = typeof a === 'number' ? a : exactToNumber(a)
	const y = typeof b === 'number' ? b : exactToNumber(b)
	if (x === y) return 0
	const left = Number(x.toPrecision(15))
	const right = Number(y.toPrecision(15))
	return left === right ? 0 : left < right ? -1 : 1
}

/** Whether a value is a complex number. */
const isComplex = (value: Scalar): boolean => isRich(value) && value.kind === 'complex'

/**
 * What `=` says about two values when at least one is rich: equal numbers, equal complex numbers (a real
 * number equals a complex one whose imaginary part is 0), the same quantity in the same unit, the same
 * expression tree. Values of unrelated kinds are simply not equal, as number and text are in Sheets.
 * @returns the answer, or the pending-conversion error for quantities in two units
 */
export function equalValues(a: Scalar, b: Scalar): boolean | CellError {
	const zoned = zonedOrder(a, b)
	if (zoned !== undefined) return typeof zoned === 'number' ? zoned === 0 : zoned
	const left = numeric(a)
	const right = numeric(b)
	if (left !== null && right !== null) return compareNumeric(left, right) === 0

	if (isRich(a) && isRich(b) && a.kind === 'quantity' && b.kind === 'quantity') {
		const order = compareQuantities(a, b)
		return typeof order === 'number' ? order === 0 : order
	}
	if (isComplex(a) || isComplex(b)) {
		const x = asComplexParts(a)
		const y = asComplexParts(b)
		return x !== null && y !== null && compareNumeric(x.re, y.re) === 0 && compareNumeric(x.im, y.im) === 0
	}
	if (isRich(a) && isRich(b) && a.kind === b.kind) return sameValue(a, b)
	return false
}

/** A value as a complex number's two parts, for `=`: complex numbers and anything that orders as a number. */
function asComplexParts(value: Scalar): { re: number; im: number } | null {
	if (isRich(value) && value.kind === 'complex') return value
	const number = numeric(value)
	return number === null ? null : { re: typeof number === 'number' ? number : exactToNumber(number), im: 0 }
}

/** Sheets' type rank for values of different kinds: numbers, then text, then booleans. */
function typeRank(value: Scalar): number {
	if (numeric(value) !== null || (isRich(value) && value.kind === 'quantity')) return 0
	if (typeof value === 'boolean') return 2
	return 1
}

/**
 * What `<`, `>`, `<=` and `>=` see when at least one value is rich: negative, 0 or positive.
 * @returns the order, or `#VALUE!` for kinds without one: complex numbers, expressions, lists of
 *   solutions and intervals; quantities in two units wait for unit conversion
 */
export function compareValues(a: Scalar, b: Scalar): number | CellError {
	for (const value of [a, b]) {
		if (!isRich(value) || value.kind === 'exact' || value.kind === 'date' || value.kind === 'quantity') continue
		return err('#VALUE!', value.kind === 'complex' ? 'Complex numbers have no order: only = and <> compare them.' : `${kindName[value.kind]} have no order: only = and <> compare them.`)
	}
	const zoned = zonedOrder(a, b)
	if (zoned !== undefined) return zoned
	const left = numeric(a)
	const right = numeric(b)
	if (left !== null && right !== null) return compareNumeric(left, right)

	const quantityA = isRich(a) && a.kind === 'quantity' ? a : null
	const quantityB = isRich(b) && b.kind === 'quantity' ? b : null
	if (quantityA && quantityB) return compareQuantities(quantityA, quantityB)
	// A quantity with a unit against a plain number: which is larger depends on the number's unit.
	const lone = quantityA ?? quantityB
	if (lone && (left !== null || right !== null)) return unitsDiffer(lone.unit, '')
	return typeRank(a) - typeRank(b)
}

/**
 * The order of two dates when either has a time zone (`15:00 CET`): by the moments they mean (`kinds/date.ts`
 * `zonedDifference`), so `17:00 CET` and `08:00 PST` are equal. Undefined when they aren't two dates or neither
 * has a zone, for the other rules to answer.
 * @returns -1, 0 or 1; #VALUE! when only one has a zone, as a date with none is in the device's own clock and
 *   the answer would differ from device to device
 *
 * → NOTE: the total order (`orderValues`, for sorting) still reads their serials, the wall clocks: it may not fail.
 */
function zonedOrder(a: Scalar, b: Scalar): number | CellError | undefined {
	if (!isRich(a) || !isRich(b) || a.kind !== 'date' || b.kind !== 'date' || (a.zone === undefined && b.zone === undefined)) return undefined
	const apart = zonedDifference(a, b, Date.now())
	if (apart === null) return err('#VALUE!', 'Only times that both have a time zone compare: write the zone of each, as in 17:00 CET < 10:00 EST.')
	return Math.sign(apart)
}

/** The plural name of each rich kind that has no order, for messages. */
const kindName: Record<string, string> = { expression: 'Expressions', solutions: 'Lists of solutions', interval: 'Intervals' }

/*
	──────────────────────────────
	        A total order
	──────────────────────────────
*/

/** How `orderValues` writes rich values to compare them as text: their exact text. */
const textOf = (value: Scalar): string => (typeof value === 'string' ? value : isRich(value) ? exactText(value) : '')

/**
 * A total order over values with at least one rich, for the sort functions, MATCH and SWITCH: numbers,
 * exact values, dates and quantities (by amount) as numbers; complex numbers, expressions, solutions and
 * intervals as their exact text; then booleans and errors. Never an error. A blank is 0.
 */
export function orderValues(a: Scalar, b: Scalar): number {
	const rankDiff = totalRank(a) - totalRank(b)
	if (rankDiff !== 0) return rankDiff
	const left = orderNumber(a)
	const right = orderNumber(b)
	// Equal amounts in different units are different values (MATCH must not find `5000 m` for `5 km`).
	if (left !== null && right !== null) return compareNumeric(left, right) || compareText(unitOf(a), unitOf(b))
	if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
	return compareText(textOf(a), textOf(b))
}

/** A quantity's unit, `''` for any other value. */
const unitOf = (value: Scalar): string => (isRich(value) && value.kind === 'quantity' ? value.unit : '')

/**
 * The rank of a value in the total order: numbers 0 (exact values, dates and quantities included; a blank too),
 * text 1 (complex numbers, expressions, solutions and intervals included), booleans 2, errors 3. Lookups only
 * compare values of one rank (`lookup.ts` `sameKind`), so MATCH finds an exact 1/2 for 0.5.
 */
export function totalRank(value: Scalar): number {
	if (orderNumber(value) !== null) return 0
	if (typeof value === 'boolean') return 2
	if (isCellError(value)) return 3
	return 1
}

/**
 * What UNIQUE and COUNTUNIQUE tell values apart by, as a JSON-able value: plain values by their type and value
 * (text keeps its case), errors by code. A rich value that is exactly a float, a date and a unitless quantity
 * count as that number (an exact 1/2 is 0.5, as `=` says); other exact values by their exact text (2^100 and
 * 2^100 + 1 differ); quantities with a unit by amount and unit; the text-ranked kinds as their exact text.
 */
export function identityOf(value: Scalar): unknown {
	if (isCellError(value)) return { error: value.error }
	if (!isRich(value)) return [typeof value, value]
	switch (value.kind) {
		case 'exact': {
			const float = exactAsFloat(value)
			return float === null ? ['exact', exactText(value)] : ['number', float]
		}
		case 'date':
			return ['number', value.serial]
		case 'quantity':
			return value.unit === '' ? ['number', value.value] : ['quantity', value.value, value.unit]
		default:
			return ['string', exactText(value)]
	}
}

/**
 * The number a value orders as in the total order, quantities by their amount in base units (so `600 m` sorts
 * before `5 km`); null for the text-ranked kinds.
 */
function orderNumber(value: Scalar): Numeric | null {
	if (isRich(value) && value.kind === 'quantity') return orderAmount(value)
	return numeric(value)
}
