import { describe, expect, test } from 'bun:test'
import calculusJobs from '../engines/jobs/calculus'
import solveJobs from '../engines/jobs/nerdamer-solve'
import { readExpression } from '../symbolic/read'
import type { SymNode } from '../symbolic/node'
import { expression, solutions } from '../value'
import { jobWorking } from './answer-steps'
import { proportional, sameSlope, sameValue } from './numeric'
import { workingLines } from './print'
import { all, derivativeOf, either, equation, integralOf } from './statements'
import { checked, type Working } from './working'

/*
	Steps for D, INTEGRAL and SOLVE against the real jobs' answers (run on this thread): which steps they
	show, that every step is checked (a derivative numerically, an antiderivative by its slope, an
	equation by its roots, a system exactly), and that a working with a wrong step, or one that adds or
	drops a root, is never shown.
*/

/** A tree from note maths, failing the test when it doesn't read. */
function tree(text: string): SymNode {
	const read = readExpression(text)
	if (!read) throw new Error(`Unreadable: ${text}`)
	return read.node
}

const jobs = { ...calculusJobs, ...solveJobs } as Record<string, (...args: unknown[]) => unknown>

/** A job's working for its arguments, its answer taken from the real job. */
function working(fn: string, ...args: unknown[]): Working | null {
	return jobWorking({ fn, args, answer: jobs[fn](...args) })
}

/** A working's hover lines without the "Steps:" heading. */
const lines = (found: Working | null) => found && workingLines(found).slice(1)

const d = (text: string) => lines(working('calculus.derivative', tree(text), 'x', 1, null, false))
const integral = (text: string) => lines(working('calculus.antiderivative', tree(text), 'x'))
const solve = (left: string, right: string) => lines(working('nerdamer.solve', tree(left), tree(right), 'x'))

describe('D', () => {
	test('the product, quotient and chain rules, each derivative written until none is left', () => {
		expect(d('$x * SIN($x)')).toEqual([
			'D($x * SIN($x), $x)',
			'= D($x, $x) * SIN($x) + $x * D(SIN($x), $x)   (Product rule)',
			'= 1 * SIN($x) + $x * COS($x)   (Variable rule; Derivative of SIN)',
			'= $x * COS($x) + SIN($x)   (Work it out)'
		])
		expect(d('SIN($x^2)')).toEqual([
			'D(SIN($x^2), $x)',
			'= COS($x^2) * D($x^2, $x)   (Derivative of SIN and chain rule)',
			'= COS($x^2)(2 $x)   (Power rule)',
			'= 2 $x * COS($x^2)   (Work it out)'
		])
		expect(d('SIN($x) / $x')?.[1]).toBe('= (D(SIN($x), $x) $x - SIN($x) * D($x, $x)) / $x^2   (Quotient rule)')
		expect(d('SIN($x) / $x')?.at(-1)).toBe('= COS($x) / $x - SIN($x) / $x^2   (Simplify)')
	})

	test('the standard functions, a power of a bracket, an exponential', () => {
		expect(d('LN($x)')).toEqual(['D(LN($x), $x)', '= 1 / $x   (Derivative of LN)'])
		expect(d('TAN($x)')).toEqual(['D(TAN($x), $x)', '= SEC($x)^2   (Derivative of TAN)'])
		expect(d('($x^2 + 1)^3')?.[1]).toBe('= 3($x^2 + 1)^2 * D($x^2 + 1, $x)   (Power rule and chain rule)')
		expect(d('2^$x')?.[1]).toBe('= 2^$x * LN(2)   (Exponential rule)')
		expect(d('COS(3 * $x + 1)')?.[1]).toBe('= -SIN(3 $x + 1) * D(3 $x + 1, $x)   (Derivative of COS and chain rule)')
	})

	test('no steps for $x^$x, a second derivative, or a value at a point', () => {
		expect(d('$x^$x')).toBeNull()
		expect(working('calculus.derivative', tree('$x^3'), 'x', 2, null, false)).toBeNull()
		expect(working('calculus.derivative', tree('$x^3'), 'x', 1, tree('2'), false)).toBeNull()
	})
})

describe('INTEGRAL', () => {
	test('the sum, constant factor and power rules', () => {
		expect(integral('3 * $x^2 + 2')).toEqual([
			'INTEGRAL(3 $x^2 + 2, $x)',
			'= INTEGRAL(3 $x^2, $x) + INTEGRAL(2, $x)   (Sum rule)',
			'= 3 * INTEGRAL($x^2, $x) + 2 $x   (Constant factor rule; Constant rule)',
			'= 3($x^3 / 3) + 2 $x   (Power rule)',
			'= $x^3 + 2 $x   (Work it out)'
		])
	})

	test('standard forms, a linear inner part, and a substitution', () => {
		expect(integral('SIN($x)')).toEqual(['INTEGRAL(SIN($x), $x)', '= -COS($x)   (Standard integral of SIN)'])
		expect(integral('SIN(3 * $x)')?.[1]).toBe('= -COS(3 $x) / 3   (Standard integral of SIN, with u = 3 $x, so du = 3 d$x)')
		expect(integral('2 * $x * COS($x^2)')).toEqual(['INTEGRAL(2 $x * COS($x^2), $x)', '= SIN($x^2)   (Substitute u = $x^2, so du = 2 $x d$x)'])
		expect(integral('$x * EXP($x^2)')?.[1]).toBe('= 1/2 * EXP($x^2)   (Substitute u = $x^2, so du = 2 $x d$x)')
		expect(integral('1 / (1 + $x^2)')?.at(-1)).toBe('= ATAN($x)   (Work it out)')
		expect(integral('SQRT($x)')?.at(-1)).toBe('= 2 $x^(3/2) / 3   (Work it out)')
	})

	test('no steps where the rules would guess, or where INTEGRAL’s answer holds only on part of the line', () => {
		// By parts: no rule here.
		expect(integral('$x * EXP($x)')).toBeNull()
		// INTEGRAL answers LN($x), whose slope is 1/$x only for $x > 0.
		expect(integral('1 / $x')).toBeNull()
	})

	test('a substitution’s factor is checked as algebra, not only at the sample points it was found at', () => {
		// 2 $x + P, P zero at the first six sample points: there it looks like 2 $x = du/d$x, and isn't.
		const roots = ['1829/2500', '16181/10000', '-5773/10000', '12071/5000', '-13027/10000', '3183/10000']
		const atSamples = roots.map((root) => `($x - ${root})`).join(' * ')
		const fn = 'calculus.antiderivative'
		const answer = expression(tree('($x^2 + 1)^3 / 3'))
		expect(jobWorking({ fn, args: [tree(`($x^2 + 1)^2 * (2 * $x + ${atSamples})`), 'x'], answer })).toBeNull()
		// Premise: the same shape without P gets its substitution.
		expect(jobWorking({ fn, args: [tree('($x^2 + 1)^2 * (2 * $x)'), 'x'], answer })).not.toBeNull()
	})
})

describe('SOLVE', () => {
	test('a linear equation: multiplied out, the terms moved, both sides divided', () => {
		expect(solve('3 * ($x - 2)', '$x + 4')).toEqual([
			'3($x - 2) = $x + 4',
			'3 $x - 6 = $x + 4   (Multiply out both sides)',
			'2 $x = 10   (Move the terms with $x to the left and the rest to the right)',
			'$x = 5   (Divide both sides by 2)'
		])
		expect(solve('$x / 2', '3')).toEqual(['$x / 2 = 3', '$x = 6   (Multiply both sides by 2)'])
	})

	test('a quadratic: factored, each factor 0, each solved; a perfect square; the formula', () => {
		expect(solve('$x^2 - 5 * $x + 6', '0')).toEqual([
			'$x^2 - 5 $x + 6 = 0',
			'($x - 2)($x - 3) = 0   (Factor the left side)',
			'$x - 2 = 0 or $x - 3 = 0   (A product is 0 where one of its factors is)',
			'$x = 2 or $x = 3   (Solve each)'
		])
		expect(solve('$x^2 + 2 * $x + 1', '0')?.slice(1)).toEqual([
			'($x + 1)^2 = 0   (Factor the left side)',
			'$x + 1 = 0   (A product is 0 where one of its factors is)',
			'$x = -1   (Solve each)'
		])
		// A power of $x in front is the factor $x, as often as its exponent.
		expect(solve('$x^3', '$x')?.slice(2, 4)).toEqual([
			'$x($x - 1)($x + 1) = 0   (Factor the left side)',
			'$x = 0 or $x - 1 = 0 or $x + 1 = 0   (A product is 0 where one of its factors is)'
		])
		expect(solve('$x^3 - $x^2', '0')?.slice(1)).toEqual([
			'$x^2 * ($x - 1) = 0   (Factor the left side)',
			'$x = 0 or $x - 1 = 0   (A product is 0 where one of its factors is)',
			'$x = 0 or $x = 1   (Solve each)'
		])
		expect(solve('$x^2 + $x - 1', '0')?.[1]).toBe(
			'$x = (-1 - SQRT(5)) / 2 or $x = (-1 + SQRT(5)) / 2   (Quadratic formula, $x = (-b ± √(b² - 4ac)) / 2a, with a = 1, b = 1, c = -1)'
		)
	})

	test('a fraction: multiplied by its denominator where it isn’t 0, and a root that makes it 0 dropped by its own step', () => {
		expect(solve('($x + 1) / ($x - 1)', '2')?.[1]).toBe('$x + 1 = 2 $x - 2   (Multiply both sides by $x - 1, where it isn’t 0)')
		expect(solve('$x / ($x - 1)', '1 / ($x - 1)')).toEqual([
			'$x / ($x - 1) = 1 / ($x - 1)',
			'$x = 1   (Multiply both sides by $x - 1, where it isn’t 0)',
			'no solution   ($x = 1 makes a denominator 0, so it is no solution)'
		])
	})

	test('no steps for complex roots, another unknown, or a cubic that doesn’t factor into linear factors', () => {
		expect(solve('$x^2 + 1', '0')).toBeNull()
		expect(working('nerdamer.solve', tree('$a * $x'), tree('2'), 'x')).toBeNull()
		expect(solve('$x^3 + $x + 1', '0')).toBeNull()
	})

	test('a system: eliminated, then solved from the last equation up', () => {
		const found = working(
			'nerdamer.solveSystem',
			[
				[tree('$a + $b'), tree('10')],
				[tree('$a - $b'), tree('2')]
			],
			['a', 'b']
		)
		expect(lines(found)).toEqual([
			'$a + $b = 10, $a - $b = 2',
			'$a + $b = 10, -2 $b = -8   (Subtract equation 1 from equation 2)',
			'$a + $b = 10, $b = 4   (Divide equation 2 by its factor of $b)',
			'$a = 6, $b = 4   (Put the values found into equation 1)'
		])
		const three = working(
			'nerdamer.solveSystem',
			[
				[tree('$a + $b + $c'), tree('6')],
				[tree('2 * $a - $b'), tree('0')],
				[tree('$b + $c'), tree('5')]
			],
			['a', 'b', 'c']
		)
		expect(lines(three)?.at(-1)).toContain('$a = 1, $b = 2, $c = 3')
	})

	test('a first factor other than 1 is divided out before it is used', () => {
		const found = working(
			'nerdamer.solveSystem',
			[
				[tree('2 * $a + $b'), tree('8')],
				[tree('$a - $b'), tree('1')]
			],
			['a', 'b']
		)
		expect(lines(found)?.[1]).toBe('2 $a + $b = 8, -3 $b / 2 = -3   (Subtract 1/2 times equation 1 from equation 2)')
		expect(lines(found)?.at(-1)).toContain('$a = 3, $b = 2')
	})

	test('no steps for a system that isn’t linear', () => {
		expect(
			working(
				'nerdamer.solveSystem',
				[
					[tree('$a * $b'), tree('6')],
					[tree('$a + $b'), tree('5')]
				],
				['a', 'b']
			)
		).toBeNull()
	})
})

describe('a working is shown only when every step holds', () => {
	const x: SymNode = { type: 'symbol', name: 'x' }
	const value = (n: number): SymNode => ({ type: 'value', value: n })

	test('multiplying out never drops a point where the equation has no value', () => {
		// 1/(1/$x) is $x except at 0, where it has no value: read as $x, 0 would be a root brought in unsaid.
		const fn = 'nerdamer.solve'
		expect(jobWorking({ fn, args: [tree('1 / (1 / $x)'), tree('$x^2'), 'x'], answer: solutions([0, 1]) })).toBeNull()
		expect(jobWorking({ fn, args: [tree('$x'), tree('$x^2'), 'x'], answer: solutions([0, 1]) })).not.toBeNull()
	})

	test('a root added or lost without a step that says why fails', () => {
		const start = equation(tree('$x^2 - 5 * $x + 6'), value(0))
		const answer = solutions([2, 3])
		const honest: Working = {
			start,
			steps: [{ rule: ['Solve'], result: either([equation(x, value(2)), equation(x, value(3))]), check: { kind: 'equivalent' } }]
		}
		expect(checked(honest, answer)).not.toBeNull()
		const lost: Working = { start, steps: [{ rule: ['Solve'], result: equation(x, value(2)), check: { kind: 'equivalent' } }] }
		expect(checked(lost, solutions([2]))).toBeNull()
		const added: Working = {
			start,
			steps: [{ rule: ['Solve'], result: either([equation(x, value(1)), equation(x, value(2)), equation(x, value(3))]), check: { kind: 'equivalent' } }]
		}
		expect(checked(added, solutions([1, 2, 3]))).toBeNull()
	})

	test('multiplying by a denominator must name it; dropping a root must be one where the equation has no value', () => {
		const start = equation(tree('$x / ($x - 1)'), tree('1 / ($x - 1)'))
		const multiplied = equation(x, value(1))
		const none = either([])
		const answer = solutions([])
		const multiplier = tree('$x - 1')
		const named: Working = {
			start,
			steps: [
				{ rule: ['Multiply'], result: multiplied, check: { kind: 'equivalent', multiplier } },
				{ rule: ['Drop'], result: none, check: { kind: 'excludes' } }
			]
		}
		expect(checked(named, answer)).not.toBeNull()
		expect(checked({ start, steps: [{ ...named.steps[0], check: { kind: 'equivalent' } }, named.steps[1]] }, answer)).toBeNull()
	})

	test('a true root can’t be dropped, whatever a step multiplied by', () => {
		// $x^2 - 4 = 0 has a value at 2: multiplying by $x - 2 brings in no root there that dropping 2 removes.
		const start = equation(tree('$x^2 - 4'), value(0))
		const multiplied = {
			rule: ['Multiply'],
			result: equation(tree('($x - 2) * ($x^2 - 4)'), value(0)),
			check: { kind: 'equivalent', multiplier: tree('$x - 2') }
		} as const
		const roots = { rule: ['Solve'], result: either([equation(x, value(-2)), equation(x, value(2))]), check: { kind: 'equivalent', powers: [1, 2] } } as const
		const drop = { rule: ['Drop'], result: equation(x, value(-2)), check: { kind: 'excludes' } } as const
		// Premise: every step before the drop holds, so only the drop can refuse it.
		expect(checked({ start, steps: [multiplied, roots] }, solutions([-2, 2]))).not.toBeNull()
		expect(checked({ start, steps: [multiplied, roots, drop] }, solutions([-2]))).toBeNull()
	})

	test('dropping roots may not bring in another', () => {
		const start = equation(tree('($x^2 - 4 * $x + 3) / ($x - 1)'), value(0))
		const multiply = {
			rule: ['Multiply'],
			result: either([equation(x, value(1)), equation(x, value(3))]),
			check: { kind: 'equivalent', multiplier: tree('$x - 1') }
		} as const
		const drop = { rule: ['Drop'], result: either([equation(x, value(3)), equation(x, value(7))]), check: { kind: 'excludes' } } as const
		expect(checked({ start, steps: [multiply, drop] }, solutions([3, 7]))).toBeNull()
		expect(checked({ start, steps: [multiply, { ...drop, result: equation(x, value(3)) }] }, solutions([3]))).not.toBeNull()
	})

	test('the roots must be SOLVE’s own, not just as many', () => {
		const start = equation(tree('$x^2 - 5 * $x + 6'), value(0))
		const step = { rule: ['Solve'], result: either([equation(x, value(2)), equation(x, value(3))]), check: { kind: 'equivalent' } } as const
		expect(checked({ start, steps: [step] }, solutions([3, 2]))).not.toBeNull()
		expect(checked({ start, steps: [step] }, solutions([2, 4]))).toBeNull()
	})

	test('a system step must keep its solutions, whatever the ranks', () => {
		const names = ['a', 'b']
		const a: SymNode = { type: 'symbol', name: 'a' }
		const b: SymNode = { type: 'symbol', name: 'b' }
		const start = all([equation(tree('$a + $b'), value(10)), equation(tree('$a - $b'), value(2))])
		const honest = all([equation(a, value(6)), equation(b, value(4))])
		const wrong = all([equation(a, value(5)), equation(b, value(5))])
		expect(checked({ start, steps: [{ rule: ['Solve'], result: honest, check: { kind: 'system', names } }] }, [[6, 4]])).not.toBeNull()
		expect(checked({ start, steps: [{ rule: ['Solve'], result: wrong, check: { kind: 'system', names } }] }, [[5, 5]])).toBeNull()
	})

	test('a wrong derivative or antiderivative step fails', () => {
		const start = derivativeOf(tree('SIN($x^2)'), 'x')
		const answer = expression(tree('2 * $x * COS($x^2)'))
		expect(checked({ start, steps: [{ rule: ['Chain rule'], result: tree('2 * $x * COS($x^2)'), check: { kind: 'derivative' } }] }, answer)).not.toBeNull()
		expect(
			checked({ start, steps: [{ rule: ['Chain rule'], result: tree('$x * COS($x^2)'), check: { kind: 'derivative' } }] }, expression(tree('$x * COS($x^2)')))
		).toBeNull()
		const integralStart = integralOf(tree('COS($x)'), 'x')
		expect(
			checked(
				{ start: integralStart, steps: [{ rule: ['Standard'], result: tree('SIN($x)'), check: { kind: 'slope', variable: 'x' } }] },
				expression(tree('SIN($x)'))
			)
		).not.toBeNull()
		expect(
			checked(
				{ start: integralStart, steps: [{ rule: ['Standard'], result: tree('-SIN($x)'), check: { kind: 'slope', variable: 'x' } }] },
				expression(tree('-SIN($x)'))
			)
		).toBeNull()
	})

	test('a statement is never checked as an expression, nor a system as one unknown’s roots', () => {
		const start = equation(x, value(2))
		expect(checked({ start, steps: [{ rule: ['Same'], result: equation(x, value(2)) }] }, solutions([2]))).toBeNull()
		const system = all([equation(x, value(2))])
		expect(checked({ start: system, steps: [{ rule: ['Same'], result: system, check: { kind: 'equivalent' } }] }, [[2]])).toBeNull()
	})
})

describe('the checks themselves', () => {
	test('proportional: the same roots means a constant ratio', () => {
		expect(proportional(tree('2 * $x - 4'), tree('$x - 2'))).toBe('equal')
		expect(proportional(tree('($x - 2) * ($x - 3)'), tree('$x^2 - 5 * $x + 6'))).toBe('equal')
		expect(proportional(tree('$x - 2'), tree('$x^2 - 5 * $x + 6'))).toBe('different')
		expect(proportional(tree('($x - SQRT(2)) * ($x + SQRT(2))'), tree('$x^2 - 2'))).toBe('equal')
		// A ratio of 0 is constant, but 0 has every root: worked out exactly, and in floats.
		expect(proportional(tree('0 * $x'), tree('$x - 2'))).toBe('different')
		expect(proportional(tree('0 * SIN($x)'), tree('SIN($x) - 2'))).toBe('different')
	})

	test('slope: equal up to a constant, and an antiderivative counts as its integrand', () => {
		expect(sameSlope(tree('$x^2 + 7'), tree('$x^2'), 'x')).toBe('equal')
		expect(sameSlope(tree('$x^2'), tree('$x^3'), 'x')).toBe('different')
		expect(sameSlope(integralOf(tree('2 * $x'), 'x'), tree('$x^2'), 'x')).toBe('equal')
		expect(sameSlope(tree('3 * INTEGRAL($x, $x)'), tree('$x^2'), 'x')).toBe('unknown')
	})

	test('a derivative inside a step is worked out numerically', () => {
		expect(sameValue(derivativeOf(tree('$x^3'), 'x'), tree('3 * $x^2'))).toBe('equal')
		expect(sameValue(derivativeOf(tree('$x^3'), 'x'), tree('3 * $x^2 + 0.001'))).toBe('different')
		// A rule holds where the function has a value: D(LN($x)) is 1/$x where $x > 0.
		expect(sameValue(derivativeOf(tree('LN($x)'), 'x'), tree('1 / $x'))).toBe('different')
		expect(sameValue(derivativeOf(tree('LN($x)'), 'x'), tree('1 / $x'), true)).toBe('equal')
	})

	test('∞ agrees only with the same infinity', () => {
		// EXP(1000 $x^2) overflows to ∞ at the larger sample points: there ∞ meets ∞ (the point doesn't count),
		// or -∞ (a disagreement, though both are "no number").
		expect(sameValue(tree('EXP(1000 * $x^2)'), tree('EXP(1000 * $x^2)'))).toBe('equal')
		expect(sameValue(tree('EXP(1000 * $x^2) + 1'), tree('-EXP(1000 * $x^2)'))).toBe('different')
		expect(sameValue(tree('EXP(1000 * $x^2 + 1000)'), tree('-EXP(1000 * $x^2 + 1000)'))).toBe('different')
	})
})
