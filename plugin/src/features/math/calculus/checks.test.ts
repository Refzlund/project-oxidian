import { describe, expect, test } from 'bun:test'
import { readNerdamer } from '../symbolic/nerdamer-syntax'
import { agree, derivativeVerdict, matches, parameterSets } from './checks'

/** A tree from nerdamer's text, `v0` standing for `x` and `v1` for `a`. */
const tree = (text: string) => readNerdamer(text, ['a', 'x'].sort())

describe('a derivative checked against the numbers', () => {
	test('a right derivative agrees, also with another unknown in it', () => {
		expect(derivativeVerdict(tree('sin(v1)'), tree('cos(v1)'), ['a', 'x'], 'x')).toBe('agrees')
		expect(derivativeVerdict(tree('v0*v1^2'), tree('2*v0*v1'), ['a', 'x'], 'x')).toBe('agrees')
		// An antiderivative checked the same way: ln x against 1/x, at the points where ln x has a value.
		expect(derivativeVerdict(tree('log(v1)'), tree('1/v1'), ['a', 'x'], 'x')).toBe('agrees')
	})

	test('a wrong one disagrees, even off by a factor of the other unknown only', () => {
		expect(derivativeVerdict(tree('sin(v1)'), tree('-cos(v1)'), ['a', 'x'], 'x')).toBe('disagrees')
		expect(derivativeVerdict(tree('v0*v1^2'), tree('2*v1'), ['a', 'x'], 'x')).toBe('disagrees')
		// The antiderivative of 1/(2 + cos x) agrees where it is smooth: the check is pointwise, so a jump at π
		// is for the definite integral's quadrature to catch.
		expect(derivativeVerdict(tree('(2/3)*3^(1/2)*atan((1/3)*3^(1/2)*tan((1/2)*v1))'), tree('1/(2+cos(v1))'), ['a', 'x'], 'x')).toBe('agrees')
	})

	test('no point where both have a value decides nothing', () => {
		expect(derivativeVerdict(tree('sqrt(-v1^2-1)'), tree('-v1/sqrt(-v1^2-1)'), ['a', 'x'], 'x')).toBe('unknown')
		// A function the checks can't evaluate.
		expect(derivativeVerdict({ type: 'call', name: 'ROUND', args: [tree('v1')] }, tree('0'), ['a', 'x'], 'x')).toBe('unknown')
	})

	test('two numbers agree to about 7 digits, relative past 1, plus the slack given', () => {
		expect(agree(1, 1 + 1e-8)).toBe(true)
		expect(agree(1, 1 + 1e-6)).toBe(false)
		expect(agree(1e9, 1e9 + 10)).toBe(true)
		expect(agree(1e9, 1e9 + 1e3)).toBe(false)
		expect(agree(0, 1e-6)).toBe(false)
		expect(agree(0, 1e-6, 1e-5)).toBe(true)
	})

	test('∞ agrees only with ∞ of the same sign, NaN with nothing, and an unknown slack lets nothing agree', () => {
		// The tolerance grows with the larger number: measured the plain way, ∞ agreed with every number.
		for (const number of [0, 1, -3, 1e308]) {
			for (const infinite of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
				expect(agree(infinite, number)).toBe(false)
				expect(agree(number, infinite)).toBe(false)
				expect(agree(number, infinite, 1)).toBe(false)
			}
		}
		expect(agree(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(true)
		expect(agree(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY)).toBe(true)
		expect(agree(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY)).toBe(false)
		expect(agree(Number.NaN, Number.NaN)).toBe(false)
		expect(agree(Number.NaN, Number.POSITIVE_INFINITY)).toBe(false)
		expect(agree(1, 2, Number.POSITIVE_INFINITY)).toBe(false)
		// The same for a match to the numbers' accuracy.
		expect(matches(1, Number.POSITIVE_INFINITY, 1e-12)).toBe(false)
		expect(matches(Number.POSITIVE_INFINITY, 1, 1e-12)).toBe(false)
		expect(matches(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 0)).toBe(true)
		expect(matches(Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, 0)).toBe(false)
		expect(matches(1, 2, Number.POSITIVE_INFINITY)).toBe(false)
	})

	test('a shown value matches the numbers to their accuracy, not to 7 digits', () => {
		// A jump of 3.6 missed in 5.5·10⁷ agrees to 7 digits; it doesn't match a quadrature good to 10⁻¹³.
		expect(agree(54775438.98, 54775442.61)).toBe(true)
		expect(matches(54775438.98, 54775442.61, 1e-6)).toBe(false)
		expect(matches(1 / 3, 1 / 3 + 1e-14, 1e-15)).toBe(true)
		expect(matches(0, 1e-17, 1e-18)).toBe(true)
		// Small values are compared relatively too: the 12th digit of 2e-11 counts.
		expect(matches(2.0504999533e-11, 2.0504999534e-11, 1e-25)).toBe(false)
		expect(matches(2, 2 + 1e-9, 1e-12)).toBe(false)
	})

	test('the rounds give each other unknown a value, and leave the variable’s slot for the point', () => {
		const [first, second, third] = parameterSets(['a', 'b', 'x'], 'x')
		expect(first.slice(0, 2)).toEqual([0.7, 1.3])
		expect(second.slice(0, 2)).toEqual([1.6, 0.35])
		expect(first[2]).toBeNaN()
		// The third round puts every unknown past π, of either sign, whichever slot it has.
		for (const slots of [
			['a', 'x'],
			['x', 'a'],
			['a', 'b', 'c', 'x']
		]) {
			const values = parameterSets(slots, 'x')[2].filter((each) => !Number.isNaN(each))
			expect(values.every((each) => Math.abs(each) > Math.PI)).toBe(true)
		}
		expect(third.slice(0, 2)).toEqual([4.6, -5.2])
	})
})
