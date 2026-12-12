import { describe, expect, test } from 'bun:test'
import { readLatex } from '../variables/latex/read'
import { functionLatex, keywordLatex, plainFunctionWords, type TypedWord, unitLatex } from './calculation-words'

/*
	What a typed word becomes so the calculations read it (`calculation-words.ts`): the decisions alone,
	without a field. Typing them in a real field is in `conversions.test.ts`, and that what is written
	calculates is in `calculations.test.ts`.
*/

/** A word as typed: ended by `boundary`, a space before it or not, `before` the field's LaTeX before it. */
const word = (text: string, boundary: string | null, before: string, spaced = true): TypedWord => ({ word: text, boundary, spaced, before: () => before })

describe('functions', () => {
	test('a registered function’s name, in any case, becomes the function', () => {
		expect(functionLatex('solve')).toBe('\\operatorname{SOLVE}')
		expect(functionLatex('Solve')).toBe('\\operatorname{SOLVE}')
		expect(functionLatex('SOLVE')).toBe('\\operatorname{SOLVE}')
		expect(functionLatex('max')).toBe('\\operatorname{MAX}')
		expect(functionLatex('sumof')).toBe('\\operatorname{SUMOF}')
	})

	test('a one-letter function only in its own case: `d` is a variable', () => {
		expect(functionLatex('D')).toBe('\\operatorname{D}')
		expect(functionLatex('d')).toBeNull()
		// The sheets' N and T are registered too, and would turn `N(t+1)` into t+1.
		expect(functionLatex('N')).toBeNull()
		expect(functionLatex('T')).toBeNull()
	})

	test('no function, or one the calculations read as typed: nothing', () => {
		for (const plain of plainFunctionWords) expect(functionLatex(plain)).toBeNull()
		// One taking no arguments isn't one `(` opens: `pi(2)` is 2π.
		expect(functionLatex('pi')).toBeNull()
		expect(functionLatex('gamma')).toBe('\\operatorname{GAMMA}')
		expect(functionLatex('hello')).toBeNull()
		expect(functionLatex('x')).toBeNull()
	})

	test('the names left as typed are the ones the reader reads as a call when typed so', () => {
		// The editor writes these as letters (`sin\left(x\right)`): if the reader stopped reading one so, it would
		// read s·i·n·(x), and the word would want converting like any other function.
		for (const plain of plainFunctionWords) {
			const reading = readLatex(`${plain}\\left(x\\right)`)
			expect({ plain, reading: 'node' in reading ? reading.node.type : reading.error }).toEqual({ plain, reading: 'call' })
		}
	})
})

describe('units', () => {
	test('after a number or a closing bracket, ended by a space or an operator: with a thin space', () => {
		expect(unitLatex(word('km', ' ', '5'))).toBe('\\,\\mathrm{km}')
		expect(unitLatex(word('km', '+', '5', false))).toBe('\\,\\mathrm{km}')
		expect(unitLatex(word('km', ' ', '\\left(2+3\\right)'))).toBe('\\,\\mathrm{km}')
		expect(unitLatex(word('km', ' ', '(2+3)'))).toBe('\\,\\mathrm{km}')
		expect(unitLatex(word('min', ' ', '5'))).toBe('\\,\\mathrm{min}')
		expect(unitLatex(word('in', ' ', '2'))).toBe('\\,\\mathrm{in}')
	})

	test('after the conversion keyword or an arrow: no thin space', () => {
		expect(unitLatex(word('mi', ' ', '5\\,\\mathrm{km}\\text{ in }'))).toBe('\\mathrm{mi}')
		expect(unitLatex(word('mi', ' ', '5\\,\\mathrm{km}\\text{ to }'))).toBe('\\mathrm{mi}')
		expect(unitLatex(word('mi', ' ', '5\\,\\mathrm{km}\\to'))).toBe('\\mathrm{mi}')
		expect(unitLatex(word('mi', ' ', '5\\,\\mathrm{km}\\rightarrow'))).toBe('\\mathrm{mi}')
	})

	test('a one-letter unit only after a typed space: `2m` is 2·m', () => {
		expect(unitLatex(word('m', ' ', '2'))).toBe('\\,\\mathrm{m}')
		expect(unitLatex(word('m', '+', '2', false))).toBeNull()
	})

	test('nowhere else, not before `(`, not on the pause, and no word that is no unit', () => {
		expect(unitLatex(word('km', ' ', 'x'))).toBeNull()
		expect(unitLatex(word('km', ' ', ''))).toBeNull()
		expect(unitLatex(word('km', null, '5'))).toBeNull()
		expect(unitLatex(word('min', '(', '5'))).toBeNull()
		expect(unitLatex(word('hello', ' ', '5'))).toBeNull()
		// A unit's case is its own: `KM` is none.
		expect(unitLatex(word('KM', ' ', '5'))).toBeNull()
		// `ton` is a unit with a problem (which ton?): left as typed.
		expect(unitLatex(word('ton', ' ', '5'))).toBeNull()
		// The day, which the reader reads as a differential: left as typed.
		expect(unitLatex(word('d', ' ', '5'))).toBeNull()
		expect(unitLatex(word('d', ' ', '5\\,\\mathrm{h}\\text{ in }'))).toBeNull()
	})
})

describe('the conversion keyword', () => {
	test('`in` or `to` between spaces, after a quantity with a unit', () => {
		expect(keywordLatex(word('in', ' ', '5\\,\\mathrm{km}'))).toBe('\\text{ in }')
		expect(keywordLatex(word('to', ' ', '5\\,\\mathrm{km}'))).toBe('\\text{ to }')
		expect(keywordLatex(word('in', ' ', '3\\,\\mathrm{m}^2'))).toBe('\\text{ in }')
		expect(keywordLatex(word('in', ' ', '3\\,\\mathrm{m}^{3}'))).toBe('\\text{ in }')
	})

	test('after a plain number `in` is the inch, and without its spaces it is neither', () => {
		expect(keywordLatex(word('in', ' ', '2'))).toBeNull()
		expect(keywordLatex(word('in', ' ', '5\\,\\mathrm{km}', false))).toBeNull()
		expect(keywordLatex(word('in', '+', '5\\,\\mathrm{km}'))).toBeNull()
		expect(keywordLatex(word('in', null, '5\\,\\mathrm{km}'))).toBeNull()
		expect(keywordLatex(word('at', ' ', '5\\,\\mathrm{km}'))).toBeNull()
	})
})
