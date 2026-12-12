import { describe, expect, test } from 'bun:test'
import { drawingBlock } from '../../drawings/format'
import type { BoxElement } from '../../drawings/model'
import { drawingValues } from '../../drawings/values'
import { evaluateNote, type NoteContext } from '../evaluate'
import type { Resolver } from '../expression'
import { findQuery } from '../query'
import { scan } from '../scan'
import { answerPlaceAfterMaths, calculateLatex } from './calculate'

const context: NoteContext = { external: () => ({ error: 'No such' }), isThisNote: () => false }

/** Each answer of a note, as its value or error, with the LaTeX (or calculation) it answers. */
function answers(note: string): [string, unknown][] {
	return evaluateNote(scan(note), context).answers.map(({ query, result }) => [query.expression, 'value' in result ? result.value : result.error])
}

describe('calculateLatex: the entry point', () => {
	const resolver: Resolver = {
		variable: (name) => (name === 'a' ? { value: 3 } : { error: `$${name} isn't assigned` }),
		reference: () => ({ error: 'No such' })
	}

	test('LaTeX in, a Result out, decimal by default (Math Q5)', () => {
		expect(calculateLatex(String.raw`\frac{1}{2} + \frac{1}{3}`, resolver)).toEqual({ value: 0.8333333333333333 })
		expect(calculateLatex('a^2', resolver)).toEqual({ value: 9 })
		expect(calculateLatex('b', resolver)).toEqual({ error: "$b isn't assigned" })
		expect(calculateLatex(String.raw`\frac{1}{`, resolver)).toEqual({ error: 'A { is never closed' })
	})

	test('an exact answer when asked for, through EXACTLY', () => {
		const result = calculateLatex(String.raw`\operatorname{EXACTLY}\left(\frac{1}{2} + \frac{1}{3}\right)`, resolver)
		expect(result).toMatchObject({ value: { kind: 'exact', num: 5n, den: 6n } })
	})
})

describe('answerPlaceAfterMaths: where the answer goes', () => {
	test('after the = following the maths, and the spaces after it', () => {
		expect(answerPlaceAfterMaths('$x$ =', 3)).toEqual({ equals: 4, answerAt: 5, needsSpace: true })
		expect(answerPlaceAfterMaths('$x$=  ', 3)).toEqual({ equals: 3, answerAt: 6, needsSpace: false })
		expect(answerPlaceAfterMaths('**$x$ =**', 5)).toEqual({ equals: 6, answerAt: 7, needsSpace: true })
		expect(answerPlaceAfterMaths('| $x$ = |', 5)).toEqual({ equals: 6, answerAt: 8, needsSpace: false })
		expect(answerPlaceAfterMaths('$x$ =\r\nnext', 3)).toEqual({ equals: 4, answerAt: 5, needsSpace: true })
	})

	test('nowhere when no = follows, or an answer is already written after it', () => {
		expect(answerPlaceAfterMaths('$x$', 3)).toBeNull()
		expect(answerPlaceAfterMaths('$x$ is 3 =', 3)).toBeNull()
		expect(answerPlaceAfterMaths('$x$ = 0.5', 3)).toBeNull()
		expect(answerPlaceAfterMaths('$x$ == 3', 3)).toBeNull()
		expect(answerPlaceAfterMaths('$x$ =>', 3)).toBeNull()
		// The `=` must be on the maths' own line.
		expect(answerPlaceAfterMaths('$x$\n=', 3)).toBeNull()
	})
})

describe('maths regions in a note ask for their answers', () => {
	test("the task's examples, with variables assigned above", () => {
		const note = ['**$a = 3** and **$b = 4**', '$\\frac{1}{2} + \\frac{1}{3}$ =', 'Hypotenuse: $\\sqrt{a^2 + b^2}$ =', '$$\\int_0^1 x^2 \\, dx$$ ='].join('\n')
		expect(answers(note)).toEqual([
			['\\frac{1}{2} + \\frac{1}{3}', 0.8333333333333333],
			['\\sqrt{a^2 + b^2}', 5],
			['\\int_0^1 x^2 \\, dx', 'An integral isn\'t calculated yet: it comes with "Integrals"']
		])
	})

	test('a variable assigned below the formula is not yet assigned there', () => {
		expect(answers('$2a$ =\n**$a = 3**')).toEqual([['2a', '$a is not assigned above this line']])
	})

	test('the query covers the maths and its =, with the answer after it', () => {
		const [query] = scan('Area: $\\pi r^2$ =').queries
		expect(query).toEqual({ expression: '\\pi r^2', start: 6, end: 17, answerAt: 17, needsSpace: true, latex: 'inline' })
		const [display] = scan('$$\n\\frac{3}{4}\n$$ =').queries
		expect(display).toMatchObject({ expression: '\n\\frac{3}{4}\n', start: 0, latex: 'display' })
	})

	test('in bold, a table cell and a list', () => {
		expect(answers('**$\\frac{3}{4}$ =**')).toEqual([['\\frac{3}{4}', 0.75]])
		expect(answers('| Formula |\n| --- |\n| $2^3$ = |')).toEqual([['2^3', 8]])
		expect(answers('- $2^3$ =')).toEqual([['2^3', 8]])
	})

	test('in a callout or quote, the quote markers of later lines are no part of the maths', () => {
		expect(answers('> [!note]\n> $$\n> \\frac12\n> $$ =')).toEqual([['\n\\frac12\n', 0.5]])
		expect(answers('> $\\frac12 +\n> \\frac12$ =')).toEqual([['\\frac12 +\n\\frac12', 1]])
	})

	test('no answer where one is written, in code, in a comment, or for empty maths', () => {
		expect(answers('$\\frac12$ = 0.5')).toEqual([])
		expect(answers('`$\\frac12$ =`')).toEqual([])
		expect(answers('```\n$\\frac12$ =\n```')).toEqual([])
		expect(answers('%% $\\frac12$ = %%')).toEqual([])
		expect(answers('$$ $$ =')).toEqual([])
		// `\\$$` is an escaped `$` and another, no maths.
		expect(answers('\\$$2$$ =')).toEqual([])
	})

	test('plain calculations around maths keep their answers, and maths never takes theirs', () => {
		// `$a+$` is maths to Obsidian, but no `=` follows it: the line stays the calculation it was.
		expect(answers('**$a = 3** **$b = 4**\n$a+$b =')).toEqual([['$a+$b', 7]])
		expect(answers('**$a = 3**\n$a$ and $a * 2 =')).toEqual([['$a * 2', 6]])
		expect(answers('2 + 2 = 4 and $x$')).toEqual([])
	})

	test('no plain calculation ever ends at the = maths asks with: before it comes the closing $, never note maths', () => {
		// The premise that lets the scanner add maths' queries without taking any calculation's `=` away.
		for (const line of ['$x$ =', '3 + $x$ =', '$a * 2$ =', '$$2$$ =', '$2 + $x$ =', '**$a = 3** $a$ =']) expect(findQuery(line)).toBeNull()
		const note = '**$x = 5**\n3 + $x$ ='
		expect(scan(note).queries.filter((q) => q.end === note.length)).toHaveLength(1)
		expect(answers(note)).toEqual([['x', 5]])
	})

	test('maths inside a comment running over lines asks for nothing', () => {
		expect(answers('Text %% $\\frac12$ =\nmore %%')).toEqual([])
	})
})

describe('maths regions in a drawing text box', () => {
	test('ask for their answers as in the note, with the note’s variables', () => {
		const box: BoxElement = { id: 'a', type: 'text', x: 0, y: 0, w: 100, h: 20, text: '$\\frac{a}{2}$ =' }
		const note = `**$a = 3**\n\n${drawingBlock({ version: 1, elements: [box] })}\n`
		const noteScan = scan(note)
		const values = drawingValues(noteScan.drawings![0], evaluateNote(noteScan, context))
		expect(values.answers.get('a')?.map((a) => a.result)).toEqual([{ value: 1.5 }])
	})
})
