/*
	Percentages (`percentages.ts`, `core.ts`): `%` is a percentage everywhere (Tasks/One maths language, rule 3),
	the two forms people mean in words (`20% of 150`, and `150 + 20%` ending the text, rule 4), and `%` between
	two operands refused with what to write instead.
*/

import { describe, expect, test } from 'bun:test'
import { dateValue, exact } from '../../math/value'
import { evaluate, formatValue, parseStrict, type Result } from '../expression'
import { findQuery } from '../query'
import { evaluateFormula } from '../spreadsheet-functions'
import { readMaths } from './notations'

const vars: Record<string, unknown> = {
	price: 150,
	tax: 25,
	list: [100, 200],
	third: exact(1n, 3n),
	name: 'Bo',
	when: dateValue(46380, 'date')
}

/** What a note text shows, `error …`, or `not maths`. */
function shown(text: string): string {
	const node = parseStrict(text)
	if (!node) return 'not maths'
	const result = evaluate(node, {
		variable: (name): Result => (name in vars ? { value: vars[name] } : { error: `$${name} is not assigned` }),
		reference: () => ({ value: 10 })
	})
	return 'error' in result ? `error ${result.error}` : formatValue(result.value)
}

describe('`20% of 150`', () => {
	test.each([
		['20% of 150', '30'],
		['20 % of 150', '30'],
		['20%of 150', '30'],
		['$tax% of $price', '37.5'],
		['(10 + 10)% of 150', '30'],
		['20% of 150 + 5', '35'],
		['5 + 20% of 150', '35'],
		['20% of 2^3', '1.6'],
		['20% of $list', '20, 40'],
		// A percentage is a float (50 / 100), and a float that isn't whole makes the answer a float (`math/arithmetic.ts`).
		['50% of $third', '0.166666666667'],
		['20% of {{rate}}', '2'],
		['20% of "Bo"', 'error Not a number: Bo']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('`of` only as a whole word straight after the `%`', () => {
		for (const text of ['20% off 150', '20% often', '20% of', 'of 150', '20 of 150', '20% ofs 150', '20% of2', '20% of150']) expect(shown(text)).toBe('not maths')
	})

	test('a line asking for it answers from the percentage on', () => {
		expect(findQuery('Tip 20% of 86 =')?.expression).toBe('20% of 86')
		expect(findQuery('Up 20% of the time + 3 =')).toBeNull()
	})
})

describe('`½ of 150`: a fraction or a decimal takes `of` as a percentage does', () => {
	test.each([
		['½ of 150', '75'],
		['⅓ of $price', '50'],
		['1/2 of 150', '75'],
		['3⁄4 of 80', '60'],
		['1½ of 2', '3'],
		['0.25 of 80', '20'],
		['½ of 150 + 5', '80'],
		['5 + ½ of 150', '80'],
		['½ of $list', '50, 100'],
		// The share is the operand written before `of`, also at the end of a product, quotient or sign.
		['2 * ½ of 150', '150'],
		['3 * 1/2 of 150', '225'],
		['2 * ⅓ of $price', '100'],
		['$tax * 0.5 of $price', '1875'],
		['$price / ½ of 6', '50'],
		['$price / 1/2 of 6', '50'],
		['-½ of 150', '-75'],
		['-1/2 of 150', '-75'],
		['2/3 of 150', '100'],
		['EXACTLY(⅓ of 10)', '10/3'],
		['½ of $when', 'error A date takes no share: add or take away days instead, as in 2026-12-24 + 3']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('not after a whole number, which counts things ("2 of 150"), and only as a whole word', () => {
		for (const text of ['2 of 150', '$price of 150', '½ of', '½ off 150', '½ often', '½ of150', '(1/2) of 150', '2 * 3 of 150', '$price/3 of 150', '1.5/2 of 150'])
			expect(shown(text)).toBe('not maths')
		expect(findQuery('Page 2 of 10 =')).toBeNull()
	})

	test('a line asking for it answers the whole share, also inside a sentence, as `20% of 150` does', () => {
		expect(findQuery('½ of 150 =')?.expression).toBe('½ of 150')
		expect(findQuery('I ate ½ of 150 =')?.expression).toBe('½ of 150')
		// It used to answer `$price` alone, the value of a different question.
		expect(findQuery('⅓ of $price =')?.expression).toBe('⅓ of $price')
	})

	test('in a cell, as in a note', () => {
		const resolver = { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('=½ of 150', resolver)).toEqual({ value: 75 })
	})
})

describe('a trailing percentage: `150 + 20%`', () => {
	test.each([
		['150 + 20%', '180'],
		['150 - 20%', '120'],
		['150+20%', '180'],
		['150 + 20 %  ', '180'],
		['$price + $tax%', '187.5'],
		['$price * 2 + 10%', '330'],
		['-150 + 20%', '-180'],
		['100 + 7%', '107'],
		['$list + 10%', '110, 220'],
		['$third + 50%', '0.5'],
		['150 + (10)%', '165'],
		['$price + {{rate}}%', '165'],
		['$name + 10%', 'error Not a number: Bo']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('the whole sum before it is the base, and a comparison stays outside', () => {
		expect(shown('10 + 140 + 20%')).toBe('180')
		expect(shown('170 < 150 + 20%')).toBe('TRUE')
	})

	test('anywhere else `%` only divides by 100: not in brackets or a function, nor after another operator', () => {
		for (const [text, answer] of [
			['150 * 20%', '30'],
			['20%', '0.2'],
			['(150 + 20%)', '150.2'],
			['150 + (20%)', '150.2'],
			['150 + 20% + 5', '155.2'],
			['150 + 2 * 10%', '150.2'],
			['150 + (5 + 5)%', '150.1'],
			['150 + -20%', '149.8'],
			['ROUND(150 + 20%)', '150'],
			['SUM(150 + 20%)', '150.2'],
			['150 + 20%%', '150.002']
		])
			expect([text, shown(text)]).toEqual([text, answer])
	})

	test('a line ending in it answers it', () => {
		expect(findQuery('Price with VAT: 150 + 25% =')?.expression).toBe('150 + 25%')
	})

	test('EXACTLY keeps `% of` exact; wrapped round the whole text, it keeps a trailing percentage too', () => {
		expect(shown('EXACTLY(10% of 1/3)')).toBe('1/30')
		// The answer menu writes EXACTLY round a calculation: the same calculation, worked out exactly.
		expect(shown('EXACTLY(1/3 + 50%)')).toBe('1/2')
		expect(shown('EXACTLY(150 + 20%)')).toBe('180')
		// Not round the whole text, EXACTLY is any function: its `%` only divides (150.2, plus 1).
		expect(shown('EXACTLY(150 + 20%) + 1')).toBe('756/5')
	})
})

describe('a date takes no percentage', () => {
	test.each(['2026-12-24 + 20%', '2026-12-24 - 5%', '20% of 2026-12-24', '50% of TODAY()', '150 + $when%', '$when% of 150'])('%s is an error', (text) => {
		expect(shown(text)).toBe('error A date takes no percentage: add or take away days instead, as in 2026-12-24 + 3')
	})

	test('a date keeps the value core’s answers without a percentage', () => {
		expect(shown('2026-12-24 - 1')).toBe('2026-12-23')
		expect(shown('2026-12-24 * 2')).toBe('92760')
	})
})

describe('`%` between two operands is no maths, and says to write MOD (rule 3)', () => {
	test.each([
		['10 % 3', 'MOD(10, 3)'],
		['10 %3', 'MOD(10, 3)'],
		['$price % 7 + 1', 'MOD($price, 7)'],
		['10 % 3 + 20 % 7', 'MOD(10, 3)']
	])('%s names %s', (text, mod) => {
		expect(shown(text)).toBe('not maths')
		expect(readMaths(text).node).toBeNull()
		expect((readMaths(text) as { why?: string }).why).toBe(`% is a percentage (50% is 0.5). For the remainder, write ${mod}`)
	})

	test('a sign after a percentage is a minus, as in Sheets', () => {
		expect(shown('10% -3')).toBe('-2.9')
		expect(shown('150 + 20% + 1')).toBe('151.2')
	})

	test('a `=` formula reads `%` the same: `=150 + 20%` is 180, and `=20% of 150` is 30', () => {
		const resolver = {
			variable: () => ({ error: 'none' }),
			reference: () => ({ error: 'none' })
		}
		expect(evaluateFormula('=150 + 20%', resolver)).toEqual({ value: 180 })
		expect(evaluateFormula('=20% of 150', resolver)).toEqual({ value: 30 })
		expect(evaluateFormula('=10 % 3', resolver)).toMatchObject({ error: expect.stringContaining('MOD(10, 3)'), code: '#ERROR!' })
	})
})
