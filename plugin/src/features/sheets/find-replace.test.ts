import { describe, expect, test } from 'bun:test'
import { parseCell } from './address'
import { cellAt } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { findAll, findPattern, findStatus, nextMatch, replaceAll, replacedInput, type FindOptions } from './find-replace'
import type { Spreadsheet } from './model'

/** Options with nothing ticked, for `query`. */
const plain = (query: string, more: Partial<FindOptions> = {}): FindOptions => ({ query, matchCase: false, wholeCell: false, inFormulas: false, regex: false, ...more })
const pattern = (options: FindOptions) => findPattern(options) as RegExp
const inputAt = (s: Spreadsheet, address: string, sheet = 's1') => cellAt(s, sheet, parseCell(address)!)?.input
/** What a cell shows, for formulas: a fixed table, since the tests don't calculate. */
const shown: Record<string, string> = { B1: '42', B2: 'Oslo total' }
const shownAt = (_: string, row: number, col: number) => shown[`${String.fromCharCode(65 + col)}${row + 1}`] ?? ''
const addresses = (cells: { row: number; col: number; sheetId: string }[]) => cells.map((c) => `${c.sheetId}!${String.fromCharCode(65 + c.col)}${c.row + 1}`)

describe('the pattern', () => {
	// Mutant killed: the `i` flag always on (match case would match `oslo`).
	test('match case tells capitals apart; without it they match', () => {
		expect(pattern(plain('Oslo', { matchCase: true })).test('oslo')).toBe(false)
		expect(pattern(plain('Oslo')).test('oslo')).toBe(true)
	})

	// Mutant killed: whole cell not anchored (`Oslo` would match `Oslo city`).
	test('whole cell matches only the whole text', () => {
		expect(pattern(plain('Oslo', { wholeCell: true })).test('Oslo city')).toBe(false)
		expect(pattern(plain('Oslo', { wholeCell: true })).test('oslo')).toBe(true)
	})

	// Mutant killed: the query not escaped without regex (`a.c` would match `abc`).
	test('without regular expressions every character is literal; with them it is a pattern', () => {
		expect(pattern(plain('a.c')).test('abc')).toBe(false)
		expect(pattern(plain('a.c', { regex: true })).test('abc')).toBe(true)
	})

	test('an empty query finds nothing; a broken regular expression says why', () => {
		expect(findPattern(plain(''))).toEqual({ error: '' })
		expect((findPattern(plain('(', { regex: true })) as { error: string }).error).toContain("doesn't read")
	})
})

describe('finding', () => {
	const sheet = () => spreadsheetWith({ A1: '**Oslo**', B1: '=SUM(Oslo)', A2: 'Rome', B2: '="Oslo"&" total"', 'Data!A1': 'oslo' }, ['Data'])

	// Mutant killed: formulas searched by their input regardless of the box (B1's `=SUM(Oslo)` would match).
	test('a formula is searched by what it shows, unless "within formulas" is ticked', () => {
		const s = sheet()
		expect(addresses(findAll(s, ['s1'], pattern(plain('Oslo')), false, shownAt))).toEqual(['s1!A1', 's1!B2'])
		expect(addresses(findAll(s, ['s1'], pattern(plain('Oslo')), true, shownAt))).toEqual(['s1!A1', 's1!B1', 's1!B2'])
	})

	// Mutant killed: emphasis searched as part of the text (whole-cell `Oslo` would miss `**Oslo**`).
	test('typed text is searched inside its emphasis', () => {
		expect(addresses(findAll(sheet(), ['s1'], pattern(plain('Oslo', { wholeCell: true })), false, shownAt))).toEqual(['s1!A1'])
	})

	// Mutant killed: sheets not filtered (this sheet's search would find Data!A1).
	test('all sheets are searched in the tabs order; this sheet only its own', () => {
		const s = sheet()
		expect(addresses(findAll(s, ['s1', 's2'], pattern(plain('oslo')), false, shownAt))).toEqual(['s1!A1', 's1!B2', 's2!A1'])
		expect(addresses(findAll(s, ['s2'], pattern(plain('oslo')), false, shownAt))).toEqual(['s2!A1'])
	})

	// Mutant killed: no wrap round (`?? found[0]` dropped: past the last match there would be none).
	test('find next goes to the match after the active cell, wrapping round', () => {
		const found = [
			{ sheetId: 's1', row: 0, col: 0 },
			{ sheetId: 's1', row: 1, col: 1 },
			{ sheetId: 's2', row: 0, col: 0 }
		]
		expect(nextMatch(found, ['s1', 's2'], { sheetId: 's1', row: 0, col: 0 })).toEqual(found[1])
		expect(nextMatch(found, ['s1', 's2'], { sheetId: 's2', row: 0, col: 0 })).toEqual(found[0])
		expect(nextMatch(found, ['s1', 's2'], { sheetId: 's1', row: 0, col: 0 }, true)).toEqual(found[0])
		expect(nextMatch([], ['s1'], { sheetId: 's1', row: 0, col: 0 })).toBeNull()
	})

	test('the status line counts and places the active match', () => {
		const found = [{ sheetId: 's1', row: 0, col: 0 }, { sheetId: 's1', row: 2, col: 0 }]
		expect(findStatus(found, { sheetId: 's1', row: 2, col: 0 })).toBe('2 of 2 matches.')
		expect(findStatus(found, { sheetId: 's1', row: 1, col: 0 })).toBe('2 matches.')
		expect(findStatus([], { sheetId: 's1', row: 0, col: 0 })).toBe('No matches.')
	})
})

describe('replacing', () => {
	// Mutant killed: replacing in the whole input (the `**` round it would be searched and could be lost).
	test('typed text keeps its emphasis; a formula found by what it shows is not replaced', () => {
		expect(replacedInput('**Oslo**', pattern(plain('Oslo')), 'Bergen', { inFormulas: false, regex: false })).toBe('**Bergen**')
		expect(replacedInput('="Oslo"', pattern(plain('Oslo')), 'Bergen', { inFormulas: false, regex: false }, () => 'Oslo')).toBeNull()
		expect(replacedInput('="Oslo"', pattern(plain('Oslo')), 'Bergen', { inFormulas: true, regex: false })).toBe('="Bergen"')
	})

	// Mutant killed: `$` read as a replacement pattern without regular expressions (`$&` would insert the match).
	test('a replacement is literal without regular expressions; with them `$1` is a group', () => {
		expect(replacedInput('cost', pattern(plain('cost')), '$& each', { inFormulas: false, regex: false })).toBe('$& each')
		expect(replacedInput('2024-05', pattern(plain('(\\d+)-(\\d+)', { regex: true })), '$2/$1', { inFormulas: false, regex: true })).toBe('05/2024')
	})

	// Mutant killed: the `'` searched with the text (whole-cell `007` would miss `'007`, and the `'` could be replaced away).
	test("a leading ' is looked past and kept; without one nothing is added", () => {
		expect(replacedInput("'007", pattern(plain('007', { wholeCell: true })), '008', { inFormulas: false, regex: false })).toBe("'008")
		expect(replacedInput("'o", pattern(plain('o')), '', { inFormulas: false, regex: false })).toBe('')
		expect(replacedInput('007', pattern(plain('007', { wholeCell: true })), '008', { inFormulas: false, regex: false })).toBe('008')
	})

	// Mutant killed: the formula guard dropped (`=x` typed would become a formula).
	test('typed text turned into `=…` stays text; a cell replaced to nothing is cleared', () => {
		expect(replacedInput('x', pattern(plain('x')), '=1+1', { inFormulas: false, regex: false })).toBe("'=1+1")
		expect(replacedInput('x', pattern(plain('x')), '', { inFormulas: false, regex: false })).toBe('')
		expect(replacedInput('y', pattern(plain('x')), 'z', { inFormulas: false, regex: false })).toBeNull()
	})

	test('replace all changes every match in the sheets searched, and counts the cells', () => {
		const s = spreadsheetWith({ A1: 'cat cat', A2: '=1', A3: 'dog', 'Data!A1': 'cat' }, ['Data'])
		const done = replaceAll(s, ['s1'], pattern(plain('cat')), 'cow', { inFormulas: false, regex: false }, () => '')
		expect(done.changed).toBe(1)
		expect(inputAt(done.spreadsheet, 'A1')).toBe('cow cow')
		expect(inputAt(done.spreadsheet, 'A1', 's2')).toBe('cat')
		expect(replaceAll(s, ['s1', 's2'], pattern(plain('cat')), 'cow', { inFormulas: false, regex: false }, () => '').changed).toBe(2)
	})
})
