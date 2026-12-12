import { describe, expect, test } from 'bun:test'
import { readNerdamer } from '../symbolic/nerdamer-syntax'
import { agree, derivativeVerdict, parameterSets } from './checks'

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

	test('the rounds give each other unknown a value, and leave the variable’s slot for the point', () => {
		const [first, second] = parameterSets(['a', 'b', 'x'], 'x')
		expect(first.slice(0, 2)).toEqual([0.7, 1.3])
		expect(second.slice(0, 2)).toEqual([1.6, 0.35])
		expect(first[2]).toBeNaN()
	})
})
