import { describe, expect, test } from 'bun:test'
import { complex, dateValue, exact, quantity } from '../value'
import type { SymNode } from './node'
import { crossesToNerdamer, readNerdamer, UnreadableAnswer, writeNerdamer, writeProblem, writeWithNames } from './nerdamer-syntax'

/*
	Writing a tree as nerdamer's text and reading nerdamer's answers back, without nerdamer: what nerdamer
	itself does with the text is `engines/jobs/nerdamer.test.ts`'s.
*/

const num = (value: number): SymNode => ({ type: 'value', value })
const sym = (name: string): SymNode => ({ type: 'symbol', name })
const bin = (op: '+' | '-' | '*' | '/' | '^', left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op, left, right })
const call = (name: string, ...args: SymNode[]): SymNode => ({ type: 'call', name, args })
const neg = (operand: SymNode): SymNode => ({ type: 'unary', op: '-', operand })

describe('writing', () => {
	test('unknowns become v0, v1… in the order of their names, whatever the names are', () => {
		const tree = bin('+', bin('*', sym('rate'), sym('e')), bin('^', sym('x²'), num(2)))
		expect(writeNerdamer(tree)).toEqual({ text: '((v1*v0)+(v2^2))', names: ['e', 'rate', 'x²'] })
	})

	test('every part is bracketed, so nerdamer never has to agree with our precedence', () => {
		expect(writeNerdamer(neg(bin('^', sym('x'), num(2)))).text).toBe('(-(v0^2))')
		expect(writeNerdamer(bin('-', sym('a'), bin('-', sym('b'), sym('c')))).text).toBe('(v0-(v1-v2))')
	})

	test('constants: a negative number bracketed, exact fractions and big integers whole, complex numbers with i', () => {
		expect(writeNerdamer(num(-2.5)).text).toBe('(-2.5)')
		expect(writeNerdamer(num(-0)).text).toBe('0')
		expect(writeNerdamer(num(1e21)).text).toBe('1e+21')
		expect(writeNerdamer({ type: 'value', value: exact(-1n, 3n) }).text).toBe('(-1/3)')
		expect(writeNerdamer({ type: 'value', value: exact(2n ** 70n) }).text).toBe(`(${2n ** 70n})`)
		expect(writeNerdamer({ type: 'value', value: complex(3, -4) }).text).toBe('((3)+(-4)*i)')
		expect(writeNerdamer({ type: 'value', value: null }).text).toBe('0')
	})

	test('functions under nerdamer’s names: LN is log, LOG has base 10 unless given one, POWER and PI by hand', () => {
		expect(writeNerdamer(call('SIN', sym('x'))).text).toBe('sin(v0)')
		expect(writeNerdamer(call('LN', sym('x'))).text).toBe('log(v0)')
		expect(writeNerdamer(call('LOG', sym('x'))).text).toBe('log(v0,10)')
		expect(writeNerdamer(call('LOG', sym('x'), num(2))).text).toBe('log(v0,2)')
		expect(writeNerdamer(call('LOG10', sym('x'))).text).toBe('log(v0,10)')
		expect(writeNerdamer(call('POWER', sym('x'), num(3))).text).toBe('(v0^3)')
		expect(writeNerdamer(call('PI')).text).toBe('pi')
	})

	test('what can’t be written says why, and the writer refuses it too', () => {
		expect(writeProblem(bin('+', sym('x'), { type: 'value', value: 'a' }))).toBe('"a" is text, which can\'t be part of an expression.')
		expect(writeProblem({ type: 'value', value: true })).toBe("TRUE can't be part of an expression.")
		expect(writeProblem({ type: 'value', value: quantity(5, 'km') })).toBe("A quantity can't be part of an expression.")
		expect(writeProblem({ type: 'value', value: dateValue(1, 'date') })).toBe("A date can't be part of an expression.")
		expect(writeProblem(num(Number.POSITIVE_INFINITY))).toBe("Infinity isn't a number an expression can hold.")
		expect(writeProblem(call('ROUND', sym('x'), num(2)))).toStartWith("ROUND can't be worked with symbolically around an unknown. These can: ABS, ACOS,")
		expect(writeProblem(call('SIN', sym('x'), num(2)))).toStartWith('SIN can')
		expect(() => writeNerdamer(call('ROUND', sym('x')))).toThrow('ROUND can')
		expect(writeProblem(bin('*', call('SQRT', sym('x')), { type: 'value', value: exact(1n, 2n) }))).toBeNull()
	})

	test('which functions cross, with how many arguments', () => {
		expect(crossesToNerdamer('SIN', 1)).toBe(true)
		expect(crossesToNerdamer('SIN', 2)).toBe(false)
		expect(crossesToNerdamer('LOG', 2)).toBe(true)
		expect(crossesToNerdamer('LOG', 3)).toBe(false)
		expect(crossesToNerdamer('PI', 0)).toBe(true)
		expect(crossesToNerdamer('ROUND', 1)).toBe(false)
	})

	test('a part sent back uses the names already given, and an unknown not among them is refused', () => {
		expect(writeWithNames(bin('*', sym('y'), sym('x')), ['x', 'y'])).toBe('(v1*v0)')
		expect(() => writeWithNames(sym('z'), ['x'])).toThrow('The unknown $z has no name for nerdamer.')
	})
})

describe('reading', () => {
	test('nerdamer’s precedence: a sign binds less than ^, ^ from right to left, an exponent may carry a sign', () => {
		expect(readNerdamer('-v0^2', ['x'])).toEqual(neg(bin('^', sym('x'), num(2))))
		expect(readNerdamer('v0^2^3', ['x'])).toEqual(bin('^', sym('x'), bin('^', num(2), num(3))))
		expect(readNerdamer('v0^-1', ['x'])).toEqual(bin('^', sym('x'), neg(num(1))))
		expect(readNerdamer('8+12*v0-v0/2', ['x'])).toEqual(bin('-', bin('+', num(8), bin('*', num(12), sym('x'))), bin('/', sym('x'), num(2))))
		expect(readNerdamer('-(1+v0)*(-1+v0)', ['x'])).toEqual(bin('*', neg(bin('+', num(1), sym('x'))), bin('+', neg(num(1)), sym('x'))))
	})

	test('numbers: integers exact past 2^53, decimals and E notation as floats', () => {
		expect(readNerdamer('9007199254740991', [])).toEqual(num(9007199254740991))
		expect(readNerdamer('9007199254740993', [])).toEqual({ type: 'value', value: exact(9007199254740993n) })
		expect(readNerdamer('1.5', [])).toEqual(num(1.5))
		expect(readNerdamer('1e-7', [])).toEqual(num(1e-7))
	})

	test('constants and functions: e as EXP(1), pi as PI(), i as the imaginary unit, log as LN', () => {
		expect(readNerdamer('e^v0', ['x'])).toEqual(bin('^', call('EXP', num(1)), sym('x')))
		expect(readNerdamer('pi', [])).toEqual(call('PI'))
		expect(readNerdamer('2*i', [])).toEqual(bin('*', num(2), { type: 'value', value: complex(0, 1) }))
		expect(readNerdamer('log(v0)*abs(v1)', ['x', 'y'])).toEqual(bin('*', call('LN', sym('x')), call('ABS', sym('y'))))
		expect(readNerdamer('sqrt(v0)+exp(v0)', ['x'])).toEqual(bin('+', call('SQRT', sym('x')), call('EXP', sym('x'))))
	})

	test('the calculus answers’ functions: ERF and SIGN both ways, FACT read back only', () => {
		// ∫ e^(-x²) is (1/2)·√π·erf(x); D(ABS($x)) is sign(x); PRODUCTOF($k, $k, 1, $n) is fact(n).
		expect(readNerdamer('erf(v0)*sign(v0)', ['x'])).toEqual(bin('*', call('ERF', sym('x')), call('SIGN', sym('x'))))
		expect(readNerdamer('fact(v0)', ['n'])).toEqual(call('FACT', sym('n')))
		expect(crossesToNerdamer('ERF', 1)).toBe(true)
		expect(crossesToNerdamer('SIGN', 1)).toBe(true)
		// Sheets' two-argument ERF (between two bounds) isn't nerdamer's erf; FACT truncates where `fact` is Γ(x + 1).
		expect(crossesToNerdamer('ERF', 2)).toBe(false)
		expect(crossesToNerdamer('FACT', 1)).toBe(false)
	})

	test('what Oxidian can’t read fails with the answer named, never a guess', () => {
		expect(() => readNerdamer('[1, 2]', [])).toThrow("nerdamer answered [1, 2], which Oxidian can't read.")
		// The sine integral nerdamer answers for ∫ sin(x)/x: Sheets has no Si.
		expect(() => readNerdamer('Si(v0)', ['x'])).toThrow('nerdamer answered with Si(…), which Oxidian has no function for.')
		// As its own error type, so a caller can take it as no answer and still see a bug of its own.
		expect(() => readNerdamer('Si(v0)', ['x'])).toThrow(UnreadableAnswer)
		expect(() => readNerdamer('Infinity', [])).toThrow('with Infinity')
		expect(() => readNerdamer('v3', ['x'])).toThrow('with v3')
		expect(() => readNerdamer('(v0', ['x'])).toThrow("can't read")
		expect(() => readNerdamer('v0)', ['x'])).toThrow("can't read")
	})

	test('a tree written and read back is the same tree, names and all', () => {
		const tree = bin('+', bin('*', call('SIN', sym('θ')), bin('^', sym('rate'), num(2))), call('SQRT', sym('x²')))
		const written = writeNerdamer(tree)
		expect(readNerdamer(written.text, written.names)).toEqual(tree)
	})
})
