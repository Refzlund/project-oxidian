/*
	Maths asking for its answer in a cell, as a note asks (`$1+1=$`, `$1+1$=`, `$1+1$ =`): the cell's value is the
	answer, other cells read it, and the cell shows the formula, drawn typeset, with the answer after it.
	`$1+1=$` is typed maths by the note's own rule (`engine/typed-maths.ts` `askingLatex`, `equalsInMaths`);
	`$1+1$ =` is a calculation (`engine/input.ts`, `findQuery`) whose `$…$` is maths (`formula-maths.ts`).
*/

import { describe, expect, test } from 'bun:test'
import { drawnAsMarkdown, shownText, shownValue } from './display'
import { splitInput } from './engine/input'
import { valueOf, workbookWith } from './engine/workbook-fixture'

describe('maths asking for its answer is the answer', () => {
	test('$1+1=$, $1+1$= and $1+1$ = are 2, and other cells read 2', () => {
		const book = workbookWith({
			A1: '$1+1=$',
			A2: '$1+1$=',
			A3: '$1+1$ =',
			A4: '**$1+1=$**',
			A5: '$$\\sqrt{9}=$$',
			B1: '=A1*10',
			B2: '=A2*10',
			B3: '=A3*10',
			B4: '=A4*10'
		})
		expect([1, 2, 3, 4, 5].map((row) => valueOf(book, `A${row}`))).toEqual([2, 2, 2, 2, 3])
		expect([1, 2, 3, 4].map((row) => valueOf(book, `B${row}`))).toEqual([20, 20, 20, 20])
	})

	test('as a note: a formula with no number for its answer before its own = stays text; one after the maths says why', () => {
		const book = workbookWith({ A1: '$f(x)=$', A2: '$\\frac10=$', A3: '$\\frac10$ =' })
		expect(valueOf(book, 'A1')).toBe('$f(x)=$')
		expect(valueOf(book, 'A2')).toBe('$\\frac10=$')
		expect(valueOf(book, 'A3')).toMatchObject({ error: '#DIV/0!' })
	})

	test.each([
		// Typed maths without an asking `=`: its number, shown as the formula alone.
		['$1+1$', 2],
		// An answer already written after the `=` is text, as in a note.
		['$1+1$ = 2', '$1+1$ = 2'],
		// A relation, a comparison or a definition before the `=` asks nothing (the note's `equalsInMaths`).
		['$1 \\le=$', '$1 \\le=$'],
		['$1==$', '$1==$'],
		// `!=` is not equal, though `5!` alone is 120: only the note's rule tells them apart.
		['$5!=$', '$5!=$'],
		['$a:=$', '$a:=$'],
		// A leading `'` keeps it text.
		["'$1+1=$", '$1+1=$']
	])('%s asks nothing', (input, value) => {
		const book = workbookWith({ A1: input })
		expect(valueOf(book, 'A1')).toBe(value)
		expect(shownText(input, value, undefined).answer).toBeUndefined()
	})
})

describe('how maths asking for its answer is shown', () => {
	test.each([
		['$1+1=$', '$1+1=$'],
		['$1+1$=', '$1+1$='],
		['$1+1$ =', '$1+1$ ='],
		['**$1+1=$**', '$1+1=$'],
		['$\\frac12$ + 1 =', '$\\frac12$ + 1 =']
	])('%s shows the formula, drawn typeset, with its answer after it', (input, text) => {
		const value = input.includes('frac') ? 1.5 : 2
		const shown = shownText(input, value, undefined)
		expect(shown).toEqual({ text, answer: String(value), written: true, maths: true })
		expect(drawnAsMarkdown(input, value, shown)).toBe(true)
	})

	test('a calculation without maths and a named cell still show what is written as text', () => {
		const query = shownText('A1 * 2 =', 4, undefined)
		expect(query).toEqual({ text: 'A1 * 2 =', answer: '4', written: true })
		expect(drawnAsMarkdown('A1 * 2 =', 4, query)).toBe(false)
		// `$x =` drawn as Markdown would read as a note's assignment.
		const named = shownText('$x = $1+1$ =', 2, undefined)
		expect(named).toEqual({ text: '$x = $1+1$ =', answer: '2', written: true })
		expect(drawnAsMarkdown('$x = $1+1$ =', 2, named)).toBe(false)
	})

	test.each([
		['$tax*$rate =', 6],
		['$a+$b =', 5],
		['$A$1+$B$1 =', 3],
		['SUM($A$1:$B$1) =', 3],
		// Maths and variables together: Markdown would pair `$a+$` into maths the grammar never read.
		['$a+$b + $\\frac12$ =', 5.5]
	])('%s holds variables or references, not maths: shown as written text, never typeset', (input, value) => {
		const shown = shownText(input, value, undefined)
		expect(shown).toEqual({ text: input, answer: String(value), written: true })
		expect(drawnAsMarkdown(input, value, shown)).toBe(false)
	})

	test('copied as text and in CSV it is its answer, as a calculation is; typed maths alone stays the formula', () => {
		expect(shownValue('$1+1=$', 2, undefined).text).toBe('2')
		expect(shownValue('$1+1$ =', 2, undefined).text).toBe('2')
		expect(shownValue('$1+1$', 2, undefined).text).toBe('$1+1$')
	})
})

describe('text cells ending in = that now ask (they were text before)', () => {
	test('a calculation holding maths, after words or not, asks as a note asks', () => {
		expect(splitInput('$\\frac12$ + 1 =')).toMatchObject({ kind: 'formula', query: true })
		expect(splitInput('Total: $x$ =')).toMatchObject({ kind: 'formula', query: true, start: 7 })
		const book = workbookWith({ A1: '$\\frac12$ + 1 =', A2: 'Total: $x$ =', A3: 'Total: $\\frac12$ =' })
		expect(valueOf(book, 'A1')).toBe(1.5)
		expect(valueOf(book, 'A2')).toMatchObject({ message: 'x has no value: maths between $ signs in a cell reads no variables' })
		expect(valueOf(book, 'A3')).toBe(0.5)
	})

	test('prices and maths not before the = stay text', () => {
		expect(splitInput('from $5 to $6 =')).toMatchObject({ kind: 'literal' })
		expect(splitInput('a $1+1$ b =')).toMatchObject({ kind: 'literal' })
		expect(splitInput('$1+1$ = 2')).toMatchObject({ kind: 'literal' })
	})
})
