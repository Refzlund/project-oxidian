/*
	──────────────────────────────
	        Rich values
	──────────────────────────────
	The kinds of value beyond Sheets' number, text, boolean, blank and error: exact fractions and big
	integers, complex numbers, quantities with a unit, dates, symbolic expressions, lists of solutions
	and intervals. Notes and cells hold the same union (`CellValue` in `sheets/model.ts`), so a value
	means the same thing in both. Matrices are not a kind: they stay Sheets' `Scalar[][]`, and their
	elements may be rich.

	→ KEY: every rich value carries the `richMark` symbol. A YAML property or a JSON object shaped like
	  one is NOT one, so text a user typed can never pass for a computed value.
	→ GOTCHA: structured clone (a worker message) drops symbol keys. Run `revive` on everything that
	  comes back from a worker, and on nothing else.
	→ NOTE: this module and everything under `math/` imports no third-party library; the libraries
	  live behind adapters in `math/engines/`.
*/

import type { CellValue } from '../sheets/model'
import type { SymNode } from './symbolic/node'

/** The mark every rich value carries; `Symbol.for` so a value made by another copy of the module still counts. */
export const richMark: unique symbol = Symbol.for('oxidian.value')

/** One value in a cell, a note answer or an array: plain (number, text, boolean, blank, error) or rich. */
export type Scalar = CellValue

/** A value as maths sees it: one scalar, or a matrix (row-major, never empty). */
export type MathValue = Scalar | Scalar[][]

/** What every rich value has: the mark that tells it from a look-alike object. */
interface Marked {
	/** Always true; a structured clone loses it, which `revive` restores. */
	readonly [richMark]: true
}

/** An exact rational number; a big integer is one with `den` 1. Always reduced, with `den` > 0. */
export interface Exact extends Marked {
	readonly kind: 'exact'
	/** The numerator, carrying the sign. */
	readonly num: bigint
	/** The denominator, positive and coprime with `num`. */
	readonly den: bigint
}

/** A complex number `re + im·i`, in floating point. */
export interface Complex extends Marked {
	readonly kind: 'complex'
	/** The real part. */
	readonly re: number
	/** The imaginary part. */
	readonly im: number
}

/** A number with a unit, as `5 km`. */
export interface Quantity extends Marked {
	readonly kind: 'quantity'
	/** The amount, in `unit`. */
	readonly value: number
	/** The unit's canonical text (`km`, `m/s^2`, `°C`); `''` is dimensionless. */
	readonly unit: string
}

/** A date, a time of day or both, as a Sheets serial number (days since 1899-12-30, time as the fraction). */
export interface DateValue extends Marked {
	readonly kind: 'date'
	/** The serial number (`engine/dates.ts`). */
	readonly serial: number
	/** Which parts the value means, so it shows as it was meant: `2026-12-24`, `13:30` or both. */
	readonly part: 'date' | 'time' | 'datetime'
	/**
	 * The time zone its clock is in, as written (`CET`, `Europe/Copenhagen`, `UTC+2`: `math/units/time-zones.ts`);
	 * absent for a date or time with no zone, which is every one but those a note writes with a zone.
	 */
	readonly zone?: string
}

/** A symbolic expression in unknowns such as `$x`: a plain tree, never a library's object. */
export interface Expression extends Marked {
	readonly kind: 'expression'
	/** The expression's tree. */
	readonly node: SymNode
}

/** The answers of an equation (`-7, 7`), in order. */
export interface Solutions extends Marked {
	readonly kind: 'solutions'
	/** Each solution; may be empty (no solution) and may hold rich values. */
	readonly items: readonly Scalar[]
}

/** The values between two ends, each end included unless it is open. */
export interface Interval extends Marked {
	readonly kind: 'interval'
	/** The lower end. */
	readonly lo: Scalar
	/** The upper end. */
	readonly hi: Scalar
	/** Whether `lo` itself is left out. */
	readonly loOpen: boolean
	/** Whether `hi` itself is left out. */
	readonly hiOpen: boolean
}

/** Every rich kind. */
export type Rich = Exact | Complex | Quantity | DateValue | Expression | Solutions | Interval

/** The name of a rich kind. */
export type RichKind = Rich['kind']

/** Every rich kind's name, in the order the tests and docs list them. */
export const richKinds: readonly RichKind[] = ['exact', 'complex', 'quantity', 'date', 'expression', 'solutions', 'interval']

/** Whether a value is a rich value: an object carrying the mark, not merely shaped like one. */
export function isRich(value: unknown): value is Rich {
	return typeof value === 'object' && value !== null && (value as Partial<Marked>)[richMark] === true
}

/** Whether either of two values is rich, so an operator must hand them to `math/arithmetic.ts`. */
export const eitherRich = (a: unknown, b: unknown): boolean => isRich(a) || isRich(b)

/*
	──────────────────────────────
	        Constructors
	──────────────────────────────
	The only way to make a rich value. Each one checks what the type can't say (a reduced fraction, a
	non-zero denominator), so a malformed value is a bug caught where it was made.
*/

/** Greatest common divisor of two bigints, always ≥ 0. */
export function gcd(a: bigint, b: bigint): bigint {
	let x = a < 0n ? -a : a
	let y = b < 0n ? -b : b
	while (y !== 0n) [x, y] = [y, x % y]
	return x
}

/**
 * An exact rational, reduced and with a positive denominator.
 * @param num - the numerator
 * @param den - the denominator; 1n (the default) makes a big integer
 * @throws RangeError when `den` is 0n: dividing by zero is the caller's error to report, not a value
 * @example exact(2n, -4n) // -1/2
 */
export function exact(num: bigint, den = 1n): Exact {
	if (den === 0n) throw new RangeError('An exact fraction cannot have a zero denominator')
	const divisor = gcd(num, den)
	const sign = den < 0n ? -1n : 1n
	return { [richMark]: true, kind: 'exact', num: (sign * num) / divisor, den: (sign * den) / divisor }
}

/** A complex number. */
export function complex(re: number, im: number): Complex {
	return { [richMark]: true, kind: 'complex', re, im }
}

/** A quantity; `unit` is canonical unit text (`km`), `''` for a dimensionless amount. */
export function quantity(value: number, unit: string): Quantity {
	return { [richMark]: true, kind: 'quantity', value, unit }
}

/**
 * A date, time or date-time from its Sheets serial number.
 * @param zone - its time zone as written, when it has one; with none the value has no `zone` key at all, so a
 *   zoneless date is the same object it always was
 */
export function dateValue(serial: number, part: DateValue['part'], zone?: string): DateValue {
	return zone === undefined ? { [richMark]: true, kind: 'date', serial, part } : { [richMark]: true, kind: 'date', serial, part, zone }
}

/** A symbolic expression from its tree. */
export function expression(node: SymNode): Expression {
	return { [richMark]: true, kind: 'expression', node }
}

/** A list of solutions. */
export function solutions(items: readonly Scalar[]): Solutions {
	return { [richMark]: true, kind: 'solutions', items }
}

/** An interval; both ends are included unless marked open. */
export function interval(lo: Scalar, hi: Scalar, loOpen = false, hiOpen = false): Interval {
	return { [richMark]: true, kind: 'interval', lo, hi, loOpen, hiOpen }
}

/*
	──────────────────────────────
	          Reviving
	──────────────────────────────
	A worker answers through structured clone, which keeps a rich value's fields but drops its mark.
	`revive` puts the mark back on every object that has a rich kind's exact shape.

	→ GOTCHA: never revive frontmatter or anything a person typed: that is precisely what the mark
	  keeps out. Saved values are read back through `readExact` instead.
*/

/**
 * A value from a worker message with its rich values marked again, recursing into matrices, lists of
 * solutions, interval ends and expression leaves. Other values come back as they are.
 * @param value - a value that was structured-cloned from a rich value or a matrix of them
 * @returns the same value with every rich-shaped object re-made through its constructor
 */
export function revive(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(revive)
	if (typeof value !== 'object' || value === null || isRich(value)) return value
	const shape = value as Record<string, unknown>
	switch (shape.kind) {
		case 'exact':
			return typeof shape.num === 'bigint' && typeof shape.den === 'bigint' && shape.den !== 0n ? exact(shape.num, shape.den) : value
		case 'complex':
			return typeof shape.re === 'number' && typeof shape.im === 'number' ? complex(shape.re, shape.im) : value
		case 'quantity':
			return typeof shape.value === 'number' && typeof shape.unit === 'string' ? quantity(shape.value, shape.unit) : value
		case 'date':
			return typeof shape.serial === 'number' && isDatePart(shape.part)
				? dateValue(shape.serial, shape.part, typeof shape.zone === 'string' ? shape.zone : undefined)
				: value
		case 'expression':
			return typeof shape.node === 'object' && shape.node !== null ? expression(reviveNode(shape.node as SymNode)) : value
		case 'solutions':
			return Array.isArray(shape.items) ? solutions(shape.items.map((item) => revive(item) as Scalar)) : value
		case 'interval':
			return typeof shape.loOpen === 'boolean' && typeof shape.hiOpen === 'boolean'
				? interval(revive(shape.lo) as Scalar, revive(shape.hi) as Scalar, shape.loOpen, shape.hiOpen)
				: value
		default:
			return value
	}
}

/** Whether a value names one of a date's parts. */
const isDatePart = (part: unknown): part is DateValue['part'] => part === 'date' || part === 'time' || part === 'datetime'

/** An expression tree with the values at its leaves revived (a tree a job is sent arrives with their marks dropped). */
export function reviveNode(node: SymNode): SymNode {
	switch (node.type) {
		case 'value':
			return { type: 'value', value: revive(node.value) as Scalar }
		case 'symbol':
			return node
		case 'unary':
			return { type: 'unary', op: node.op, operand: reviveNode(node.operand) }
		case 'binary':
			return { type: 'binary', op: node.op, left: reviveNode(node.left), right: reviveNode(node.right) }
		case 'call':
			return { type: 'call', name: node.name, args: node.args.map(reviveNode) }
		default:
			// A node type this copy doesn't know means the worker and the main thread disagree on the tree: a bug.
			throw new Error(`Can't revive an expression node of type ${String((node as { type?: unknown }).type)}`)
	}
}
