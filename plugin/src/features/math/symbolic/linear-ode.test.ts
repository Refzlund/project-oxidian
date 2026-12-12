/*
	DSOLVE's rules on their own: recognising the linear form numerically, writing numbers exactly, and the
	check that refuses an answer that doesn't satisfy its equation. DSOLVE's answers as shown are graded in
	`functions/differential.test.ts`.
*/

import { describe, expect, test } from 'bun:test'
import type { SymNode } from './node'
import { asFraction, linearForm, linearSolution, satisfies, treeValue, type EquationFunction, type SolveRequest } from './linear-ode'

const t: SymNode = { type: 'symbol', name: 't' }
const value = (v: number): SymNode => ({ type: 'value', value: v })
const exp = (arg: SymNode): SymNode => ({ type: 'call', name: 'EXP', args: [arg] })
const times = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '*', left, right })

describe('linearForm', () => {
	test('reads the coefficients of an equation however it is written', () => {
		// 2 y' − 4 y + 1 = 0, and the same doubled.
		expect(linearForm((_, [y, dy]) => 2 * dy - 4 * y + 1, 1)).toEqual({ a: [-4, 2], g: 1 })
		expect(linearForm((_, [y, dy, d2y]) => d2y + 3 * dy - y, 2)).toEqual({ a: [-1, 3, 1], g: 0 })
	})

	test('refuses a coefficient that changes with t, a nonlinear term, a right side in t, and no value', () => {
		const refused: EquationFunction[] = [
			(time, [y, dy]) => dy - time * y,
			(_, [y, dy]) => dy - y * y,
			(_, [y, dy]) => dy - Math.abs(y),
			(time, [y, dy]) => dy - y - Math.sin(time),
			(time, [y, dy]) => (time > 0 ? dy - y : Number.NaN)
		]
		for (const F of refused) expect(linearForm(F, 1)).toBeNull()
	})
})

describe('asFraction', () => {
	test('a whole number or a fraction with a denominator up to 1000, and nothing else', () => {
		expect(asFraction(7)).toEqual([7n, 1n])
		expect(asFraction(-0.5)).toEqual([-1n, 2n])
		expect(asFraction(1 / 3)).toEqual([1n, 3n])
		expect(asFraction(355 / 113)).toEqual([355n, 113n])
		expect(asFraction(1 / 1000)).toEqual([1n, 1000n])
		expect(asFraction(1 / 1001)).toBeNull()
		expect(asFraction(Math.SQRT2)).toBeNull()
		expect(asFraction(Number.NaN)).toBeNull()
		// From 1E12 only a whole number is one: 1E13 + 0.5 is no fraction with a small denominator.
		expect(asFraction(1e13)).toEqual([10_000_000_000_000n, 1n])
		expect(asFraction(1e13 + 0.5)).toBeNull()
	})
})

describe('linearSolution', () => {
	const general: SolveRequest = { variable: 't', constants: ['C1', 'C2'], initial: null }

	test('no solution in this form when the highest coefficient is 0', () => {
		expect(linearSolution({ a: [1, 0], g: 0 }, { ...general, constants: ['C'] })).toBeNull()
		expect(linearSolution({ a: [1, 2, 0], g: 0 }, general)).toBeNull()
	})

	test('a repeated root, distinct roots and complex roots each satisfy their equation', () => {
		const cases: { a: number[]; F: EquationFunction }[] = [
			{ a: [1, 2, 1], F: (_, [y, dy, d2y]) => d2y + 2 * dy + y },
			{ a: [-2, 1, 1], F: (_, [y, dy, d2y]) => d2y + dy - 2 * y },
			{ a: [5, 2, 1], F: (_, [y, dy, d2y]) => d2y + 2 * dy + 5 * y }
		]
		for (const { a, F } of cases) {
			const form = { a, g: 0 }
			expect(satisfies(linearSolution(form, general)!, F, form, general)).toBe(true)
			const fitted: SolveRequest = { ...general, initial: { t0: 0.5, values: [2, -1] } }
			expect(satisfies(linearSolution(form, fitted)!, F, form, fitted)).toBe(true)
		}
	})
})

describe('satisfies', () => {
	// y' = 2 y.
	const F: EquationFunction = (_, [y, dy]) => dy - 2 * y
	const form = { a: [-2, 1], g: 0 }
	const request: SolveRequest = { variable: 't', constants: ['C'], initial: { t0: 0, values: [3] } }

	test('accepts the solution and refuses a wrong one, or one missing its initial value', () => {
		expect(satisfies(times(value(3), exp(times(value(2), t))), F, form, request)).toBe(true)
		expect(satisfies(times(value(3), exp(times(value(2.001), t))), F, form, request)).toBe(false)
		expect(satisfies(times(value(3.01), exp(times(value(2), t))), F, form, request)).toBe(false)
	})

	test('refuses a solution with no value where it is checked', () => {
		const unknownCall: SymNode = { type: 'call', name: 'GAMMA', args: [t] }
		expect(treeValue(unknownCall, { t: 1 })).toBeNaN()
		expect(satisfies(unknownCall, F, form, { ...request, initial: null })).toBe(false)
	})
})
