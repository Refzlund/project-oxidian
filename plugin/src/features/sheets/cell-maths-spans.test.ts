import { describe, expect, test } from 'bun:test'
import { cellMathsSpans } from './cell-maths-spans'
import { holdsMaths } from './display'
import { expressionTokens } from './engine/input'

/*
	Where the cell's editor draws maths (`cell-maths-spans.ts`): the owner's three cases, the `$` that are no
	maths in a sheet, and agreement with the two readers the grid and the engine already use (`holdsMaths` for
	text, the formula tokens for expressions), so the editor never draws maths the cell itself doesn't hold.
*/

/** The formulas drawn in `text`, as written (a `D` after display maths). */
const drawn = (text: string) => cellMathsSpans(text).map((formula) => text.slice(formula.from, formula.to) + (formula.display ? ' D' : ''))

describe('the owner’s cases (2026-12-16)', () => {
	test.each([
		['=$2+2$', ['$2+2$']],
		['$2+2$=', ['$2+2$']],
		['$2+2$ and text', ['$2+2$']]
	])('%p draws its formula', (text, formulas) => {
		expect(drawn(text)).toEqual(formulas)
	})
})

describe('maths in an expression is the formula grammar’s', () => {
	test.each([
		['=SUM(A1:A3)+$\\sqrt{4}$', ['$\\sqrt{4}$']],
		['{{=$\\frac12$*2}}', ['$\\frac12$']],
		['$x = $1+1$', ['$1+1$']],
		['$2+2$ =', ['$2+2$']]
	])('%p', (text, formulas) => {
		expect(drawn(text)).toEqual(formulas)
	})

	// A note's line would read each of these as holding maths (`formula-maths.ts`, half 1 alone).
	test.each(['=$A$1+$B$2', '=$A1+$B1', '=$tax*$rate', '$a =$b+1'])('%p holds references and names, no maths', (text) => {
		expect(drawn(text)).toEqual([])
	})
})

describe('maths in text is what the grid draws', () => {
	test.each([
		['$5 and $6', []],
		['**$x$**', ['$x$']],
		['$$x$$', ['$$x$$ D']],
		['a $$x^2$$ b', ['$$x^2$$ D']],
		['`$$x$$`', []],
		['`$x$` and $y$', ['$y$']],
		['a\n$b$', ['$b$']],
		['Total {{=$1+1$}} and $x$', ['$1+1$', '$x$']]
	])('%p', (text, formulas) => {
		expect(drawn(text)).toEqual(formulas as string[])
	})

	test('text kept as text by a leading `\'` draws none, as the grid shows it as written', () => {
		expect(drawn("'$x$")).toEqual([])
		expect(drawn("**'$x$**")).toEqual([])
	})

	test('a `$` inside a `{{…}}` never opens maths that runs into the next one', () => {
		expect(drawn('see {{Budget:$x}} and {{Budget:$y}}')).toEqual([])
	})
})

describe('each formula’s parts', () => {
	test('inline: the LaTeX between single dollars', () => {
		const [formula] = cellMathsSpans('a $x^2$ b')
		expect(formula).toEqual({ from: 2, to: 7, innerFrom: 3, innerTo: 6, display: false, inText: true })
	})

	test('display: the LaTeX between double dollars', () => {
		const [formula] = cellMathsSpans('a $$x^2$$ b')
		expect(formula).toEqual({ from: 2, to: 9, innerFrom: 4, innerTo: 7, display: true, inText: true })
	})

	// (Text's maths before an expression's: the two readers' lists are joined the other way round.)
	test('in order, whichever reader found them', () => {
		expect(cellMathsSpans('$x$ and {{=$1+1$}}').map((formula) => formula.from)).toEqual([0, 11])
	})
})

describe('agreement with the readers the grid and the engine use', () => {
	const texts = ['=$2+2$', '$2+2$ and text', '=$A$1+$B$2', '=SUM(A1:A3)+$\\sqrt{4}$*$x$', 'a $x$ and $$y$$ b', '$5 and $6', '$x = $1+1$', 'plain text']

	test.each(texts)('%p: every formula in an expression is a maths token of it', (text) => {
		const tokens = (expressionTokens(text) ?? []).filter((token) => token.kind === 'maths').map((token) => [token.start, token.end])
		const inExpressions = cellMathsSpans(text).filter((formula) => tokens.some(([start, end]) => start <= formula.from && formula.to <= end))
		expect(inExpressions.map((formula) => [formula.from, formula.to])).toEqual(tokens)
	})

	test.each(texts)('%p: a formula in text is maths the grid draws there', (text) => {
		for (const formula of cellMathsSpans(text)) expect(holdsMaths(text.slice(formula.from, formula.to))).toBe(true)
	})

	// (Only text that is no expression: the grid draws an expression's value, not its text.)
	test.each(texts.filter((text) => expressionTokens(text) === null))('%p: the editor draws maths exactly when the grid does', (text) => {
		expect(cellMathsSpans(text).length > 0).toBe(holdsMaths(text))
	})
})
