import { describe, expect, test } from 'bun:test'
import { parseLiteral, wholeMaths } from './literal'

describe('typed input', () => {
	test.each([
		['1234.5', 1234.5, undefined],
		['-3', -3, undefined],
		['.5', 0.5, undefined],
		['01234', 1234, undefined],
		['1,234.5', 1234.5, { kind: 'number', grouping: true, decimals: 1 }],
		['1e3', 1000, { kind: 'scientific' }],
		['12%', 0.12, { kind: 'percent', decimals: 0 }],
		['7%', 0.07, { kind: 'percent', decimals: 0 }],
		['12.5%', 0.125, { kind: 'percent', decimals: 1 }],
		['$5', 5, { kind: 'currency', currency: 'USD', decimals: 2 }],
		['-€1,200.50', -1200.5, { kind: 'currency', currency: 'EUR', decimals: 2 }],
		['2026-12-10', 46366, { kind: 'date' }],
		['2026/12/10', 46366, { kind: 'date' }],
		['10/12/2026', 46366, { kind: 'date' }],
		['10.12.2026', 46366, { kind: 'date' }],
		['10-12-26', 46366, { kind: 'date' }],
		['12/25/2026', 46381, { kind: 'date' }],
		['10 Dec 2026', 46366, { kind: 'date' }],
		['December 10, 2026', 46366, { kind: 'date' }],
		['13:45', 0.5729166666666666, { kind: 'time' }],
		['1:45 PM', 0.5729166666666666, { kind: 'time' }],
		['12:00 am', 0, { kind: 'time' }],
		['36:00', 1.5, { kind: 'duration' }],
		['2026-12-10 18:00', 46366.75, { kind: 'datetime' }],
		['2026-12-10T06:00:00', 46366.25, { kind: 'datetime' }]
	])('%s', (input, value, format) => {
		const literal = parseLiteral(input)
		expect(literal.value as number).toBeCloseTo(value, 12)
		expect(literal.format).toEqual(format as never)
	})

	test('text, booleans and blanks', () => {
		expect(parseLiteral(undefined)).toEqual({ value: null })
		expect(parseLiteral('')).toEqual({ value: null })
		expect(parseLiteral('TRUE')).toEqual({ value: true })
		expect(parseLiteral('false')).toEqual({ value: false })
		expect(parseLiteral("'12")).toEqual({ value: '12', format: { kind: 'text' } })
		expect(parseLiteral('hello')).toEqual({ value: 'hello' })
		expect(parseLiteral('1,23')).toEqual({ value: '1,23' })
		expect(parseLiteral('2026-02-30')).toEqual({ value: '2026-02-30' })
		expect(parseLiteral('13/13/2026')).toEqual({ value: '13/13/2026' })
		expect(parseLiteral('25:61')).toEqual({ value: '25:61' })
		expect(parseLiteral('$total')).toEqual({ value: '$total' })
	})
})

describe('typed maths', () => {
	test.each([
		['$\\frac12$', 0.5],
		['$$\\sqrt{4}$$', 2],
		['  $2\\pi$ ', 2 * Math.PI],
		['$-\\frac{3}{4}$', -0.75],
		['$3\\times10^{8}$', 3e8],
		['$5$', 5]
	])('%s is the number it works out to, with no format of its own', (input, value) => {
		const literal = parseLiteral(input)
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
		expect(parseLiteral(input)).toEqual({ value: input })
	})

	test('a price is still an amount, and a leading quote keeps maths text', () => {
		expect(parseLiteral('$5')).toEqual({ value: 5, format: { kind: 'currency', currency: 'USD', decimals: 2 } })
		expect(parseLiteral("'$\\frac12$")).toEqual({ value: '$\\frac12$', format: { kind: 'text' } })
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
