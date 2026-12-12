import { describe, expect, test } from 'bun:test'
import { blockRanges, formulaAt, formulasIn, latexRange, type TokenNode } from './formulas'
import { emptyInline, fieldLatex, isRefused, lostTokens, minimalChange, withoutPlaceholders, withPlaceholders, writtenLatex } from './latex-edit'

/** Token nodes as Obsidian's parser names them (classes joined by `_`). */
const node = (name: string, from: number, to: number): TokenNode => ({ name, from, to })
const begin = 'formatting_formatting-math_formatting-math-begin_math'
const beginBlock = 'formatting_formatting-math_formatting-math-begin_math_math-block'
const end = 'formatting_formatting-math_formatting-math-end_math'

describe('formulas from Obsidian’s tokens', () => {
	test('a begin pairs with the next end; `$$` is display maths', () => {
		// `a $x$ b` and `$$y$$`
		const formulas = formulasIn([
			node(begin, 2, 3),
			node('math', 3, 4),
			node(end, 4, 5),
			node(beginBlock, 8, 10),
			node('math', 10, 11),
			node(end, 11, 13)
		])
		expect(formulas).toEqual([
			{ from: 2, to: 5, innerFrom: 3, innerTo: 4, display: false },
			{ from: 8, to: 13, innerFrom: 10, innerTo: 11, display: true }
		])
	})

	test('tokens in code blocks, and a begin with no end yet, make no formula', () => {
		expect(formulasIn([node(`${begin}_hmd-codeblock`, 0, 1), node(`${end}_hmd-codeblock`, 2, 3)])).toEqual([])
		expect(formulasIn([node(begin, 0, 1), node('math', 1, 4)])).toEqual([])
	})

	test('a display formula’s own line breaks are layout, not LaTeX', () => {
		const formula = { from: 0, to: 12, innerFrom: 2, innerTo: 10, display: true }
		expect(latexRange(formula, '\nE=mc^2\n')).toEqual({ from: 3, to: 9 })
		expect(latexRange({ ...formula, display: false }, '\nE=mc^2\n')).toEqual({ from: 2, to: 10 })
	})

	test('formulaAt finds the formula touching a position, edges included', () => {
		const formulas = formulasIn([node(begin, 2, 3), node(end, 4, 5), node(begin, 8, 9), node(end, 10, 11)])
		expect(formulaAt(formulas, 2)?.from).toBe(2)
		expect(formulaAt(formulas, 5)?.from).toBe(2)
		expect(formulaAt(formulas, 6)).toBeNull()
		expect(formulaAt(formulas, 11)?.from).toBe(8)
	})
})

describe('tables and callouts, which Obsidian draws as widgets of their own', () => {
	test('a table is a line with a `|`, a delimiter row, and the non-blank lines after', () => {
		const lines = ['Intro', '| a | b |', '| --- | :-: |', '| $x$ | 2 |', '', 'After | here']
		const text = lines.join('\n')
		expect(blockRanges(lines)).toEqual([{ from: text.indexOf('| a'), to: text.indexOf('\n\nAfter'), kind: 'table' }])
	})

	test('a callout is a quote starting `[!`, with the lines after it up to a blank line; a plain quote is neither', () => {
		const lines = ['> [!note] Title', '> $x$', 'lazy line', '', '> just a quote', '> - | not a table |']
		const text = lines.join('\n')
		expect(blockRanges(lines)).toEqual([{ from: 0, to: text.indexOf('\n\n'), kind: 'callout' }])
	})
})

describe('what a field can carry', () => {
	test('comments and definitions are refused outright; an escaped `\\%` is a percent sign', () => {
		for (const latex of ['x % note', '\\newcommand{\\R}{x}', '\\renewcommand{\\x}{y}', '\\def\\a{b}', '\\DeclareMathOperator{\\tr}{tr}', '\\let\\a\\b']) {
			expect(isRefused(latex)).toBe(true)
		}
		for (const latex of ['50\\%', '\\definite', '\\left( x \\right)', '\\delta']) expect(isRefused(latex)).toBe(false)
	})

	test('lost tokens: commands, empty groups and characters a rewrite dropped; spaces and braces don’t count', () => {
		expect(lostTokens('x^2 % c', 'x^2')).toEqual(['%', 'c'])
		expect(lostTokens('\\newcommand{\\R}{\\mathbb{R}} \\R', '\\newcommand{\\mathbb{R}}\\R')).toEqual(['\\R'])
		expect(lostTokens('\\color{red}{x}', '{x}')).toEqual(['\\color', 'r', 'e', 'd'])
		expect(lostTokens('a{}b', 'ab')).toEqual(['{}'])
		expect(lostTokens('x^2 + \\frac12', 'x^{2}+\\frac{1}{2}')).toEqual([])
		expect(lostTokens('\\operatorname{tr}A', '\\operatorname{\\mathrm{tr}}A')).toEqual([])
	})

	test('primes count as MathLive writes them, so respelling them loses nothing, but dropping them does', () => {
		expect(lostTokens("f'(x)", 'f^{\\prime}(x)')).toEqual([])
		expect(lostTokens("f''+g'''", 'f^{\\doubleprime}+g^{\\doubleprime\\prime}')).toEqual([])
		expect(lostTokens("f'", 'f')).toEqual(['^', '\\prime'])
		expect(lostTokens("f''", "f'")).toEqual(['\\doubleprime'])
	})
})

describe('what a field writes into the note', () => {
	test('one small replacement: common start and end are kept', () => {
		expect(minimalChange('x^2+1', 'x^2+12', 10)).toEqual({ from: 15, to: 15, insert: '2' })
		expect(minimalChange('\\frac{a}{b}', '\\frac{a}{c}', 0)).toEqual({ from: 9, to: 10, insert: 'c' })
		expect(minimalChange('aa', 'a', 0)).toEqual({ from: 1, to: 2, insert: '' })
		expect(minimalChange('same', 'same', 0)).toBeNull()
	})

	test('placeholders never reach the note; the groups they were in stay', () => {
		expect(withoutPlaceholders('\\frac{\\placeholder{}}{x}')).toBe('\\frac{}{x}')
		expect(withoutPlaceholders('{\\placeholder{}}^{14}C')).toBe('{}^{14}C')
		expect(withoutPlaceholders('\\sqrt[\\placeholder{}]{x}')).toBe('\\sqrt[]{x}')
		expect(writtenLatex('\\sqrt{\\placeholder{}}', false)).toBe('\\sqrt{}')
		expect(withoutPlaceholders('\\begin{pmatrix}\\placeholder{} & 2\\\\ 3 & \\placeholder{}\\end{pmatrix}')).toBe('\\begin{pmatrix} & 2\\\\ 3 & \\end{pmatrix}')
	})

	test('a box MathLive writes without its group (after an edit of the top level) stays a box: an empty group', () => {
		expect(withoutPlaceholders('\\placeholder{}^{14}C1')).toBe('{}^{14}C1')
		expect(withoutPlaceholders('\\int_{\\placeholder{}}^{\\placeholder{}}\\placeholder{}\\,\\mathrm{d}\\placeholder{}')).toBe('\\int_{}^{}{}\\,\\mathrm{d}{}')
		expect(withoutPlaceholders('\\placeholder[id]{}+1')).toBe('{}+1')
		// An escaped brace is not a group.
		expect(withoutPlaceholders('\\{\\placeholder{}\\}')).toBe('\\{{}\\}')
		expect(withoutPlaceholders('x^{\\{\\placeholder{}}')).toBe('x^{\\{{}}')
	})

	test('an emptied inline formula holds `{}` (an empty `$$` would open display maths); display maths may be empty', () => {
		expect(writtenLatex('\\placeholder{}', false)).toBe(emptyInline)
		expect(writtenLatex('', false)).toBe('{}')
		expect(writtenLatex('', true)).toBe('')
		expect(fieldLatex('{}')).toBe('')
	})

	test('inline maths never starts or ends with a space, which would undo Obsidian’s pairing of its `$`', () => {
		expect(writtenLatex(' x + 1 ', false)).toBe('x + 1')
		expect(writtenLatex('x\\ ', false)).toBe('x\\ {}')
		expect(writtenLatex(' x ', true)).toBe(' x ')
	})

	test('empty groups and matrix cells come back to the field as boxes', () => {
		expect(withPlaceholders('\\frac{}{x}')).toBe('\\frac{\\placeholder{}}{x}')
		expect(withPlaceholders('\\sqrt{} + x^{}')).toBe('\\sqrt{\\placeholder{}} + x^{\\placeholder{}}')
		expect(withPlaceholders('\\{\\}')).toBe('\\{\\}')
		expect(withPlaceholders('\\begin{pmatrix} & 1\\\\ 2 & \\end{pmatrix}')).toBe(
			'\\begin{pmatrix} \\placeholder{}& 1\\\\ 2 & \\placeholder{}\\end{pmatrix}'
		)
	})

	test('a round trip through the field changes nothing the note holds', () => {
		const notes = [
			'\\frac{}{x}',
			'\\sqrt{}',
			'x^{}_{}',
			'{}^{14}C',
			'\\int_{}^{}{}\\,\\mathrm{d}{}',
			'\\begin{pmatrix} & \\\\ & \\end{pmatrix}',
			'\\begin{cases} x & y \\\\ & \\end{cases}',
			'\\{\\{Budget\\$total\\}\\}',
			'\\frac{{a}}{b}',
			'x^2 + \\frac12'
		]
		for (const latex of notes) expect(writtenLatex(fieldLatex(latex), false)).toBe(latex)
	})
})
