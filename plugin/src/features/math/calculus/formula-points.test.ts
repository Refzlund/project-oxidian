import { describe, expect, test } from 'bun:test'
import type { Binder } from '../../sheets/engine/functions/definition'
import type { Node } from '../../sheets/engine/parse'
import { err } from '../../sheets/engine/values'
import { busyError } from '../../sheets/model'
import { evaluate, parseStrict } from '../../variables/expression'
import { pointFunction, runPoints, workerCallReading } from './formula-points'

/** The parse tree of note maths text. */
const parsed = (text: string): Node => parseStrict(text)!

/** A binder working arguments out as note maths does, every `$name` unassigned. */
const noteBinder: Binder = {
	variable: () => undefined,
	value: (node) => {
		const result = evaluate(node, { variable: () => ({ error: 'not assigned' }), reference: () => ({ error: 'none' }) })
		return 'error' in result ? err('#VALUE!', result.error) : (result.value as never)
	},
	exactly: () => null
}

describe('a formula of $x at numbers, on the main thread', () => {
	test('the unknown is put in as a number and the formula worked out by the binder', () => {
		const f = pointFunction(parsed('GAMMA($x) + $x'), 'x', noteBinder, 'TEST')
		expect(f.at(5)).toBe(29)
		expect(f.at(0.5)).toBeCloseTo(Math.sqrt(Math.PI) + 0.5, 12)
	})

	test('a point with no value is NaN, and its error is kept for the message', () => {
		const f = pointFunction(parsed('SQRT($x)'), 'x', noteBinder, 'TEST')
		expect(f.at(-1)).toBeNaN()
		expect(f.firstError?.error).toBe('#VALUE!')
	})

	test('the budget: past it, `#NUM!` saying which, never a number', () => {
		const answer = runPoints(() => {
			const f = pointFunction(parsed('$x'), 'x', noteBinder, 'TEST', { maxEvaluations: 10, timeLimitMs: 1000, now: () => 0 })
			for (let i = 0; i < 11; i++) f.at(i)
			return 0
		})
		expect(answer).toEqual({ error: '#NUM!', message: 'TEST needed more than 10 evaluations and stopped.' })
		let clock = 0
		const slow = runPoints(() => {
			const f = pointFunction(parsed('$x'), 'x', noteBinder, 'TEST', { maxEvaluations: 1e6, timeLimitMs: 150, now: () => (clock += 10) })
			for (let i = 0; i < 1000; i++) f.at(i)
			return 0
		})
		expect(slow).toMatchObject({ error: '#NUM!', message: expect.stringContaining('took longer than 150 ms') })
	})

	test('an answer still being worked out stops it at once, pending', () => {
		const job = { key: 'k', state: 'working' as const }
		const pending: Binder = { ...noteBinder, value: () => busyError(job, 'working') }
		expect(runPoints(() => pointFunction(parsed('$x'), 'x', pending, 'TEST').at(1))).toEqual(busyError(job, 'working'))
	})

	test('a worker function reading the unknown is found beforehand; one that doesn’t read it is fine', () => {
		expect(workerCallReading(parsed('GAMMA(SIMPLIFY($x))'), 'x')).toBe('SIMPLIFY')
		expect(workerCallReading(parsed('GAMMA($x) * SIMPLIFY($y)'), 'x')).toBeNull()
		expect(workerCallReading(parsed('GAMMA($x)'), 'x')).toBeNull()
	})
})
