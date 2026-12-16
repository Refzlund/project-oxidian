/*
	Maths written inside a `=` formula (`=$1+1$`, `=$\frac12$*2`): the grammar reads a `$…$` as one operand
	(`variables/note-syntax/formula-maths.ts`) only where no reading of the formula got past its closing `$`, so
	every formula that worked before reads exactly as it did. These check the operand, its value, and the
	collisions: absolute references, `$name` variables, money, and `$` inside strings and sheet names.
*/

import { describe, expect, test } from 'bun:test'
import { drawnAsMarkdown, shownText } from '../display'
import { excelExpression } from '../excel-formula'
import { childNodes, parseFormula, type Node } from './parse'
import { shiftFormula } from './refs'
import { tokenize } from './tokens'
import { valueOf, workbookWith } from './workbook-fixture'

/** Every `maths` node of a tree, in written order, as `[latex, start, end]`. */
function mathsNodes(node: Node): [string, number, number][] {
	const own: [string, number, number][] = node.type === 'maths' ? [[node.latex, node.start, node.end]] : []
	return [...own, ...childNodes(node).flatMap(mathsNodes)]
}

/** The maths a formula's tree holds; throws when the formula doesn't parse. */
function parsedMaths(formula: string): [string, number, number][] {
	const parsed = parseFormula(formula)
	if (!parsed.ok) throw new Error(`${formula} did not parse: ${parsed.error.message}`)
	return mathsNodes(parsed.node)
}

/** The maths the editing tokenizer finds in a formula, as `[latex, start, end]`. */
function tokenMaths(formula: string): [string, number, number][] {
	return tokenize(formula, 1).flatMap((token) => (token.kind === 'maths' ? [[token.latex, token.start, token.end] as [string, number, number]] : []))
}

describe('a $…$ formula is an operand of a = formula', () => {
	test.each([
		['=$1+1$', [['1+1', 1, 6]]],
		['=$\\frac12$*2', [['\\frac12', 1, 10]]],
		['=SUM(A1:A3)+$\\sqrt{4}$', [['\\sqrt{4}', 12, 22]]],
		['=$$\\sqrt{9}$$+1', [['\\sqrt{9}', 1, 13]]],
		// A `$` word a variable or money would read is maths when the formula, read without maths, stops at its closing `$`.
		['=$x^2$', [['x^2', 1, 6]]],
		['=$2^{10}$', [['2^{10}', 1, 9]]],
		['=$x^2$ + $y', [['x^2', 1, 6]]],
		// After a reference whose own reading runs past the next `$`: only the second `$…$` is maths.
		['=$A1*2+$x^2$', [['x^2', 7, 12]]]
	] as [string, [string, number, number][]][])('%s', (formula, maths) => {
		expect(parsedMaths(formula)).toEqual(maths)
		// The editing tokenizer splits it the same way, so nothing edits a letter inside it as a reference.
		expect(tokenMaths(formula)).toEqual(maths)
	})

	test.each([
		'=$A$1',
		'=A$1',
		'=$A1',
		'=$A1+$B1',
		'=$A$1+$B$1',
		'=$A1:$B1',
		'=$A$1:$B$5',
		'=SUM($A:$A)',
		'=$1:$5',
		'=$tax*$rate',
		'=$tax',
		'=\\$x*\\$y',
		'=$5',
		'=$5*$ 2',
		'=$5+$.5',
		'=$5+R$ 3',
		'=$a&"$"',
		'="price: $5"&"$"',
		'=LEN("$x$")',
		"=$a+'X$'!A1",
		"=$a+'X$ Y'!A1",
		'=$a*{{$b}}'
	])('%s keeps its reading: no maths in it', (formula) => {
		expect(parsedMaths(formula)).toEqual([])
		expect(tokenMaths(formula)).toEqual([])
	})

	test('Excel has no formula for it: such a formula goes out as its value', () => {
		const parsed = parseFormula('=$\\frac12$*2')
		if (!parsed.ok) throw new Error('did not parse')
		expect(excelExpression(parsed.node, '=$\\frac12$*2')).toBeNull()
	})

	test('a reference inside the maths is no reference: moving rows leaves it as written', () => {
		expect(shiftFormula('=$\\frac{A1}{2}$+A1', 1, 0)).toBe('=$\\frac{A1}{2}$+A2')
		expect(shiftFormula('=$A1+$B1', 1, 0)).toBe('=$A2+$B2')
	})
})

describe('the value of a $…$ formula in a = formula', () => {
	test('=$1+1$ is 2, as =1+1 is', () => {
		const book = workbookWith({ A1: '=$1+1$', A2: '=1+1', A3: '=$\\frac{1}{2}$*2', A4: '=$$\\sqrt{9}$$', B1: '1', B2: '2', B3: '3', C1: '=SUM(B1:B3)+$\\sqrt{4}$' })
		expect(valueOf(book, 'A1')).toBe(2)
		expect(valueOf(book, 'A2')).toBe(2)
		expect(valueOf(book, 'A3')).toBe(1)
		expect(valueOf(book, 'A4')).toBe(3)
		expect(valueOf(book, 'C1')).toBe(8)
	})

	test('other cells read it, and it shows its value, not the formula', () => {
		const book = workbookWith({ A1: '=$\\frac12$', B1: '=A1*10' })
		expect(valueOf(book, 'B1')).toBe(5)
		const shown = shownText('=$\\frac12$', 0.5, undefined)
		expect(shown).toEqual({ text: '0.5', written: false })
		expect(drawnAsMarkdown('=$\\frac12$', 0.5, shown)).toBe(false)
	})

	test('its errors and its values without a plain number are the formula’s, as anything in a = formula', () => {
		const book = workbookWith({ A1: '=$x^2$', A2: '=$\\frac10$', A3: '=$5\\,\\mathrm{km}$' })
		expect(valueOf(book, 'A1')).toMatchObject({ message: 'x has no value: maths between $ signs in a cell reads no variables' })
		expect(valueOf(book, 'A2')).toMatchObject({ error: '#DIV/0!' })
		expect(valueOf(book, 'A3')).toMatchObject({ kind: 'quantity', value: 5, unit: 'km' })
	})

	test('formulas with $ that worked before give what they gave', () => {
		const book = workbookWith({ A1: '3', B1: '4', C1: '=$A$1+$B$1', C2: '=$A1*$B1', C3: '=$5*2', C4: '=LEN("$x$")', C5: '=$A$1&"$"' })
		expect(valueOf(book, 'C1')).toBe(7)
		expect(valueOf(book, 'C2')).toBe(12)
		expect(valueOf(book, 'C3')).toMatchObject({ kind: 'quantity', value: 10, unit: 'USD' })
		expect(valueOf(book, 'C4')).toBe(3)
		expect(valueOf(book, 'C5')).toBe('3$')
	})
})
