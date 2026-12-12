import { describe, expect, test } from 'bun:test'
import { parseTypedInput, readTypedInput } from './typed-maths'

describe('typed maths', () => {
	test.each([
		['$\\frac12$', 0.5],
		['$$\\sqrt{4}$$', 2],
		['  $2\\pi$ ', 2 * Math.PI],
		['$-\\frac{3}{4}$', -0.75],
		['$3\\times10^{8}$', 3e8],
		['$5$', 5],
		// Any formula Calculate LaTeX works out at once, as in a note.
		['$\\sqrt{16}+2^3$', 12],
		['$\\sin\\frac{\\pi}{2}$', 1]
	])('%s is the number it works out to, with no format of its own', (input, value) => {
		const literal = parseTypedInput(input)
		expect(literal.value as number).toBeCloseTo(value, 12)
		expect(literal.format).toBeUndefined()
	})

	test.each([
		// Variables: typed maths reads none, so it has no answer.
		'$x$',
		'$\\alpha$',
		'$x^2 + 1$',
		'$\\{\\{A1\\}\\}$',
		// No plain number for an answer: a unit, a comparison, a complex number, an exact fraction, an error.
		'$5\\,\\mathrm{km}$',
		'$1 < 2$',
		'$i$',
		'$\\operatorname{EXACTLY}(\\frac13)$',
		'$\\frac10$',
		'$\\infty$',
		// Calculus with no maths engine running, as here: no answer. With one, it waits (`typed-calculus.test.ts`).
		'$\\int_0^2 x\\,dx$',
		'$\\sum_{k=1}^{4} k$',
		// Not wholly one formula as a note reads it.
		'$a$ and $b$',
		'$ 5 $',
		'$5 and $6',
		'$\\frac12$ each'
	])('%s stays text', (input) => {
		expect(parseTypedInput(input)).toEqual({ value: input })
	})

	test('a price is still an amount, and a leading quote keeps maths text', () => {
		expect(parseTypedInput('$5')).toEqual({ value: 5, format: { kind: 'currency', currency: 'USD', decimals: 2 } })
		expect(parseTypedInput("'$\\frac12$")).toEqual({ value: '$\\frac12$', format: { kind: 'text' } })
	})
})

describe('a cell input as typed maths', () => {
	test('read inside the emphasis round it, as readLiteral reads the rest', () => {
		expect(readTypedInput('**$\\frac12$**')).toEqual({ value: 0.5 })
		expect(readTypedInput('$\\frac12$')).toEqual({ value: 0.5 })
		expect(readTypedInput('**$x$**')).toEqual({ value: '$x$' })
		expect(readTypedInput('**12%**')).toEqual({ value: 0.12, format: { kind: 'percent', decimals: 0 } })
		expect(readTypedInput(undefined)).toEqual({ value: null })
		expect(readTypedInput('')).toEqual({ value: null })
	})
})
