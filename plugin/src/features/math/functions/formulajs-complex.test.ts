/*
	formula.js 4.6.1's complex-number functions, and why Oxidian doesn't use them (`complex.ts`). Each case
	pins formula.js's actual answer next to the right one, so this file is the defect report: when a later
	formula.js fixes one, its case fails here, and the defect can be crossed off (Oxidian keeps its own
	implementation either way).
*/

import { describe, expect, test } from 'bun:test'
import * as formulajs from '@formulajs/formulajs'
import { evaluate } from '../../sheets/engine/evaluate'
import { parseFormula } from '../../sheets/engine/parse'
import { err, numberToText } from '../../sheets/engine/values'
import { sheetsComplexText } from '../kinds/complex'
import { isRich } from '../value'

/** formula.js's answer: a value, an error's message, or what it threw. */
function theirs(name: string, ...args: unknown[]): unknown {
	const fn = (formulajs as unknown as Record<string, ((...args: unknown[]) => unknown) | undefined>)[name]
	if (!fn) return 'missing'
	try {
		const answer = fn(...args)
		return answer instanceof Error ? answer.message : answer
	} catch (error) {
		return `throws ${(error as Error).name}`
	}
}

/**
 * Oxidian's answer to a `=` formula, as a cell would hold it (an error keeps its code), and a complex answer as
 * an Excel file gets it: Sheets' text (a cell holds the complex value itself, rule 21).
 */
function ours(formula: string): unknown {
	const value = oursValue(formula)
	return isRich(value) && value.kind === 'complex' ? sheetsComplexText(value, 'i', numberToText) : value
}

/** Oxidian's answer to a `=` formula, as a cell holds it. */
function oursValue(formula: string): unknown {
	const parsed = parseFormula(formula)
	if (!parsed.ok) throw new Error(`Not a formula: ${formula}`)
	return evaluate(parsed.node, {
		sheetId: null,
		row: 0,
		col: 0,
		sheet: () => err('#REF!'),
		range: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[null]] }),
		dynamicRange: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[null]] }),
		isFormula: () => false,
		namedRange: () => undefined,
		variable: () => err('#NAME?'),
		reference: () => err('#REF!'),
		now: () => new Date(0),
		random: () => 0.5
	})
}

describe('formula.js defects Oxidian works around', () => {
	test('IMSQRT(-4) gives the negative root with float noise; IMSQRT of a number throws', () => {
		expect(theirs('IMSQRT', '-4')).toBe('1.2246467991473532e-16-2i')
		expect(theirs('IMSQRT', -4)).toBe('throws TypeError')
		expect(ours('=IMSQRT(-4)')).toBe('2i')
	})

	test('IMAGINARY answers text for a lone imaginary part', () => {
		expect(theirs('IMAGINARY', '4i')).toBe('4')
		expect(theirs('IMAGINARY', '-i')).toBe('-1')
		expect(ours('=IMAGINARY("4i")')).toBe(4)
		expect(ours('=IMAGINARY("-i")')).toBe(-1)
	})

	test('E notation as Sheets writes it (`1E+21`) is refused', () => {
		expect(theirs('IMSQRT', '1E+21')).toBe('#VALUE!')
		expect(theirs('IMSUM', '1e+20i')).toBe('#VALUE!')
		expect(ours('=IMSUM("1e+20i")')).toBe('1E+20i')
	})

	test('COMPLEX writes a coefficient of -1 out (`3-1i`) but leaves +1 out (`3+i`)', () => {
		expect(theirs('COMPLEX', 3, -1)).toBe('3-1i')
		expect(theirs('COMPLEX', 3, 1)).toBe('3+i')
		expect(ours('=COMPLEX(3, -1)')).toBe('3-i')
	})

	test('IMSUM drops a `j` unit, and mixes `i` with `j` without complaint', () => {
		expect(theirs('IMSUM', '3+4j', '1-j')).toBe('4+3i')
		expect(theirs('IMSUM', '3+4i', '1+2j')).toBe('4+6i')
		// (Read with its `j`; the value itself has no unit, so it is written with `i`.)
		expect(oursValue('=IMSUM("3+4j", "1-j")')).toMatchObject({ kind: 'complex', re: 4, im: 3 })
		expect(ours('=IMSUM("3+4i", "1+2j")')).toMatchObject({ error: '#VALUE!' })
	})

	test('IMLN(0) answers the number -Infinity, IMPOWER(0, -1) #VALUE!, IMREAL("") the text ""', () => {
		expect(theirs('IMLN', '0')).toBe(Number.NEGATIVE_INFINITY)
		expect(theirs('IMPOWER', '0', -1)).toBe('#VALUE!')
		expect(theirs('IMREAL', '')).toBe('')
		expect(ours('=IMLN(0)')).toMatchObject({ error: '#NUM!' })
		expect(ours('=IMPOWER(0, -1)')).toMatchObject({ error: '#NUM!' })
		expect(ours('=IMREAL("")')).toBe(0)
	})

	test('Text that isn’t a complex number is #VALUE! there, #NUM! in Excel; spaces are accepted there, refused in Excel', () => {
		expect(theirs('IMSUM', 'abc')).toBe('#VALUE!')
		expect(theirs('IMSUM', '3 + 4i')).toBe('3+4i')
		expect(ours('=IMSUM("abc")')).toMatchObject({ error: '#NUM!' })
		expect(ours('=IMSUM("3 + 4i")')).toMatchObject({ error: '#NUM!' })
	})

	test('IMTANH, IMCOTH and IMLOG are missing', () => {
		expect(theirs('IMTANH', '1+i')).toBe('missing')
		expect(theirs('IMCOTH', '1+i')).toBe('missing')
		expect(theirs('IMLOG', '8', 2)).toBe('missing')
		expect(ours('=IMLOG(8, 2)')).toBe('3')
	})
})
