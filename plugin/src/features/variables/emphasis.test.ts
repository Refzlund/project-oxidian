import { describe, expect, test } from 'bun:test'
import { splitInput } from '../sheets/engine/input'
import { hasEmphasis } from './emphasis'
import { scan } from './scan'

/*
	One rule, asked by a note's assignments and a spreadsheet's named cells alike. Each case's comment is what
	Obsidian's Reading view shows for `$x = <expression>`, as measured with its own renderer (all in
	emphasis-measurements.md).
*/

/** Expressions Obsidian shows formatted: the line is formatted text, and assigns nothing. */
const formatted = [
	// `$c = <strong>1+2+3</strong> =`
	'**1+2+3** =',
	// `<del>1</del>`, `<mark>a</mark> + 1`
	'~~1~~',
	'==a== + 1',
	// `**` and `__` pair whatever is round them: `2 <strong> 3 </strong> 4`, `a<strong>b</strong>c`.
	'2 ** 3 ** 4',
	'a__b__c',
	// `a<del>b</del>c`
	'a~~b~~c'
]

/** Expressions Obsidian shows as written: a working assignment. */
const plain = [
	// A run with no partner is text: `"a**b"`, `my__name + 1`, `2__3`, `"=="`.
	'"a**b"',
	'my__name + 1',
	'2__3',
	'"=="',
	// `~~` and `==` need text on their inner side: `1 ~~ 2 ~~ 3`, `$a == 1`.
	'1 ~~ 2 ~~ 3',
	'$a == 1',
	// One `*` multiplies (see emphasis.ts).
	'2*3*4',
	// `~~` with no text after the opening run, or none before the closing one, is no strikethrough.
	'~~a ~~ b',
	'a ~~ b~~',
	// An escaped `*` is text: `\**a**` shows `**a**`.
	'\\**a**',
	// A `$name` is one token: Reading view bolds `$my<strong>a + $my</strong>b`, but a variable is never lost
	// to how its name is spelt (a deliberate deviation, see emphasis-measurements.md).
	'$my__a + $my__b',
	// A closed string is one token too: Reading view bolds `"a <strong>b</strong> c"`, but a text never costs its
	// variable (the second deliberate deviation, see emphasis-measurements.md).
	'"a **b** c"'
]

describe('emphasis inside an assignment’s expression', () => {
	test.each(formatted)('%s is formatted text', (expression) => {
		expect(hasEmphasis(expression)).toBe(true)
	})

	test.each(plain)('%s is not', (expression) => {
		expect(hasEmphasis(expression)).toBe(false)
	})

	test('cases are counted, so one dropped from either list shows', () => {
		expect([formatted.length, plain.length]).toEqual([6, 12])
	})
})

describe('a note and a cell agree', () => {
	test.each(formatted)('$x = %s assigns nothing in either', (expression) => {
		expect(scan(`$x = ${expression}`).assignments).toEqual([])
		// Inside bold too, written with the marker the expression doesn't use.
		const bold = expression.includes('**') ? '__' : '**'
		expect(scan(`${bold}\\$x = ${expression}${bold}`).assignments).toEqual([])
		expect(splitInput(`$x = ${expression}`).kind).toBe('literal')
	})

	test.each(plain)('$x = %s assigns in both', (expression) => {
		expect(scan(`$x = ${expression}`).assignments.map((a) => a.name)).toEqual(['x'])
		expect(splitInput(`$x = ${expression}`)).toMatchObject({ kind: 'formula', name: 'x' })
	})
})

describe('a $name is one token: markers inside it format nothing', () => {
	test('$t = $my__a + $my__b assigns, in a note and a cell; $t = a__b__c does not', () => {
		expect(scan('$t = $my__a + $my__b').assignments.map((a) => a.name)).toEqual(['t'])
		expect(splitInput('$t = $my__a + $my__b')).toMatchObject({ kind: 'formula', name: 't' })
		// As auto-escape types it, too.
		expect(scan('\\$t = \\$my__a + \\$my__b').assignments.map((a) => a.name)).toEqual(['t'])
		expect(scan('$t = a__b__c').assignments).toEqual([])
		expect(splitInput('$t = a__b__c').kind).toBe('literal')
	})
})

describe('a closed string literal is one token: markers inside it format nothing', () => {
	test('markers inside strings: the assignment stands, in a note (plain and bold) and a cell', () => {
		for (const expression of ['"**"&A1&"**"', 'IF(A1=1,"__x__","y")']) {
			expect(scan(`$x = ${expression}`).assignments.map((a) => a.expression)).toEqual([expression])
			expect(scan(`**\\$x = ${expression}**`).assignments.map((a) => a.expression)).toEqual([expression])
			expect(splitInput(`$x = ${expression}`)).toMatchObject({ kind: 'formula', name: 'x' })
		}
	})

	test('markers outside strings, or after a quote that never closes, still format', () => {
		for (const expression of ['**A1** & "x"', '"**1** + 2']) {
			expect(scan(`$x = ${expression}`).assignments).toEqual([])
			expect(splitInput(`$x = ${expression}`).kind).toBe('literal')
		}
		expect(scan('**\\$x = __A1__ & "y"**').assignments).toEqual([])
	})
})
