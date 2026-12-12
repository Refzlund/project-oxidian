import { describe, expect, test } from 'bun:test'
import { complex, exact } from '../value'
import type { SymNode } from './node'
import { numericScale, numericValue, size, type Parts } from './numeric'

/*
	Trees worked out in complex floating point: SOLVE's check of every root. Each function is compared with
	its value from Math (on its real domain) or with a known complex value, so a wrong formula can't pass.
*/

const num = (value: number): SymNode => ({ type: 'value', value })
const x: SymNode = { type: 'symbol', name: 'x' }
const call = (name: string, ...args: SymNode[]): SymNode => ({ type: 'call', name, args })
const bin = (op: '+' | '-' | '*' | '/' | '^', left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op, left, right })

/** The tree's value at x = `at` (a real number or complex parts). */
const at = (node: SymNode, value: number | Parts): Parts | null => numericValue(node, new Map([['x', typeof value === 'number' ? { re: value, im: 0 } : value]]))

/** Whether two complex values agree to about 12 digits. */
const close = (a: Parts | null, b: Parts) => a !== null && size({ re: a.re - b.re, im: a.im - b.im }) <= 1e-12 * Math.max(1, size(b))

describe('arithmetic and constants', () => {
	test('the operators in complex arithmetic, with exact and complex constants', () => {
		expect(at(bin('+', bin('^', x, num(2)), num(1)), { re: 0, im: 1 })).toEqual({ re: 0, im: 0 })
		expect(close(at(bin('/', { type: 'value', value: exact(1n, 3n) }, x), 2), { re: 1 / 6, im: 0 })).toBe(true)
		expect(close(at(bin('*', { type: 'value', value: complex(0, 1) }, x), 3), { re: 0, im: 3 })).toBe(true)
		expect(close(at({ type: 'unary', op: '-', operand: x }, 4), { re: -4, im: 0 })).toBe(true)
		expect(close(at(call('PI'), 0), { re: Math.PI, im: 0 })).toBe(true)
	})

	test('no value where the tree has none: a pole, a logarithm of 0, an unknown missing, a function it doesn’t know, text', () => {
		expect(at(bin('/', num(1), x), 0)).toBeNull()
		expect(at(call('LN', x), 0)).toBeNull()
		expect(numericValue(bin('+', x, { type: 'symbol', name: 'y' }), new Map([['x', { re: 1, im: 0 }]]))).toBeNull()
		expect(at(call('ROUND', x), 1)).toBeNull()
		expect(at({ type: 'value', value: 'a' }, 1)).toBeNull()
		expect(at(bin('^', num(10), x), 400)).toBeNull()
	})
})

describe('every function a tree may hold, as Math has it on its real domain', () => {
	const real: [string, (value: number) => number, number][] = [
		['SIN', Math.sin, 0.7],
		['COS', Math.cos, 0.7],
		['TAN', Math.tan, 0.7],
		['SEC', (v) => 1 / Math.cos(v), 0.7],
		['CSC', (v) => 1 / Math.sin(v), 0.7],
		['COT', (v) => 1 / Math.tan(v), 0.7],
		['ASIN', Math.asin, 0.3],
		['ACOS', Math.acos, 0.3],
		['ATAN', Math.atan, 1.7],
		['ACOT', (v) => Math.atan(1 / v), 1.7],
		['SINH', Math.sinh, 0.7],
		['COSH', Math.cosh, 0.7],
		['TANH', Math.tanh, 0.7],
		['SECH', (v) => 1 / Math.cosh(v), 0.7],
		['CSCH', (v) => 1 / Math.sinh(v), 0.7],
		['COTH', (v) => 1 / Math.tanh(v), 0.7],
		['ASINH', Math.asinh, 1.7],
		['ACOSH', Math.acosh, 1.7],
		['ATANH', Math.atanh, 0.3],
		['ACOTH', (v) => Math.atanh(1 / v), 1.7],
		['EXP', Math.exp, 0.7],
		['LN', Math.log, 1.7],
		['LOG10', Math.log10, 1.7],
		['SQRT', Math.sqrt, 1.7],
		['ABS', Math.abs, -1.7]
	]
	for (const [name, expected, value] of real) {
		test(`${name}(${value})`, () => expect(close(at(call(name, x), value), { re: expected(value), im: 0 })).toBe(true))
	}

	test('LOG with and without its base, POWER', () => {
		expect(close(at(call('LOG', x), 1000), { re: 3, im: 0 })).toBe(true)
		expect(close(at(call('LOG', x, num(2)), 8), { re: 3, im: 0 })).toBe(true)
		expect(close(at(call('POWER', x, num(3)), 2), { re: 8, im: 0 })).toBe(true)
	})
})

describe('principal values off the real line, as nerdamer and the IM functions take them', () => {
	test('√-4 is 2i, ln(-1) is iπ, asin(2) is π/2 - i ln(2 + √3)', () => {
		expect(close(at(call('SQRT', x), -4), { re: 0, im: 2 })).toBe(true)
		expect(close(at(call('LN', x), -1), { re: 0, im: Math.PI })).toBe(true)
		expect(close(at(call('ASIN', x), 2), { re: Math.PI / 2, im: -Math.log(2 + Math.sqrt(3)) })).toBe(true)
	})

	test('each inverse undoes its function at a complex point', () => {
		const z = { re: 0.4, im: 0.3 }
		for (const [fn, inverse] of [
			['SIN', 'ASIN'],
			['COS', 'ACOS'],
			['TAN', 'ATAN'],
			['SINH', 'ASINH'],
			['COSH', 'ACOSH'],
			['TANH', 'ATANH'],
			['COT', 'ACOT'],
			['COTH', 'ACOTH']
		]) {
			expect([fn, close(at(call(fn, call(inverse, x)), z), z)]).toEqual([fn, true])
		}
	})
})

describe('the rounding a value can carry (what a root is checked against)', () => {
	/** The tree's rounding bound at x = `value`. */
	const boundAt = (node: SymNode, value: number) => numericScale(node, new Map([['x', { re: value, im: 0 }]]))
	const quadratic = bin('+', bin('-', bin('^', x, num(2)), bin('*', num(100000), x)), num(7))

	test('a whole constant is exact; the unknown rounds as its size', () => {
		expect(boundAt(bin('-', x, num(1)), 1)).toBe(1)
		expect(boundAt(bin('-', x, exactNode(1n)), 1)).toBe(1)
		expect(boundAt(bin('-', x, num(0.1)), 0.1)).toBeCloseTo(0.2, 12)
	})

	test('large terms that cancel carry their own size, though the value is near 0', () => {
		const bound = boundAt(quadratic, 99999.99993)!
		expect(bound).toBeGreaterThan(1e10)
		expect(bound).toBeLessThan(1e11)
	})

	test('a product of small factors is held to its small size, not to its factors’ terms, nor to its own value', () => {
		// Each factor is 5e-4 and carries its terms' rounding, about 1000 and 2000: scaled by the other, 0.5 and 1.
		const product = bin('*', bin('-', x, num(1000)), bin('-', x, num(1000.001)))
		expect(boundAt(product, 1000.0005)).toBeLessThan(10)
		expect(boundAt(product, 1000.0005)).toBeGreaterThan(1)
	})

	test('a power carries its base’s rounding through its slope, and its exponent’s through ln of the base', () => {
		// x³ at 2: 3·8/2 times x's rounding (2), plus its own 8.
		expect(boundAt(bin('^', x, exactNode(3n)), 2)).toBeCloseTo(32, 9)
		// 2^x at 3: ln 2 · 8 times x's rounding (3), plus its own 8.
		expect(boundAt(bin('^', exactNode(2n), x), 3)).toBeCloseTo(Math.LN2 * 24 + 8, 9)
		// x² at 0 has no slope to pass on, nor a logarithm.
		expect(boundAt(bin('^', x, exactNode(2n)), 0)).toBe(0)
	})

	test('a function passes on its argument’s rounding through its slope', () => {
		expect(boundAt(call('SIN', quadratic), 99999.99993)).toBeGreaterThan(1e10)
		expect(boundAt(call('EXP', x), 10)).toBeCloseTo(11 * Math.exp(10), -2)
		expect(boundAt(call('SIN', x), Math.PI)).toBeCloseTo(Math.PI, 6)
	})

	test('none where the tree has no value', () => {
		expect(boundAt(bin('/', num(1), x), 0)).toBeNull()
		expect(numericScale(x, new Map())).toBeNull()
	})
})

/** An exact whole number as a tree's constant, as SOLVE's trees hold written numbers. */
function exactNode(value: bigint): SymNode {
	return { type: 'value', value: exact(value) }
}
