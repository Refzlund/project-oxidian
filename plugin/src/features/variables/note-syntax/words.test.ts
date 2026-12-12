/*
	Questions in words (`words.ts`): the forms read, and that words inside a sentence stay the sentence's.
*/

import { describe, expect, test } from 'bun:test'
import { evaluateNote } from '../evaluate'
import { evaluate, formatValue, parseStrict, type Result } from '../expression'
import { findQuery } from '../query'
import { scan } from '../scan'

const vars: Record<string, unknown> = { rent: 900, list: [2, 4] }

/** What a note text shows, `error …`, or `not maths`. */
function shown(text: string): string {
	const node = parseStrict(text)
	if (!node) return 'not maths'
	const result = evaluate(node, {
		variable: (name): Result => (name in vars ? { value: vars[name] } : { error: `$${name} is not assigned` }),
		reference: () => ({ error: 'none' })
	})
	return 'error' in result ? `error ${result.error}` : formatValue(result.value)
}

describe('fractions in words', () => {
	test.each([
		['half of 150', '75'],
		['Half of 150', '75'],
		['a half of 10', '5'],
		['a third of $rent', '300'],
		['one third of 9', '3'],
		['a quarter of 80', '20'],
		['one quarter of 80', '20'],
		['a fifth of 20', '4'],
		['half of my $rent', '450'],
		['half  of  the 10', '5'],
		['half of $list', '1, 2'],
		['half of 10 + 2', '6'],
		['half of 10 * 2', '10'],
		['half of 10 < 6', 'TRUE']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('only as the first words, followed by a space, with `of`', () => {
		for (const text of ['2 + half of 10', 'half 10', 'halfof 10', 'half of10', 'a third 9', 'twice 3', 'double 4', 'triple 3', 'half of', 'behalf of 3', 'EXACTLY(a third of 1)'])
			expect(shown(text)).toBe('not maths')
	})
})

describe('a question in words is a whole line, never words in a sentence', () => {
	test('at the start of a line, after list markers, markup or a table border', () => {
		expect(findQuery('half of 10 + 2 =')?.expression).toBe('half of 10 + 2')
		expect(findQuery('- **Half of 10 =**')?.expression).toBe('Half of 10')
		expect(findQuery('> 1. a third of 9 =')?.expression).toBe('a third of 9')
		expect(findQuery('| Rent | half of $rent = |')?.expression).toBe('half of $rent')
	})

	test('inside a sentence the maths after the words is the calculation, as before', () => {
		expect(findQuery('I spent half of 10 + 2 =')?.expression).toBe('10 + 2')
		expect(findQuery('Rent: half of $rent =')?.expression).toBe('$rent')
		expect(findQuery('Twice $m * 2 =')?.expression).toBe('$m * 2')
		expect(findQuery('Double check 2 + 2 =')?.expression).toBe('2 + 2')
	})

	test('an assignment of one is maths: its value is the whole of it', () => {
		const evaluation = evaluateNote(scan('**$share = half of 900**'), {
			external: () => ({ error: 'none' }),
			isThisNote: () => false
		})
		expect(evaluation.finalValues.get('share')).toEqual({ value: 450 })
	})
})
