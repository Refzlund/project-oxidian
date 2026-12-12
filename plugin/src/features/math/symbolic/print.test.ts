import { describe, expect, test } from 'bun:test'
import { complex } from '../value'
import type { SymNode } from './node'
import { noteSyntax, productSeparator, writesImplicitProducts } from './print'

/*
	Products written as the Maths notation task reads them (`6 $x^2`, `($x - 2)($x - 3)`). The round-trip
	tests (`arrange.test.ts`, `symbolic.test.ts`, `functions/symbolic.test.ts`) hold the printer to what the
	parser reads.
*/

const num = (value: number): SymNode => ({ type: 'value', value })
const sym = (name: string): SymNode => ({ type: 'symbol', name })
const bin = (op: '+' | '-' | '*' | '/' | '^', left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op, left, right })
const call = (name: string, ...args: SymNode[]): SymNode => ({ type: 'call', name, args })

const style = { number: String, scalar: String, symbol: (name: string) => `$${name}`, spaced: false }

/** What goes between `left` and `right` with implicit products on, each part written as the printer brackets it. */
function between(left: SymNode, right: SymNode): string {
	const text = (node: SymNode, bracket: boolean) => (bracket ? `(${noteSyntax(node, style)})` : noteSyntax(node, style))
	const bracketed = (node: SymNode, isRight: boolean) => node.type === 'binary' && (node.op === '+' || node.op === '-' || (isRight && (node.op === '*' || node.op === '/')))
	return productSeparator(left, text(left, bracketed(left, false)), right, text(right, bracketed(right, true)), true)
}

describe('implicit products, as Maths notation reads them', () => {
	test('a space before an unknown or its power, after a number, an unknown, a power or a bracket', () => {
		expect(between(num(6), bin('^', sym('x'), num(2)))).toBe(' ')
		expect(between(num(-3), sym('x'))).toBe(' ')
		expect(between(sym('x'), sym('y'))).toBe(' ')
		expect(between(bin('^', sym('x'), num(2)), sym('y'))).toBe(' ')
		expect(between(bin('+', sym('x'), num(1)), sym('y'))).toBe(' ')
		expect(between(bin('*', num(5), sym('x')), sym('y'))).toBe(' ')
	})

	test('nothing before a bracket after a number, an unknown or a bracket; never after a power', () => {
		expect(between(num(2), bin('+', sym('x'), num(1)))).toBe('')
		expect(between(bin('-', sym('x'), num(2)), bin('-', sym('x'), num(3)))).toBe('')
		expect(between(sym('x'), bin('+', sym('x'), num(1)))).toBe('')
		expect(between(bin('^', sym('x'), num(2)), bin('+', sym('x'), num(1)))).toBe(' * ')
	})

	test('` * ` everywhere else: before a function call or a number, after 2i', () => {
		expect(between(num(2), call('SQRT', sym('x')))).toBe(' * ')
		expect(between(sym('x'), call('SIN', sym('x')))).toBe(' * ')
		expect(between(sym('x'), num(2))).toBe(' * ')
		expect(between({ type: 'value', value: complex(0, 2) }, sym('x'))).toBe(' * ')
	})

	test('on, as Maths notation is on `next`; off, every product would keep its `*`', () => {
		expect(writesImplicitProducts).toBe(true)
		expect(noteSyntax(bin('*', num(6), bin('^', sym('x'), num(2))), style)).toBe('6 $x^2')
		expect(productSeparator(num(6), '6', sym('x'), '$x', false)).toBe(' * ')
	})

	test('a sign joins as its number does: `-2.5($x + 1)`, as the parser reads it back', () => {
		const negated = { type: 'unary', op: '-', operand: num(2.5) } as const
		expect(noteSyntax(bin('*', negated, bin('+', sym('x'), num(1))), style)).toBe('-2.5($x + 1)')
		expect(noteSyntax(bin('*', negated, sym('x')), style)).toBe('-2.5 $x')
	})
})
