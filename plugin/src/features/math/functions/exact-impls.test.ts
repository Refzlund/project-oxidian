/*
	The exact implementations: each one's exact answer, and that it hands everything it can't do exactly to
	the function's usual implementation, so Sheets' errors and float answers come out word for word.
*/

import { describe, expect, test } from 'bun:test'
import { callDefinition, type EvalContext } from '../../sheets/engine/evaluate'
import type { Binder } from '../../sheets/engine/functions/definition'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import { err, type Value } from '../../sheets/engine/values'
import { quantity, exact, isRich } from '../value'
import { exactText } from '../value-text'
import { exactFunctionNames, maxExactFactorial } from './exact-impls'

/** A context with nothing outside it, in exact mode or not. */
function context(exactMode: boolean): EvalContext {
	return {
		sheetId: null,
		row: 0,
		col: 0,
		sheet: () => err('#REF!'),
		range: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[null]] }),
		dynamicRange: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[null]] }),
		isFormula: () => false,
		namedRange: () => undefined,
		variable: () => err('#NAME?'),
		reference: () => err('#REF!'),
		now: () => new Date(0),
		random: () => 0.5,
		...(exactMode && { exact: true })
	}
}

/** Calls a function with values already worked out, in exact mode (or not). */
function call(name: string, args: Value[], exactMode = true): Value {
	const definition = functionDefinitions.get(name)
	if (!definition) throw new Error(`No function ${name}`)
	const nodes = args.map((_, i) => ({ type: 'number' as const, value: i, start: 0, end: 1 }))
	const bind: Binder = { variable: () => undefined, value: (node) => (node.type === 'number' ? args[node.value] : null), exactly: () => null }
	return callDefinition(definition, nodes, bind, context(exactMode))
}

/** A value as comparable text: exact text for a rich value, else the value. */
function shown(value: Value): unknown {
	if (Array.isArray(value)) return value.map((row) => row.map(shown))
	return isRich(value) ? `exact ${exactText(value)}` : value
}

const third = exact(1n, 3n)
const sixth = exact(1n, 6n)

describe('every exact implementation belongs to a function that takes values', () => {
	test('each name is a registered function, and has its exact implementation attached', () => {
		for (const name of exactFunctionNames) {
			const definition = functionDefinitions.get(name)
			expect(definition?.call).toBe('values')
			expect(definition && 'exact' in definition && typeof definition.exact).toBe('function')
		}
		expect(exactFunctionNames).toEqual(['SUM', 'PRODUCT', 'MIN', 'MAX', 'AVERAGE', 'GCD', 'LCM', 'ABS', 'INT', 'MOD', 'QUOTIENT', 'POWER', 'FACT', 'COMBIN'])
	})
})

describe('exact answers', () => {
	const cases: [string, Value[], unknown][] = [
		['SUM', [third, sixth, 1], 'exact 3/2'],
		['SUM', [[[third, 'text'], [true, sixth]]], 'exact 1/2'],
		['SUM', [[['only text']]], 'exact 0'],
		['PRODUCT', [third, 3, exact(7n, 2n)], 'exact 7/2'],
		['MIN', [third, sixth, 1], 'exact 1/6'],
		['MAX', [[[third, sixth]], exact(-1n)], 'exact 1/3'],
		['AVERAGE', [third, sixth], 'exact 1/4'],
		['GCD', [exact(2n ** 70n), 2 ** 40 * 3], `exact ${2n ** 40n}`],
		['LCM', [4, 6, exact(10n)], 'exact 60'],
		['ABS', [exact(-7n, 2n)], 'exact 7/2'],
		['INT', [exact(-7n, 2n)], 'exact -4'],
		['INT', [exact(7n, 2n)], 'exact 3'],
		['MOD', [exact(-7n, 2n), 2], 'exact 1/2'],
		['MOD', [exact(7n, 2n), -2], 'exact -1/2'],
		['QUOTIENT', [exact(-7n, 2n), 1], 'exact -3'],
		['POWER', [exact(2n, 3n), 10], 'exact 1024/59049'],
		['FACT', [exact(51n, 2n)], 'exact 15511210043330985984000000'],
		['FACT', [25], 'exact 15511210043330985984000000'],
		['COMBIN', [100, 50], 'exact 100891344545564193334812497256']
	]
	test.each(cases)('%s of %p', (name, args, expected) => {
		expect(shown(call(name, args))).toEqual(expected)
	})

	test('a per-cell function works over an array cell by cell, as its usual one does', () => {
		expect(shown(call('FACT', [[[20, 21]]]))).toEqual([['exact 2432902008176640000', 'exact 51090942171709440000']])
	})
})

describe('what it can’t do exactly, the usual implementation answers', () => {
	const cases: [string, Value[]][] = [
		// A fraction-valued float makes the answer a float, as in arithmetic.
		['SUM', [third, 0.5]],
		['FACT', [2.5]],
		// Sheets' own refusals, with Sheets' wording.
		['FACT', [-1]],
		['MOD', [third, 0]],
		['QUOTIENT', [1, 0]],
		['POWER', [0, -1]],
		['POWER', [2, third]],
		['COMBIN', [3, 5]],
		['GCD', [-4, 6]],
		// No numbers at all: Sheets' own answer (#DIV/0!, 0, 0).
		['AVERAGE', [[['only text']]]],
		['MIN', [[['only text']]]],
		['PRODUCT', [[['only text']]]],
		// Other kinds keep their own rules (a quantity is its amount; two units can't be added).
		['SUM', [quantity(5, 'km'), 1]],
		['SUM', [quantity(5, 'km'), quantity(1, 'mi')]],
		// Text that isn't a number.
		['ABS', ['many']],
		['SUM', ['many']]
	]
	test.each(cases)('%s of %p', (name, args) => {
		expect(shown(call(name, args))).toEqual(shown(call(name, args, false)))
	})

	test('an error argument is that error', () => {
		expect(call('SUM', [[[1, err('#N/A')]]])).toEqual(err('#N/A'))
		expect(call('FACT', [err('#REF!')])).toEqual(err('#REF!'))
	})
})

describe('the limits that keep typing smooth', () => {
	test(`FACT works up to ${maxExactFactorial} out while typing; past it a job does, until the answer is too large to show`, () => {
		expect(isRich(call('FACT', [maxExactFactorial]))).toBe(true)
		// No maths engine runs in this file, so the job can't be posted (\`number-theory.test.ts\` runs one).
		expect(call('FACT', [maxExactFactorial + 1])).toMatchObject({ error: '#N/A', message: 'The maths engine isn’t running.' })
		expect(call('FACT', [20000])).toMatchObject({ error: '#NUM!' })
	})

	test('COMBIN works out while typing what its quick bound allows, a job up to the size limit, and #NUM! past it', () => {
		expect(isRich(call('COMBIN', [2 ** 40, 100]))).toBe(true)
		expect(call('COMBIN', [200000, 20000])).toMatchObject({ error: '#N/A' })
		expect(call('COMBIN', [2 ** 40, 10000])).toMatchObject({ error: '#NUM!' })
	})
})
