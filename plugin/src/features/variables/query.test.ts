import { describe, expect, test } from 'bun:test'
import { findQuery, renderedEndsWith } from './query'

describe('renderedEndsWith', () => {
	test('matches rendered text, ignoring spacing and escapes', () => {
		expect(renderedEndsWith('Total: 2 + 2 =', '2 + 2')).toBe(true)
		expect(renderedEndsWith('$result = $variable + 5 = ', '\\$variable + 5')).toBe(true)
		expect(renderedEndsWith('2+2=', '2 + 2')).toBe(true)
		expect(renderedEndsWith('3 + 3 =', '2 + 3')).toBe(false)
		expect(renderedEndsWith('2 + 2', '2 + 2')).toBe(false)
		// `**… = **` isn't rendered as bold, so the asterisks stay in the text.
		expect(renderedEndsWith('**$result = $variable + 5 = **', '$variable + 5')).toBe(true)
	})
})

const expr = (line: string) => findQuery(line)?.expression ?? null

describe('findQuery', () => {
	test('simple maths, with and without a space after =', () => {
		expect(findQuery('2 + 2 =')).toEqual({ expression: '2 + 2', expressionStart: 0, equals: 6, answerAt: 7, needsSpace: true })
		expect(findQuery('2 + 2 = ')).toMatchObject({ answerAt: 8, needsSpace: false })
		expect(expr('(1 + 2) * 3 =')).toBe('(1 + 2) * 3')
	})

	test('variables and references', () => {
		expect(expr('$variable + 5 =')).toBe('$variable + 5')
		expect(expr('$x =')).toBe('$x')
		expect(expr('\\$x * 2 =')).toBe('\\$x * 2')
		expect(expr('{{Prices$base}} * 2 =')).toBe('{{Prices$base}} * 2')
	})

	test('inside a sentence: the longest stretch of maths', () => {
		expect(expr('I had 3 apples and 2 + 2 =')).toBe('2 + 2')
		expect(expr('Total: $price * $qty =')).toBe('$price * $qty')
		expect(expr('The year 2026 - 1998 =')).toBe('2026 - 1998')
	})

	test('inside a bold assignment', () => {
		const q = findQuery('**$result = $variable + 5 = **')!
		expect(q.expression).toBe('$variable + 5')
		expect(q.answerAt).toBe(28)
		expect(q.needsSpace).toBe(false)
	})

	test('markdown around it', () => {
		expect(expr('- 3 + 5 =')).toBe('3 + 5')
		expect(expr('-3 + 5 =')).toBe('-3 + 5')
		expect(expr('> 1. **2 * 21 =**')).toBe('2 * 21')
		expect(expr('## 10 / 4 =')).toBe('10 / 4')
		expect(expr('| a | 6 * 7 = |')).toBe('6 * 7')
	})

	test('not a calculation', () => {
		expect(expr('Version 1.2 =')).toBeNull()
		expect(expr('a = b =')).toBeNull()
		expect(expr('x == ')).toBeNull()
		expect(expr('2 + 2 = 4')).toBeNull()
		expect(expr('2026-12-08 =')).toBeNull()
		expect(expr('abc12 + 3 =')).toBeNull()
		expect(expr('=')).toBeNull()
		expect(expr('costs $5 + $3 =')).toBeNull()
		expect(expr('abc - 3 =')).toBeNull()
	})

	test('a negative number after text', () => {
		expect(expr('Total: -3 + 5 =')).toBe('-3 + 5')
	})
})
