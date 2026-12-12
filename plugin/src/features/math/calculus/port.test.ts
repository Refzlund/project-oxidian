import { describe, expect, test } from 'bun:test'
import { readNerdamer } from '../symbolic/nerdamer-syntax'
import type { SymNode } from '../symbolic/node'
import { exact, isRich } from '../value'
import { freeUnknowns, kindOf, messageText, nerdamerForPeople, trustedDigits, valueAnswer, type NerdamerPort } from './port'

/** A port whose `decimal` is the given float (and `run` unused): `valueAnswer` asks only that. */
const portGiving = (decimal: number): NerdamerPort => ({
	run: () => {
		throw new Error('not asked')
	},
	decimal: () => decimal
})

describe('a value’s answer', () => {
	test('exact while a fraction of at most 15 digits each side; a decimal past it, or when irrational', () => {
		expect(valueAnswer({ type: 'value', value: exact(1n, 3n) }, portGiving(0), false)).toEqual(exact(1n, 3n))
		const huge = exact(10n ** 20n + 1n, 3n)
		expect(valueAnswer({ type: 'value', value: huge }, portGiving(0), false) as number).toBeCloseTo(1e20 / 3, -5)
		const root: SymNode = { type: 'call', name: 'SQRT', args: [{ type: 'call', name: 'PI', args: [] }] }
		expect(valueAnswer(root, portGiving(1.7724538509055159), false)).toBe(1.7724538509055159)
	})

	test('inside EXACTLY the exact form stays; an unknown left keeps it an expression either way', () => {
		const root: SymNode = { type: 'call', name: 'SQRT', args: [{ type: 'call', name: 'PI', args: [] }] }
		const exactly = valueAnswer(root, portGiving(Number.NaN), true)
		expect(isRich(exactly) && exactly.kind).toBe('expression')
		const withUnknown = valueAnswer({ type: 'symbol', name: 'a' }, portGiving(Number.NaN), false)
		expect(isRich(withUnknown) && withUnknown.kind).toBe('expression')
	})

	test('an irrational value with no real decimal is refused, not shown as NaN', () => {
		expect(() => valueAnswer({ type: 'call', name: 'LN', args: [{ type: 'value', value: -1 }] }, portGiving(Number.NaN), false)).toThrow('no real value')
	})
})

describe('helpers', () => {
	test('trustedDigits shows only the digits an error estimate supports', () => {
		expect(trustedDigits(3.14159265358979, 1e-6)).toBe(3.14159)
		expect(trustedDigits(-0.9999999999999937, 1e-13)).toBe(-1)
		expect(trustedDigits(2, 0)).toBe(2)
		expect(trustedDigits(0, 1)).toBe(0)
	})

	test('a kind survives a structured clone, which drops the rich mark `isRich` looks for', () => {
		const cloned = structuredClone(exact(1n, 2n))
		expect(isRich(cloned)).toBe(false)
		expect(kindOf(cloned)).toBe('exact')
		expect(kindOf(3)).toBeNull()
	})

	test('a kept inner integral binds its own unknown inside its integrand, not in its bounds', () => {
		const inner: SymNode = {
			type: 'call',
			name: 'INTEGRAL',
			args: [readNerdamer('v0*v1', ['x', 'y']), { type: 'symbol', name: 'x' }, { type: 'value', value: 0 }, { type: 'symbol', name: 'x' }]
		}
		expect([...freeUnknowns(inner)].sort()).toEqual(['x', 'y'])
		const closed: SymNode = { ...inner, args: [...inner.args.slice(0, 3), { type: 'symbol', name: 'b' }] } as SymNode
		expect([...freeUnknowns(closed)].sort()).toEqual(['b', 'y'])
	})

	test('messages write note syntax, never nerdamer’s private names', () => {
		expect(nerdamerForPeople('Si(v0)+v1', ['x', 'y'])).toBe('Si($x)+$y')
		expect(nerdamerForPeople('v7', ['x'])).toBe('v7')
		expect(messageText({ type: 'value', value: structuredClone(exact(0n)) })).toBe('0')
		expect(messageText({ type: 'binary', op: '-', left: { type: 'symbol', name: 'x' }, right: { type: 'value', value: exact(1n, 2n) } })).toBe('$x - 1/2')
	})
})
