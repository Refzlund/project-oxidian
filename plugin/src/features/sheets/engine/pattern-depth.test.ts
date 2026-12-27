import { describe, expect, test } from 'bun:test'
import { findPattern } from '../find-replace'
import { isCellError } from '../model'
import { nestedTooDeep } from './pattern-depth'
import { calc } from './workbook-fixture'

/** `a` in so many groups, one inside the other. */
const nested = (depth: number, open = '(') => `${open.repeat(depth)}a${')'.repeat(depth)}`
const many = 1500

describe('a regular expression whose groups are nested too deep', () => {
	test('100 is read, 101 is not, whatever kind the groups are', () => {
		for (const open of ['(', '(?:', '(?=']) {
			expect([100, 101].map((depth) => nestedTooDeep(nested(depth, open)))).toEqual([false, true])
		}
	})

	test('what counts is one inside the other: groups side by side, escaped brackets and those in a class do not', () => {
		const read = ['(a)'.repeat(many), '\\('.repeat(many), `[${'('.repeat(many)}]`, `[\\]${'('.repeat(many)}]`, `[[${'('.repeat(many)}]`, `(${'(b)'.repeat(many)})`]
		expect(read.map(nestedTooDeep)).toEqual(read.map(() => false))
		// (An escaped `[` opens no class, an escaped backslash escapes nothing, and a class ends at its `]`.)
		const refused = [`\\[${nested(101)}`, `\\\\${nested(101)}`, `[(\\\\]${nested(101)}`, `[)]${nested(101)}`, `${'(\\)[)]'.repeat(101)}${')'.repeat(101)}`]
		expect(refused.map(nestedTooDeep)).toEqual(refused.map(() => true))
	})

	test('a REGEX function gives the error of a pattern that cannot be read', () => {
		const cells = { A1: 'a', B1: nested(100), C1: nested(101), D1: '(' }
		expect(calc('=REGEXMATCH(A1,B1)', cells)).toBe(true)
		for (const formula of ['=REGEXMATCH(A1,C1)', '=REGEXEXTRACT(A1,C1)', '=REGEXREPLACE(A1,C1,"b")', '=REGEXMATCH(A1,"(?i)"&C1)']) {
			const refused = calc(formula, cells)
			const unreadable = calc(formula.replace('C1', 'D1'), cells)
			expect(isCellError(refused) && isCellError(unreadable) && refused.error === unreadable.error).toBe(true)
		}
	})

	test('Find and replace says that it does not read, and takes the same text as it is without regular expressions', () => {
		const options = { matchCase: false, wholeCell: false, inFormulas: false }
		expect(findPattern({ ...options, query: nested(100), regex: true })).toBeInstanceOf(RegExp)
		expect(findPattern({ ...options, query: nested(101), regex: true })).toEqual({ error: expect.stringContaining("doesn't read") })
		expect((findPattern({ ...options, query: nested(101), regex: false }) as RegExp).test(nested(101))).toBe(true)
	})
})
