import { describe, expect, test } from 'bun:test'
import { nerdamerPort } from '../engines/jobs/calculus'
import { readNerdamer } from '../symbolic/nerdamer-syntax'
import type { SymNode } from '../symbolic/node'
import { derivative, taylor } from './derivatives'
import { antiderivative, definiteIntegral } from './integrals'
import { limit } from './limits'
import { NerdamerFailed, type NerdamerPort } from './port'
import { accumulate } from './sums'

/*
	Every check a symbolic answer goes through, made to fire: nerdamer is replaced by one that gets a single
	kind of command wrong, and the answer must be refused, never shown. nerdamer rarely gets these wrong on
	its own, so without a lie no test would notice a check that had stopped checking.
*/

/** nerdamer, except that the answer to each command `when` matches is `lie(the true answer)`. */
function lying(when: RegExp, lie: (truth: string) => string): NerdamerPort {
	return {
		run: (text) => {
			const truth = nerdamerPort.run(text)
			return when.test(text) ? lie(truth) : truth
		},
		decimal: nerdamerPort.decimal
	}
}

/** Twice the true answer. */
const doubled = (truth: string) => `2*(${truth})`

/** A tree from nerdamer's text, `v0`, `v1`… standing for `names`. */
const tree = (text: string, ...names: string[]) => readNerdamer(text, names)
const value = (number: number): SymNode => ({ type: 'value', value: number })
const unknown = (name: string): SymNode => ({ type: 'symbol', name })
const infinity = value(Number.POSITIVE_INFINITY)

/** The difference of the antiderivative's values at the bounds, as `exactDefinite` asks for it. */
const boundsDifference = /^\(.*\)-\(.*\)$/

/** A command with no unknown in it: nerdamer working out a value (`3*(2)^2`, a tree with a point put in). */
const aValue = /^[^v]*$/

describe('a wrong value at a point, or a wrong decimal, is refused', () => {
	test('D and TAYLOR at a point, when nerdamer’s value there is wrong', () => {
		const port = lying(aValue, doubled)
		expect(() => derivative(port, tree('v0^3', 'x'), 'x', 1, value(2), false)).toThrow('didn’t match the numbers when checked')
		expect(() => taylor(port, tree('exp(v0)', 'x'), 'x', value(0), 2)).toThrow('didn’t match the numbers when checked')
	})

	test('a value the numbers can’t check: x ln x has no float value at 0, whatever nerdamer says', () => {
		expect(() =>
			derivative(
				lying(aValue, () => '7'),
				tree('v0*log(v0)', 'x'),
				'x',
				1,
				value(0),
				false
			)
		).toThrow('couldn’t be checked against the numbers')
	})

	test('a value whose decimal nerdamer gets wrong', () => {
		const port: NerdamerPort = { run: nerdamerPort.run, decimal: (text) => 2 * nerdamerPort.decimal(text) }
		expect(() => derivative(port, tree('sin(v0)', 'x'), 'x', 1, value(1), false)).toThrow('nerdamer’s value of the answer didn’t match the numbers')
	})
})

describe('only nerdamer’s own failures are taken as "no answer"', () => {
	/** A port whose limits fail with `error`, as nerdamer's or as a bug of ours would. */
	const failing = (error: Error): NerdamerPort => ({
		run: (text) => {
			if (text.startsWith('limit(')) throw error
			return nerdamerPort.run(text)
		},
		decimal: nerdamerPort.decimal
	})

	test('nerdamer failing is no limit found; any other error propagates, never reads as a refusal', () => {
		const sinc = tree('sin(v0)/v0', 'x')
		expect(() => limit(failing(new NerdamerFailed('division by zero')), sinc, 'x', value(0), 'both', false)).toThrow('couldn’t find this limit')
		expect(() => limit(failing(new TypeError('a bug')), sinc, 'x', value(0), 'both', false)).toThrow(TypeError)
	})
})

describe('a wrong symbolic answer is refused', () => {
	test('a derivative', () => {
		expect(() => derivative(lying(/^diff\(/, doubled), tree('v0^3', 'x'), 'x', 1, null, false)).toThrow('didn’t match the numbers')
	})

	test('an antiderivative that doesn’t give back the integrand, or can’t be checked anywhere', () => {
		expect(() => antiderivative(lying(/^integrate\(/, doubled), tree('v0^2', 'x'), 'x')).toThrow('didn’t give back the integrand')
		// Neither has a real value anywhere, so no point decides.
		expect(() =>
			antiderivative(
				lying(/^integrate\(/, () => 'v0*sqrt(-1-v0^2)'),
				tree('sqrt(-1-v0^2)', 'x'),
				'x'
			)
		).toThrow('couldn’t be checked at any point')
	})

	test('a definite integral: with number bounds against quadrature, with an unknown at sample values of it', () => {
		const port = lying(boundsDifference, doubled)
		expect(() => definiteIntegral(port, tree('v0^2', 'x'), 'x', value(0), value(3), false)).toThrow('The exact answer and the numeric one disagree')
		expect(() => definiteIntegral(port, tree('v0', 'x'), 'x', value(0), unknown('a'), false)).toThrow('The exact answer didn’t match the numbers')
	})

	test('a definite integral in an unknown 10⁻⁹ out, which agrees to 7 digits, is refused', () => {
		const port = lying(boundsDifference, (truth) => `(${truth})*(1+1/1000000000)`)
		expect(() => definiteIntegral(port, tree('v0', 'x'), 'x', value(0), unknown('a'), false)).toThrow('The exact answer didn’t match the numbers')
	})

	test('a limit', () => {
		expect(() => limit(lying(/^limit\(/, doubled), tree('sin(v0)/v0', 'x'), 'x', value(0), 'both', false)).toThrow('couldn’t be confirmed')
	})

	test('a finite sum, a series, and a closed form in an unknown bound', () => {
		const port = lying(/^sum\(/, doubled)
		expect(() => accumulate(port, 'sum', tree('v0', 'k'), 'k', value(1), value(10), false)).toThrow('The exact sum didn’t match adding the terms')
		expect(() => accumulate(port, 'sum', tree('2^(-v0)', 'k'), 'k', value(0), infinity, false)).toThrow('The exact sum nerdamer found didn’t match the numbers')
		expect(() => accumulate(port, 'sum', tree('v0', 'k'), 'k', value(1), unknown('n'), false)).toThrow('The closed form nerdamer found didn’t match the terms')
	})

	test('a sum 10⁻⁸ out, which agrees to 7 digits, is not shown to 12: refused when finite, the numbers’ value when infinite', () => {
		const port = lying(/^sum\(/, (truth) => `(${truth})*(1+1/100000000)`)
		expect(() => accumulate(port, 'sum', tree('v0', 'k'), 'k', value(1), value(10), false)).toThrow('The exact sum didn’t match adding the terms')
		expect(accumulate(port, 'sum', tree('2^(-v0)', 'k'), 'k', value(0), infinity, false)).toBe(2)
	})

	test('a series nerdamer calls divergent that the numbers add up, with or without an unknown', () => {
		const port = lying(/^sum\(/, () => 'Inf')
		expect(() => accumulate(port, 'sum', tree('2^(-v0)', 'k'), 'k', value(0), infinity, false)).toThrow('the numbers settle on a value')
		expect(() => accumulate(port, 'sum', tree('v1*2^(-v0)', 'k', 'a'), 'k', value(0), infinity, false)).toThrow('the terms settle on a value')
	})

	test('a value nerdamer gives a series the numbers say diverges', () => {
		// Σ 1 diverges: its terms never shrink.
		expect(() =>
			accumulate(
				lying(/^sum\(/, () => '5'),
				'sum',
				tree('1', 'k'),
				'k',
				value(1),
				infinity,
				false
			)
		).toThrow('the numbers say it diverges')
	})
})

describe('an antiderivative that jumps', () => {
	// x³/3 + 5·sign(x − 1) has the derivative x² wherever it has one, and jumps by 10 at 1: F(3) − F(0) is 19.
	const jumping = lying(/^integrate\(/, (truth) => `${truth}+5*sign(v0-1)`)

	test('gives way to the numbers only when its jumps account for the difference', () => {
		expect(definiteIntegral(jumping, tree('v0^2', 'x'), 'x', value(0), value(3), false)).toBe(9)
		// The same jump with the values at the bounds also 1 out: the jump no longer accounts for the difference.
		const both: NerdamerPort = {
			run: (text) => (boundsDifference.test(text) ? `${jumping.run(text)}+1` : jumping.run(text)),
			decimal: nerdamerPort.decimal
		}
		expect(() => definiteIntegral(both, tree('v0^2', 'x'), 'x', value(0), value(3), false)).toThrow('The exact answer and the numeric one disagree')
	})

	test('an exact answer past the largest float is no answer the jumps can account for: ∞ less 10 agrees with no number', () => {
		const overflowing: NerdamerPort = {
			run: (text) => (boundsDifference.test(text) ? '10^400' : jumping.run(text)),
			decimal: nerdamerPort.decimal
		}
		expect(() => definiteIntegral(overflowing, tree('v0^2', 'x'), 'x', value(0), value(3), false)).toThrow('The exact answer and the numeric one disagree')
	})
})

describe('an exact answer past the largest float', () => {
	test('a series nerdamer sums to 10^400 that the numbers add up to 2 is refused, not given the numbers', () => {
		const port = lying(/^sum\(/, () => '10^400')
		expect(() => accumulate(port, 'sum', tree('2^(-v0)', 'k'), 'k', value(0), infinity, false)).toThrow('The exact sum nerdamer found didn’t match the numbers')
	})
})

test('the lying port lies only where it is told to', () => {
	const port = lying(/^diff\(/, doubled)
	expect(port.run('diff(v0^3,v0)')).toBe(doubled(nerdamerPort.run('diff(v0^3,v0)')))
	expect(port.run('integrate(v0^2,v0)')).toBe(nerdamerPort.run('integrate(v0^2,v0)'))
})
