/*
	EXACTLY and exact mode: the task's examples in note maths and `=` formulas, what a literal means inside
	it, and that nothing outside it changes (Math Q5, Q7).
*/

import { describe, expect, test } from 'bun:test'
import { evaluate as evaluateNode, formatValue, parseStrict, type Resolver, type Result } from '../../variables/expression'
import { evaluateFormula } from '../../variables/spreadsheet-functions'
import { parseFormula } from '../../sheets/engine/parse'
import { literalText } from '../../sheets/engine/tokens'
import { exactFromDecimal, exactFromNumber, maxExactBits } from '../kinds/exact'
import { exact, isRich } from '../value'
import { exactLiterals } from './exactly'

/** `$n` is 25, `$tenth` the float 0.1, `$third` an exact 1/3; anything else is unassigned. */
const values: Record<string, unknown> = { n: 25, tenth: 0.1, third: exact(1n, 3n) }
const resolver: Resolver = {
	variable: (name) => (name in values ? { value: values[name] } : { error: `$${name} is not assigned above this line` }),
	reference: () => ({ error: 'No references here' })
}

/** Note maths' answer as a note shows it, or `error: …`. */
function note(text: string): string {
	const node = parseStrict(text)
	if (!node) throw new Error(`Not note maths: ${text}`)
	return shown(evaluateNode(node, resolver))
}

/** A `=` formula's answer as a note shows it, or `error: …`. */
const formula = (text: string): string => shown(evaluateFormula(text, resolver))

/** A result as a note shows it. */
const shown = (result: Result): string => ('error' in result ? `error: ${result.error}` : formatValue(result.value))

describe("the task's examples", () => {
	test('answers that are not asked to be exact stay as they are today', () => {
		expect(note('1/3 + 1/6')).toBe('0.5')
		expect(note('FACT(25)')).toBe('1.55112100433e+25')
		expect(note('2 ^ 100')).toBe('1.26765060023e+30')
		expect(formula('=FACT(25)')).toBe('1.55112100433e+25')
	})

	test('EXACTLY keeps fractions as fractions and every digit of a whole number', () => {
		expect(note('EXACTLY(1/3 + 1/6)')).toBe('1/2')
		expect(note('EXACTLY(FACT(25))')).toBe('15511210043330985984000000')
		expect(note('EXACTLY(2 ^ 100)')).toBe('1267650600228229401496703205376')
	})

	test('the same in a `=` formula, where it is the one function Sheets lacks that answers a rich value', () => {
		expect(formula('=EXACTLY(1/3 + 1/6)')).toBe('1/2')
		expect(formula('=EXACTLY(FACT(25))')).toBe('15511210043330985984000000')
		expect(formula('=EXACTLY(50%)')).toBe('1/2')
	})
})

describe('literals inside EXACTLY', () => {
	test('a decimal is the decimal written, not its binary float', () => {
		expect(note('EXACTLY(0.1 + 0.2)')).toBe('3/10')
		expect(note('EXACTLY(1.5e3 / 7)')).toBe('1500/7')
		expect(note('EXACTLY(2.5E-2)')).toBe('1/40')
	})

	test('a literal longer than a float holds keeps every digit, in both dialects', () => {
		expect(note('EXACTLY(98765432109876543210 + 1)')).toBe('98765432109876543211')
		expect(formula('=EXACTLY(98765432109876543210 + 1)')).toBe('98765432109876543211')
		// Outside EXACTLY the same literal is the float it always was.
		expect(note('98765432109876543210 + 1')).toBe('98765432109900000000')
	})

	test('a parser keeps a literal’s text only when a float can’t hold its digits', () => {
		expect(literalText('98765432109876543210')).toEqual({ text: '98765432109876543210' })
		expect(literalText('1234567890123456')).toEqual({ text: '1234567890123456' })
		expect(literalText('123456789012345')).toEqual({})
		expect(literalText('100000000000000000000000')).toEqual({})
		expect(literalText('0.000000000000000000001')).toEqual({})
		expect(literalText('1.26765060023e+30')).toEqual({})
		// Past a float's range a short literal is Infinity or 0, so it keeps its text too.
		expect(literalText('1e400')).toEqual({ text: '1e400' })
		expect(literalText('1E-400')).toEqual({ text: '1E-400' })
		expect(literalText('0e-400')).toEqual({})
		expect(literalText('1e308')).toEqual({})
		expect(literalText('1.234567e-320')).toEqual({ text: '1.234567e-320' })
		expect(literalText('2.3e-308')).toEqual({})
		// The same without an exponent: 400 zeros written out.
		expect(literalText(`1${'0'.repeat(400)}`)).toEqual({ text: `1${'0'.repeat(400)}` })
		expect(literalText(`0.${'0'.repeat(400)}1`)).toEqual({ text: `0.${'0'.repeat(400)}1` })
		const parsed = parseFormula('=98765432109876543210')
		expect(parsed.ok && parsed.node).toMatchObject({ type: 'number', text: '98765432109876543210' })
		expect(parseStrict('98765432109876543210 + 0.1')).toMatchObject({ left: { text: '98765432109876543210' }, right: { type: 'number', value: 0.1 } })
		expect(parseStrict('0.1')).not.toHaveProperty('text')
	})

	test('a literal past a float’s range is the number written', () => {
		expect(note('EXACTLY(1e-400 * 10^400)')).toBe('1')
		expect(note('EXACTLY(1e400 / 1e399)')).toBe('10')
		expect(formula('=EXACTLY(2e308 / 2e307)')).toBe('10')
		expect(formula('=EXACTLY(0.1e-330 * 10^331)')).toBe('1')
		expect(note('EXACTLY(1.234567e-320 * 10^326)')).toBe('1234567')
		expect(note(`EXACTLY(1${'0'.repeat(400)} / 10^399)`)).toBe('10')
		expect(formula(`=EXACTLY(0.${'0'.repeat(400)}1 * 10^401)`)).toBe('1')
		// Outside EXACTLY it is the float it always was.
		expect(note('1e-400')).toBe('0')
	})

	test('a variable keeps its own value: a float stays a float, an exact value stays exact', () => {
		expect(note('EXACTLY($tenth * 3)')).toBe('0.3')
		expect(isRich((evaluateNode(parseStrict('EXACTLY($tenth * 3)')!, resolver) as { value: unknown }).value)).toBe(false)
		expect(note('EXACTLY($third * 3)')).toBe('1')
		// A whole-number float combines exactly, as in all arithmetic.
		expect(note('EXACTLY(FACT($n))')).toBe('15511210043330985984000000')
	})

	test('each literal of a tree becomes a value node, positions kept; other nodes stay', () => {
		const parsed = parseFormula('=SUM(1, 0.5) & "x"')
		if (!parsed.ok) throw new Error('parse')
		const rewritten = exactLiterals(parsed.node)
		const call = rewritten.type === 'binary' ? rewritten.left : null
		if (!call || call.type !== 'call') throw new Error('shape')
		expect(call.args.map((arg) => (arg.type === 'value' ? formatValue(arg.value) : arg.type))).toEqual(['1', '1/2'])
		expect(call.args[1]).toMatchObject({ start: 8, end: 11 })
		expect(rewritten.type === 'binary' && rewritten.right).toMatchObject({ type: 'string', value: 'x' })
	})
})

describe('exact mode reaches every call inside, in both dialects', () => {
	test('nested functions answer exactly', () => {
		expect(note('EXACTLY(SUM(1/3, 1/6, 1))')).toBe('3/2')
		expect(note('EXACTLY(ROUND(1, 0) + IF(TRUE, 1/3, 0))')).toBe('4/3')
		expect(formula('=EXACTLY(SUM(1/3, 1/6, 1))')).toBe('3/2')
		expect(formula('=EXACTLY(IF(1 > 0, COMBIN(60, 30), 0))')).toBe('118264581564861424')
	})

	test('outside EXACTLY the same calls answer as Sheets does, even in the same calculation', () => {
		expect(note('EXACTLY(FACT(25)) - FACT(25)')).toBe('0')
		expect(note('SUM(1/3, 1/6, 1)')).toBe('1.5')
	})

	test('a function with no exact implementation answers as usual (a square root stays a float)', () => {
		expect(note('EXACTLY(SQRT(2))')).toBe('1.41421356237')
		expect(note('EXACTLY(SQRT(1/4))')).toBe('0.5')
	})

	test('errors are Sheets’ own', () => {
		expect(note('EXACTLY(1/0)')).toBe('error: Division by zero')
		expect(formula('=EXACTLY(FACT(-1))')).toBe('error: Function FACT parameter 1 value is -1. It should be greater than or equal to 0.')
		expect(formula('=EXACTLY()')).toBe('error: Wrong number of arguments to EXACTLY. Expected 1 arguments, but got 0 arguments.')
	})

	test('a function that refuses numbers refuses an exact one too', () => {
		expect(formula('=EXACTLY(REGEXMATCH(123, "2"))')).toBe(formula('=REGEXMATCH(123, "2")'))
		expect(formula('=REGEXMATCH(EXACTLY(1/2), "2")')).toBe("error: Function REGEXMATCH parameter 1 expects text values. But '1/2' is a number and cannot be coerced to a text.")
	})

	test('a complex function reads an exact value as its number', () => {
		expect(note('EXACTLY(IMSQRT(-4))')).toBe('2i')
		expect(note('EXACTLY(IMSUM(1/2, 1/4))')).toBe('0.75 + 0i')
		expect(formula('=EXACTLY(IMSQRT(-4))')).toBe('2i')
	})

	test('text and booleans pass through', () => {
		expect(note('EXACTLY("a")')).toBe('a')
		expect(formula('=EXACTLY(1/3) & "!"')).toBe('1/3!')
	})
})

describe('reading a decimal exactly', () => {
	test('digits, a point, an exponent and a sign', () => {
		expect(exactFromDecimal('0.25')).toEqual(exact(1n, 4n))
		expect(exactFromDecimal('-1.5e+2')).toEqual(exact(-150n))
		expect(exactFromDecimal('.5')).toEqual(exact(1n, 2n))
		expect(exactFromDecimal('5.')).toEqual(exact(5n))
		expect(exactFromDecimal('1E-3')).toEqual(exact(1n, 1000n))
	})

	test('anything else is null, and so is an exponent past the exact limit', () => {
		expect(exactFromDecimal('')).toBeNull()
		expect(exactFromDecimal('.')).toBeNull()
		expect(exactFromDecimal('1/2')).toBeNull()
		expect(exactFromDecimal('1e')).toBeNull()
		expect(exactFromDecimal(`1e${Math.ceil(maxExactBits / 3.3)}`)).toBeNull()
		expect(exactFromDecimal(`1e${Math.floor(maxExactBits / 3.4)}`)).not.toBeNull()
	})

	test('a float is the decimal it is written as', () => {
		expect(exactFromNumber(0.1)).toEqual(exact(1n, 10n))
		expect(exactFromNumber(1e21)).toEqual(exact(10n ** 21n))
		expect(exactFromNumber(Number.NaN)).toBeNull()
		expect(exactFromNumber(Number.POSITIVE_INFINITY)).toBeNull()
	})

	test('a literal past the exact limit stays the float it is outside EXACTLY', () => {
		const huge = `1e${Math.ceil(maxExactBits / 3.3)}`
		expect(note(`EXACTLY(${huge})`)).toBe(note(huge))
	})
})
