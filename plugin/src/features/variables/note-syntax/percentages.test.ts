/*
	Percentages in note maths (`percentages.ts`): the two forms Math Q11 adds, and `%` staying the remainder
	everywhere else, as decision 2 requires.
*/

import { describe, expect, test } from 'bun:test'
import { dateValue, exact } from '../../math/value'
import { evaluate, formatValue, parseStrict, type Result } from '../expression'
import { findQuery } from '../query'
import { evaluateFormula } from '../spreadsheet-functions'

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

	test('only at the very end, after `+` or `-`, and only a number, variable or reference', () => {
		for (const text of ['150 * 20%', '20%', '(150 + 20%)', '150 + 2 * 10%', '150 + (5 + 5)%', '150 + -20%', 'ROUND(150 + 20%)', '150 + 20%%']) expect(shown(text)).toBe('not maths')
	})

	test('a line ending in it answers it', () => {
		expect(findQuery('Price with VAT: 150 + 25% =')?.expression).toBe('150 + 25%')
	})

	test('EXACTLY keeps `% of` exact; a trailing percentage is never inside brackets, so not in a function', () => {
		expect(shown('EXACTLY(10% of 1/3)')).toBe('1/30')
		expect(shown('EXACTLY(1/3 + 50%)')).toBe('not maths')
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

describe('`%` keeps meaning the remainder (decision 2)', () => {
	test.each([
		['10 % 3', '1'],
		['10% -3', '1'],
		['10 %3', '1'],
		['$price % 7 + 1', '4'],
		['10 % 3 + 20 % 7', '7'],
		// The remainder by a signed operand, as before: not a trailing percentage, which ends the text.
		['150 + 20% + 1', '150']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test("and a `=` formula reads Sheets' percent, so `=150 + 20%` is 150.2 (Math Q11)", () => {
		const resolver = {
			variable: () => ({ error: 'none' }),
			reference: () => ({ error: 'none' })
		}
		expect(evaluateFormula('=150 + 20%', resolver)).toEqual({ value: 150.2 })
		expect(evaluateFormula('=20% of 150', resolver)).toHaveProperty('error')
	})
})
