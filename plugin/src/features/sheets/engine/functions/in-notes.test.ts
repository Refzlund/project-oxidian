/*
	The maths functions give Sheets' answers in notes too: in `=` formulas (dotted names included)
	and, for names without a dot, in plain calculations (the Math epic's "Works everywhere"; Q7).
	Plain calculations reading dotted names is another task's; nothing here depends on it.
*/

import { describe, expect, test } from 'bun:test'
import { evaluate, parseExpression, type Resolver } from '../../../variables/expression'
import { evaluateFormula } from '../../../variables/spreadsheet-functions'

/** A note with no variables or references. */
const emptyNote: Resolver = {
	variable: (name) => ({ error: `$${name} is not assigned above this line` }),
	reference: () => ({ error: 'No such reference' })
}

/** A plain calculation's value, or its error. */
const plain = (text: string) => evaluate(parseExpression(text), emptyNote)

/** A number rounded to 10 significant digits, so a value read back compares exactly. */
const digits = (result: unknown) => {
	const value = (result as { value?: unknown }).value
	return typeof value === 'number' ? Number(value.toPrecision(10)) : result
}

describe('in a note', () => {
	test('`=` formulas run the new functions, dotted names included', () => {
		expect(digits(evaluateFormula('=NORM.DIST(1.96, 0, 1, TRUE)', emptyNote))).toBe(0.9750021049)
		expect(digits(evaluateFormula('=BINOM.DIST(3, 10, 0.5, FALSE)', emptyNote))).toBe(0.1171875)
		expect(evaluateFormula('=BASE(255, 16)', emptyNote)).toEqual({ value: 'FF' })
		expect(evaluateFormula('=CONVERT(1, "in", "cm")', emptyNote)).toEqual({ value: 2.54 })
		expect(evaluateFormula('=MDETERM({3,6;1,1})', emptyNote)).toEqual({ value: -3 })
		expect(evaluateFormula('=MINVERSE({4,-1;2,0})', emptyNote)).toEqual({ value: [[0, 0.5], [-1, 2]] })
	})

	test('Sheets errors stay Sheets errors', () => {
		expect('error' in evaluateFormula('=GAMMA(0)', emptyNote)).toBe(true)
		expect('error' in evaluateFormula('=NORM.INV(2, 0, 1)', emptyNote)).toBe(true)
	})

	test('plain calculations run the new functions without dots in their names', () => {
		expect(plain('GAMMA(5)')).toEqual({ value: 24 })
		expect(digits(plain('ERF(1)'))).toBe(0.8427007929)
		expect(plain('BASE(255, 16)')).toEqual({ value: 'FF' })
		expect(digits(plain('SINH(1) * 2'))).toBe(2.350402387)
		expect(digits(plain('NORMSDIST(1.96)'))).toBe(0.9750021049)
	})
})
