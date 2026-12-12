import { describe, expect, test } from 'bun:test'
import { parseTypedInput, readTypedInput, wholeMaths } from './typed-maths'

describe('typed maths', () => {
	test.each([
		['$\\frac12$', 0.5],
		['$$\\sqrt{4}$$', 2],
		['  $2\\pi$ ', 2 * Math.PI],
		['$-\\frac{3}{4}$', -0.75],
		['$3\\times10^{8}$', 3e8],
		['$5$', 5]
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

	test('wholeMaths: the LaTeX of text that is one formula, as a note reads it', () => {
		expect(wholeMaths('$\\frac12$')).toBe('\\frac12')
		expect(wholeMaths('$$x^2$$')).toBe('x^2')
		expect(wholeMaths('$\\$budget$')).toBe('\\$budget')
		expect(wholeMaths('$$')).toBeNull()
		expect(wholeMaths('$x$ $y$')).toBeNull()
		expect(wholeMaths('$$a$$ $$b$$')).toBeNull()
		// A `$` before a space, or before a digit, doesn't close maths in a note.
		expect(wholeMaths('$x $')).toBeNull()
		expect(wholeMaths('$x$5$')).toBeNull()
		expect(wholeMaths('x$')).toBeNull()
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
