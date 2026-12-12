/*
	──────────────────────────────
	   The numbers a matrix holds
	──────────────────────────────
	Linear algebra works the same way over plain numbers, exact fractions and complex numbers; only the
	arithmetic differs. A `Field` is that arithmetic, so elimination, determinants and products are written
	once (`elimination.ts`) and answer exactly for a matrix of exact values and in complex numbers for one
	holding a complex value.

	Which field a matrix gets follows the operators' rule (`math/arithmetic.ts`): a complex element makes it
	complex; else an exact element makes it exact, as long as every other element is exact or a whole
	number; anything else is plain numbers.

	→ KEY: a matrix of plain numbers stays plain numbers, even when every one is whole: answers are decimals
	  by default (Math Q5), and exact ones come from EXACTLY or exact values. `EXACTLY(DET({1, 2; 3, 4}))`
	  is exact because EXACTLY makes the literals exact.
	→ NOTE: a complex answer stays complex when its imaginary part comes out 0, as everywhere
	  (`kinds/complex.ts`), so its kind never depends on rounding.
*/

import { err } from '../../sheets/engine/values'
import { isCellError, type CellError } from '../../sheets/model'
import { richToNumber } from '../coerce'
import { exactFromInteger, exactToNumber } from '../kinds/exact'
import { complex, exact, isRich, type Complex, type Exact, type Scalar } from '../value'

/** The kinds of number a matrix is worked out in. */
export type FieldKind = 'real' | 'exact' | 'complex'

/** One element as linear algebra reads it, before a field is chosen: a number, an exact value or a complex one. */
export type Entry = number | Exact | Complex

/**
 * The arithmetic of one kind of number, for algorithms written once for all of them.
 * @typeParam T - how the field holds one number: a float, an exact value or a complex value
 */
export interface Field<T> {
	/** Which kind of number this is. */
	readonly kind: FieldKind
	/** 0 and 1 in the field's own form. */
	readonly zero: T
	readonly one: T
	/** a + b, a − b, a · b and −a, exactly or rounded as the field is. */
	add(a: T, b: T): T
	sub(a: T, b: T): T
	mul(a: T, b: T): T
	/** `a / b`; the caller makes sure `b` isn't zero. */
	div(a: T, b: T): T
	neg(a: T): T
	/** The complex conjugate (the number itself in the other fields). */
	conj(a: T): T
	/** The magnitude |a| as a float: what pivoting compares and tolerances measure. */
	size(a: T): number
	/** Whether a number is exactly zero. */
	isZero(a: T): boolean
	/**
	 * Whether a pivot counts as zero next to the scales of its row and column: exactly zero for exact
	 * values; for floats, negligible (rounding left by elimination doesn't count as a value).
	 * @param rowScale - the largest magnitude in the pivot's original row
	 * @param columnScale - the largest magnitude in the pivot's original column
	 */
	negligible(pivot: T, rowScale: number, columnScale: number): boolean
	/** An element read into this field. */
	from(entry: Entry): T
	/** A number as an answer: a float must be finite (else `#NUM!`); `-0` is 0. */
	scalar(a: T): Scalar
}

/**
 * How small a float pivot may be, next to its row and column, before the matrix counts as singular. The
 * same threshold Sheets' MDETERM and MINVERSE use here (`sheets/engine/functions/matrix.ts`), so `{1, 1E13; 0, 1}`
 * isn't mistaken for singular.
 */
const negligibleRatio = 1e-13

/** The error for an answer that isn't a finite number. */
const notFinite = (): CellError => err('#NUM!', 'The answer is not a real, finite number.')

/** Plain floating-point numbers. */
export const realField: Field<number> = {
	kind: 'real',
	zero: 0,
	one: 1,
	add: (a, b) => a + b,
	sub: (a, b) => a - b,
	mul: (a, b) => a * b,
	div: (a, b) => a / b,
	neg: (a) => -a,
	conj: (a) => a,
	size: Math.abs,
	isZero: (a) => a === 0,
	negligible: (pivot, rowScale, columnScale) => Math.abs(pivot) <= Math.min(rowScale, columnScale) * negligibleRatio,
	from: (entry) => (typeof entry === 'number' ? entry : entry.kind === 'exact' ? exactToNumber(entry) : entry.re),
	scalar: (a) => (Number.isFinite(a) ? a + 0 : notFinite())
}

/** Exact fractions and big integers: no rounding, so a pivot is zero only when it is 0. */
export const exactField: Field<Exact> = {
	kind: 'exact',
	zero: exact(0n),
	one: exact(1n),
	add: (a, b) => exact(a.num * b.den + b.num * a.den, a.den * b.den),
	sub: (a, b) => exact(a.num * b.den - b.num * a.den, a.den * b.den),
	mul: (a, b) => exact(a.num * b.num, a.den * b.den),
	div: (a, b) => exact(a.num * b.den, a.den * b.num),
	neg: (a) => exact(-a.num, a.den),
	conj: (a) => a,
	size: (a) => Math.abs(exactToNumber(a)),
	isZero: (a) => a.num === 0n,
	negligible: (pivot) => pivot.num === 0n,
	// Only exact values and whole numbers reach an exact field (`fieldFor`).
	from: (entry) => (typeof entry === 'number' ? (exactFromInteger(entry) as Exact) : (entry as Exact)),
	scalar: (a) => a
}

/** Complex numbers in floating point. */
export const complexField: Field<Complex> = {
	kind: 'complex',
	zero: complex(0, 0),
	one: complex(1, 0),
	add: (a, b) => complex(a.re + b.re, a.im + b.im),
	sub: (a, b) => complex(a.re - b.re, a.im - b.im),
	mul: (a, b) => complex(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re),
	div: (a, b) => {
		// Smith's method: no overflow from squaring b's parts.
		if (Math.abs(b.re) >= Math.abs(b.im)) {
			const ratio = b.im / b.re
			const scale = b.re + b.im * ratio
			return complex((a.re + a.im * ratio) / scale, (a.im - a.re * ratio) / scale)
		}
		const ratio = b.re / b.im
		const scale = b.re * ratio + b.im
		return complex((a.re * ratio + a.im) / scale, (a.im * ratio - a.re) / scale)
	},
	neg: (a) => complex(-a.re, -a.im),
	conj: (a) => complex(a.re, -a.im),
	size: (a) => Math.hypot(a.re, a.im),
	isZero: (a) => a.re === 0 && a.im === 0,
	negligible: (pivot, rowScale, columnScale) => Math.hypot(pivot.re, pivot.im) <= Math.min(rowScale, columnScale) * negligibleRatio,
	from: (entry) => (typeof entry === 'number' ? complex(entry, 0) : entry.kind === 'complex' ? entry : complex(exactToNumber(entry), 0)),
	scalar: (a) => (Number.isFinite(a.re) && Number.isFinite(a.im) ? complex(a.re + 0, a.im + 0) : notFinite())
}

/** A matrix of entries, row-major, every row the same length and never empty. */
export type Entries = Entry[][]

/**
 * The field a calculation over these matrices is worked out in (the rule in this file's header).
 * @param matrices - every matrix the calculation reads, so two operands share one field
 */
export function fieldFor(matrices: readonly Entries[]): Field<number> | Field<Exact> | Field<Complex> {
	let anyExact = false
	let allExactable = true
	for (const matrix of matrices) {
		for (const row of matrix) {
			for (const entry of row) {
				if (typeof entry === 'number') {
					if (allExactable && exactFromInteger(entry) === null) allExactable = false
				} else if (entry.kind === 'complex') return complexField
				else anyExact = true
			}
		}
	}
	return anyExact && allExactable ? exactField : realField
}

/** A matrix read into a field. */
export function inField<T>(field: Field<T>, matrix: Entries): T[][] {
	return matrix.map((row) => row.map((entry) => field.from(entry)))
}

/** A field's matrix as an answer; the first element that isn't a finite number makes it `#NUM!`. */
export function matrixAnswer<T>(field: Field<T>, matrix: T[][]): Scalar[][] | CellError {
	const answer: Scalar[][] = []
	for (const row of matrix) {
		const line: Scalar[] = []
		for (const value of row) {
			const scalar = field.scalar(value)
			if (isCellError(scalar)) return scalar
			line.push(scalar)
		}
		answer.push(line)
	}
	return answer
}

/**
 * One element of a matrix argument as linear algebra reads it: a blank is 0, as in Sheets' MMULT; a
 * number, an exact value and a complex value are themselves; a quantity, date or other value counts as the
 * number it stands for where it has one (`coerce.ts`); text and TRUE or FALSE are `#VALUE!`, as in MMULT.
 * @param fn - the function's name, for the message
 * @param position - the 1-based parameter, for the message
 */
export function entryOf(value: Scalar, fn: string, position: number): Entry | CellError {
	if (value === null) return 0
	if (typeof value === 'number') return value
	if (isCellError(value)) return value
	if (isRich(value)) return value.kind === 'exact' || value.kind === 'complex' ? value : richToNumber(value, fn, position)
	const shown = typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : value
	return err('#VALUE!', `Function ${fn} parameter ${position} expects number values. But '${shown}' is not a number.`)
}
