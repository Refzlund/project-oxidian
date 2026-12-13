/*
	The IM functions: a complex value everywhere, a note and a formula alike (Tasks/One maths language, rule 21),
	Sheets' complex text read as Sheets reads it, and each function's answer.
*/

import { describe, expect, test } from 'bun:test'
import { evaluate as evaluateNode, formatValue, parseStrict, type Resolver, type Result } from '../../variables/expression'
import { evaluateFormula } from '../../variables/spreadsheet-functions'
import { googleSheetsFunctionNames } from '../../sheets/engine/functions/google-sheets-names'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import { numberToText } from '../../sheets/engine/values'
import { readSheetsComplex, sheetsComplexText } from '../kinds/complex'
import { complex, isRich, type Complex } from '../value'

const resolver: Resolver = {
	variable: (name) => (name === 'z' ? { value: complex(3, 4) } : { error: `$${name} is not assigned above this line` }),
	reference: () => ({ error: 'No references here' })
}

/** Note maths' result. */
function noteResult(text: string): Result {
	const node = parseStrict(text)
	if (!node) throw new Error(`Not note maths: ${text}`)
	return evaluateNode(node, resolver)
}

/** A result as a note shows it, or `error: …`. */
const shown = (result: Result): string => ('error' in result ? `error: ${result.error}` : formatValue(result.value))

/** Note maths' answer as shown. */
const note = (text: string) => shown(noteResult(text))

/** A `=` formula's answer as shown, with its type: a complex answer is a value (`object`), as in a note. */
function formula(text: string): string {
	const result = evaluateFormula(text, resolver)
	return 'error' in result ? `error: ${result.error}` : `${typeof result.value} ${formatValue(result.value)}`
}

/** A note answer's complex value, for comparing parts within rounding. */
function complexOf(text: string): Complex {
	const result = noteResult(text)
	if ('error' in result || !isRich(result.value) || result.value.kind !== 'complex') throw new Error(`${text} is not complex: ${shown(result)}`)
	return result.value
}

describe("the task's examples", () => {
	test('in note maths', () => {
		expect(note('IMSQRT(-4)')).toBe('2i')
		expect(note('(2 + 3i) * (1 - 1i)')).toBe('5 + 1i')
		expect(note('IMABS(3 + 4i)')).toBe('5')
	})

	test('in a `=` formula, the same complex value', () => {
		expect(formula('=IMSUM("3+4i", "1-i")')).toBe('object 4 + 3i')
	})

	test('Sheets’ own real functions keep Sheets’ answers: no complex square root, no modulus from ABS', () => {
		expect(note('SQRT(-4)')).toStartWith('error: Function SQRT parameter 1 value is negative')
		expect(formula('=SQRT(-4)')).toStartWith('error: Function SQRT parameter 1 value is negative')
		expect(note('ABS(3 + 4i)')).toStartWith('error: Function ABS parameter 1 expects a real number, but 3+4i is complex')
	})
})

describe('one function per concept, one form', () => {
	test('a complex answer is a value in note maths and in a formula; `&` writes its text', () => {
		expect(note('IMSUM("3+4i", "1-i") * 2')).toBe('8 + 6i')
		expect(formula('=IMSUM("3+4i", "1-i") * 2')).toBe('object 8 + 6i')
		// (ISTEXT still counts it as text, as Sheets holds a complex answer as text: `info.ts` `readsAsText`.)
		expect(formula('=ISTEXT(IMSQRT(-1))')).toBe('boolean TRUE')
		expect(formula('=IMSQRT(-1) & "!"')).toBe('string 1i!')
	})

	test('a real answer is a number in both', () => {
		for (const [name, expected] of [
			['IMREAL', '3'],
			['IMAGINARY', '4'],
			['IMABS', '5'],
			['IMARGUMENT', '0.927295218002']
		]) {
			expect(note(`${name}($z)`)).toBe(expected)
			expect(formula(`=${name}("3+4i")`)).toBe(`number ${expected}`)
		}
	})

	test('the IM functions read Oxidian’s complex values, numbers and text alike', () => {
		expect(note('IMSUM(3 + 4i, "1-i", 2, $z)')).toBe('9 + 7i')
		expect(formula('=IMPRODUCT($z, "1-i")')).toBe('object 7 + 1i')
	})

	test('every complex-number function Sheets has is here, under Sheets’ name', () => {
		const sheets = [...googleSheetsFunctionNames].filter((name) => /^IM(?!AGE|PORT)/.test(name) || name === 'COMPLEX')
		expect(sheets).toHaveLength(29)
		expect(sheets.filter((name) => !functionDefinitions.has(name))).toEqual([])
	})
})

describe("Sheets' complex text", () => {
	test.each([
		['3+4i', 3, 4, 'i'],
		['1-i', 1, -1, 'i'],
		['-i', 0, -1, 'i'],
		['+i', 0, 1, 'i'],
		['i', 0, 1, 'i'],
		['4i', 0, 4, 'i'],
		['-2.5j', 0, -2.5, 'j'],
		['+3+4i', 3, 4, 'i'],
		['1e-3+2i', 0.001, 2, 'i'],
		['1E+21-1.5E-2i', 1e21, -0.015, 'i'],
		['4', 4, 0, null],
		['-.5', -0.5, 0, null]
	] as const)('%s reads as %p %p, unit %p', (text, re, im, unit) => {
		expect(readSheetsComplex(text)).toEqual({ value: complex(re, im), unit })
	})

	test.each(['', '3 + 4i', ' 3+4i', '3+4', 'abc', '3.5.5i', '3++4i', '4ii', 'j3', '3+4k', '1e5'.repeat(2)])('%p is no complex number', (text) => {
		expect(readSheetsComplex(text)).toBeNull()
	})

	test.each([
		[complex(4, 3), 'i', '4+3i'],
		[complex(4, 1), 'i', '4+i'],
		[complex(4, -1), 'j', '4-j'],
		[complex(0, -1), 'i', '-i'],
		[complex(0, 2), 'i', '2i'],
		[complex(4, 0), 'i', '4'],
		[complex(0, 0), 'i', '0'],
		[complex(1 / 3, 1e21), 'i', '0.333333333333333+1E+21i']
	] as const)('%p is written %s-style as %p', (value, unit, text) => {
		expect(sheetsComplexText(value, unit, numberToText)).toBe(text)
		// What is written reads back as the same number (within Sheets' 15 digits).
		const read = readSheetsComplex(text)?.value
		expect(read?.re).toBeCloseTo(value.re, 12)
		expect(read && Math.abs(read.im - value.im) / Math.max(1, Math.abs(value.im))).toBeLessThan(1e-14)
	})

	test('text that isn’t a complex number is #NUM!, TRUE and FALSE #VALUE!, a blank and "" are 0', () => {
		expect(formula('=IMABS("3 + 4i")')).toStartWith("error: Function IMABS parameter 1 value '3 + 4i' is not a complex number")
		expect(evaluateFormula('=IMABS("abc")', resolver)).toMatchObject({ error: expect.stringContaining('not a complex number') })
		expect(formula('=IMREAL(TRUE)')).toBe('error: Function IMREAL parameter 1 expects a complex number, but TRUE is a boolean.')
		expect(formula('=IMSUM("", 2)')).toBe('object 2 + 0i')
	})

	test('`j` is read; mixing `i` and `j` is #VALUE!', () => {
		// (A complex value is written with `i`: rule 21.)
		expect(formula('=IMSUM("3+4j", "1-j")')).toBe('object 4 + 3i')
		expect(formula('=COMPLEX(3, 4, "j")')).toBe('object 3 + 4i')
		expect(formula('=IMSUM("1+i", "1+j")')).toBe("error: Function IMSUM can't mix the imaginary units i and j.")
		expect(formula('=COMPLEX(3, 4, )')).toBe('object 3 + 4i')
		expect(formula('=COMPLEX(3, 4, "k")')).toBe('error: Function COMPLEX parameter 3 value is \'k\'. It should be "i" or "j".')
	})
})

describe('each function', () => {
	/** Reference answers at 1 + i (Wolfram Alpha / Excel agree to 15 digits). */
	const atOnePlusI: [string, number, number][] = [
		['IMSIN', 1.2984575814159773, 0.6349639147847361],
		['IMCOS', 0.8337300251311491, -0.9888977057628651],
		['IMTAN', 0.2717525853195117, 1.0839233273386946],
		['IMSEC', 0.4983370305551868, 0.591083841721045],
		['IMCSC', 0.6215180171704283, -0.3039310016284264],
		['IMCOT', 0.21762156185440265, -0.8680141428959249],
		['IMSINH', 0.6349639147847361, 1.2984575814159773],
		['IMCOSH', 0.8337300251311491, 0.9888977057628651],
		['IMTANH', 1.0839233273386946, 0.2717525853195117],
		['IMSECH', 0.4983370305551868, -0.591083841721045],
		['IMCSCH', 0.3039310016284264, -0.6215180171704283],
		['IMCOTH', 0.8680141428959249, -0.21762156185440265],
		['IMEXP', 1.4686939399158851, 2.2873552871788423],
		['IMLN', 0.34657359027997264, 0.7853981633974483],
		['IMLOG10', 0.15051499783199057, 0.3410940884604603],
		['IMLOG2', 0.5, 1.1330900354567985],
		['IMSQRT', 1.09868411346781, 0.45508986056222733],
		['IMCONJUGATE', 1, -1]
	]
	test.each(atOnePlusI)('%s(1 + 1i)', (name, re, im) => {
		const value = complexOf(`${name}(1 + 1i)`)
		expect(value.re).toBeCloseTo(re, 13)
		expect(value.im).toBeCloseTo(im, 13)
	})

	test('the square root is the principal one, exactly where it can be', () => {
		expect(note('IMSQRT(3 + 4i)')).toBe('2 + 1i')
		expect(note('IMSQRT(-3 - 4i)')).toBe('1 - 2i')
		expect(note('IMSQRT(0)')).toBe('0 + 0i')
		expect(formula('=IMSQRT(-4)')).toBe('object 2i')
	})

	test('operators as functions', () => {
		expect(note('IMSUB(3 + 4i, 1 + 1i)')).toBe('2 + 3i')
		expect(note('IMDIV(1 + 1i, 1 - 1i)')).toBe('1i')
		expect(formula('=IMPOWER("i", 2)')).toBe('object -1 + 0i')
		expect(note('IMPOWER(1 + 1i, 0.5)')).toBe(note('IMSQRT(1 + 1i)'))
		expect(note('IMLOG(8, 2)')).toBe('3 + 0i')
		expect(note('COMPLEX(3, -1)')).toBe('3 - 1i')
		expect(formula('=COMPLEX(3, -1)')).toBe('object 3 - 1i')
		expect(formula('=COMPLEX(0, 0)')).toBe('object 0 + 0i')
	})

	test('answers that don’t exist are Excel’s errors, which Sheets copies', () => {
		expect(formula('=IMDIV(1, 0)')).toBe('error: Function IMDIV has no answer for a zero divisor.')
		expect(formula('=IMPOWER(0, -1)')).toBe('error: Function IMPOWER has no answer for a zero divisor.')
		expect(formula('=IMLN(0)')).toBe('error: Function IMLN parameter 1 cannot be zero: zero has no logarithm.')
		expect(evaluateFormula('=IMARGUMENT(0)', resolver)).toEqual({ error: 'Function IMARGUMENT parameter 1 cannot be zero: zero has no angle.', code: '#DIV/0!' })
		expect(formula('=IMCOT(0)')).toBe('error: Function IMCOT is not defined at 0.')
		expect(formula('=IMLOG(8, 1)')).toBe('error: Function IMLOG parameter 2 value is 1. It should be positive and not 1.')
		expect(formula('=IMPOWER(2, "i")')).toBe('error: Function IMPOWER parameter 2 expects a real number.')
		expect(formula('=IMEXP(1000)')).toBe('error: Function IMEXP gives a complex number that is not finite.')
	})

	test('a number past a float’s range is #NUM!, never text or Infinity', () => {
		expect(formula('=IMSQRT("1.5E+308+1.5E+308i")')).toBe('error: Function IMSQRT gives a complex number that is not finite.')
		expect(formula('=ISERROR(IMSQRT("1.5E+308+1.5E+308i"))')).toBe('boolean TRUE')
		expect(formula('=IMREAL("1E+400")')).toStartWith("error: Function IMREAL parameter 1 value '1E+400' is not a complex number")
		// (The product overflows first: an operator's infinite answer is #NUM!, as Sheets gives.)
		expect(formula('=COMPLEX(1E+308*10, 1)')).toBe('error: Not a finite number')
		expect(formula('=COMPLEX(1E+308, 1E+308) & ""')).toBe('string 1e+308+1e+308i')
		expect(note('IMSQRT(1.5e308 + 1.5e308i)')).toBe('error: Function IMSQRT gives a complex number that is not finite.')
		expect(note('IMABS(1.5e308 + 1.5e308i)')).toBe('error: IMABS produced a result that is not a finite number.')
	})

	test('arrays work cell by cell, as Sheets’ ARRAYFORMULA', () => {
		const result = evaluateFormula('=IMABS({"3+4i", "5"; -2, "i"})', resolver)
		expect(result).toEqual({ value: [[5, 5], [2, 1]] })
	})
})

describe('polar form', () => {
	test('r · IMEXP(θi) is the number of modulus r and angle θ; IMABS and IMARGUMENT read them back', () => {
		const angle = Math.atan2(4, 3)
		const value = complexOf(`5 * IMEXP(${angle}i)`)
		expect(value.re).toBeCloseTo(3, 12)
		expect(value.im).toBeCloseTo(4, 12)
		expect(Number(note(`IMABS(5 * IMEXP(${angle}i))`))).toBeCloseTo(5, 10)
		expect(Number(note(`IMARGUMENT(5 * IMEXP(${angle}i))`))).toBeCloseTo(angle, 10)
	})
})
