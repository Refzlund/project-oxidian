import { describe, expect, test } from 'bun:test'
import { evaluate, formatValue, hasComparison, isCalculation, parseExpression, parseStrict, toNumber, type Resolver } from './expression'

/** `$a` is 2, `$b` is 5, `$text` is "abc", `$five` is the text "5" and `$list` a list; nothing else is assigned. */
const resolver: Resolver = {
	variable: (name) => {
		const values: Record<string, unknown> = { a: 2, b: 5, text: 'abc', five: '5', list: [1, 2] }
		return name in values ? { value: values[name] } : { error: `$${name} is not assigned above this line` }
	},
	reference: () => ({ error: 'No references here' })
}

/** The value of `text` as note maths, its error, or null when it isn't maths. */
const value = (text: string) => {
	const node = parseStrict(text)
	if (!node) return null
	const result = evaluate(node, resolver)
	return 'value' in result ? result.value : { error: result.error }
}

describe('E notation', () => {
	test('is read as cells read it, so an answer written that way reads back as the same number', () => {
		expect(value('1.26765060023e+30')).toBe(1.26765060023e30)
		expect(value('2 ^ 100')).toBe(2 ** 100)
		expect(value(formatValue(2 ** 100))).toBe(Number(formatValue(2 ** 100)))
		expect(value('1e5 + 1')).toBe(100001)
		expect(value('2.5E-3 * 2')).toBe(0.005)
		expect(value('.5e1')).toBe(5)
	})

	test('text that is a number in E notation counts as that number', () => {
		expect(toNumber('1e5')).toBe(100000)
		expect(toNumber(' -2.5e-3 ')).toBe(-0.0025)
		expect(toNumber('1e')).toBeNull()
		expect(toNumber('e5')).toBeNull()
	})

	test('an `e` without digits after it is no number: `2e` stays text', () => {
		expect(parseStrict('2e')).toBeNull()
		expect(parseStrict('2e + 3')).toBeNull()
		expect(parseExpression('3e4x')).toEqual({ type: 'string', value: '3e4x', start: 0, end: 4 })
	})
})

describe('TRUE and FALSE', () => {
	test('are values in any case, as in Sheets, but alone no calculation', () => {
		expect(value('TRUE')).toBe(true)
		expect(value('false')).toBe(false)
		expect(isCalculation(parseStrict('TRUE')!)).toBe(false)
		expect(isCalculation(parseStrict('NOT(TRUE)')!)).toBe(true)
	})

	test('are shown as TRUE and FALSE everywhere, as in Sheets: a `{{$done}}` as the answer to `$done =`', () => {
		expect(formatValue(true)).toBe('TRUE')
		expect(formatValue(false)).toBe('FALSE')
		expect(formatValue([true, 1])).toBe('TRUE, 1')
	})

	test('count as 1 and 0 in arithmetic, as in Sheets', () => {
		expect(value('TRUE + 1')).toBe(2)
		expect(value('FALSE * 5')).toBe(0)
		expect(value('-TRUE')).toBe(-1)
	})

	test('are function arguments', () => {
		expect(value('IF(TRUE, 1, 2)')).toBe(1)
		expect(value('AND(TRUE, FALSE)')).toBe(false)
	})

	test('only as a whole word: `Trueman` and `falsehood` are no values', () => {
		expect(parseStrict('Trueman')).toBeNull()
		expect(parseStrict('falsehood + 1')).toBeNull()
		expect(parseStrict('TRUE.x')).toBeNull()
	})
})

describe('dotted function names', () => {
	test('are read as one name, in any case', () => {
		expect(parseStrict('PERCENTILE.INC($list, 0.5)')).toMatchObject({ type: 'call', name: 'PERCENTILE.INC' })
		expect(parseStrict('rank.eq(2, $list)')).toMatchObject({ type: 'call', name: 'RANK.EQ' })
		expect(value('RANK.EQ(2, $list)')).toBe(1)
	})

	test('a dotted name no function has is still a call, which a sentence reads as prose', () => {
		expect(parseStrict('NORM.DIST(1.96, 0, 1, TRUE)')).toMatchObject({ type: 'call', name: 'NORM.DIST' })
	})
})

describe('comparisons', () => {
	test('answer TRUE or FALSE', () => {
		expect(value('$a < $b')).toBe(true)
		expect(value('$a > $b')).toBe(false)
		expect(value('$a <= 2')).toBe(true)
		expect(value('$a >= 3')).toBe(false)
		expect(value('$a <> $b')).toBe(true)
		expect(value('2 <> 2')).toBe(false)
	})

	test('bind looser than arithmetic: `$a < $b + 1` compares $a with $b + 1', () => {
		expect(parseStrict('$a < $b + 1')).toMatchObject({ type: 'binary', op: '<', right: { type: 'binary', op: '+' } })
		expect(value('$b + 1 > $a * 3')).toBe(false)
		expect(value('($a < $b) + 1')).toBe(2)
	})

	test("with Sheets' order: text compares without regard to case, numbers before text before TRUE/FALSE", () => {
		expect(value('"abc" < "ABD"')).toBe(true)
		expect(value('$text <> "ABC"')).toBe(false)
		expect(value('1000 < "a"')).toBe(true)
		expect(value('"z" < TRUE')).toBe(true)
	})

	test('text that is a number compares as that number, as it adds as one', () => {
		expect(value('$five > 4')).toBe(true)
		expect(value('$five + 1')).toBe(6)
	})

	test('work in function arguments', () => {
		expect(value('IF($a < $b, "less", "more")')).toBe('less')
		expect(value('COUNTIF($list, ">1")')).toBe(1)
	})

	test('a list compares element by element, as in Sheets (rule 19)', () => {
		expect(value('$list < 2')).toEqual([[true, false]])
	})

	test('text never equals a number, and every number comes before every text, as in Sheets (rule 18)', () => {
		expect(value('"5" <> 5')).toBe(true)
		expect(value('"5" < 6')).toBe(false)
	})

	test('are found anywhere outside a function, for equations to leave alone', () => {
		expect(hasComparison(parseStrict('$a < $b')!)).toBe(true)
		expect(hasComparison(parseStrict('-($a <> 1)')!)).toBe(true)
		expect(hasComparison(parseStrict('$a + 1')!)).toBe(false)
		expect(hasComparison(parseStrict('IF($a < 1, 2, 3)')!)).toBe(false)
	})

	test('`=` alone is no comparison in note maths: it asks for the answer', () => {
		expect(parseStrict('$a = 2')).toBeNull()
		expect(parseStrict('$a == 2')).toBeNull()
		expect(parseStrict('$a =< 2')).toBeNull()
	})
})

describe('what stays as it was', () => {
	test('dates and numbers with leading zeros are text', () => {
		expect(parseStrict('2026-12-08')).toBeNull()
		expect(parseStrict('08/12/2026')).toBeNull()
		expect(parseStrict('01234')).toBeNull()
	})

	test('a sign before a number, and % as a percentage', () => {
		expect(value('3+-2')).toBe(1)
		expect(value('3 - -2')).toBe(5)
		expect(value('50% * 4')).toBe(2)
		expect(value('-2 ^ 2')).toBe(-4)
	})

	test('+ joins text, and `;` separates arguments like `,`', () => {
		expect(value('$text + 1')).toBe('abc1')
		expect(value('ROUND(2.345; 2)')).toBe(2.35)
	})
})
