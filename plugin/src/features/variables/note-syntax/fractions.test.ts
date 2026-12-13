/*
	Set fractions (`fractions.ts`): each way of writing one, read as the bracketed fraction would be, through the
	real engine (`evaluateNote(scan(note))`), with the guards that keep `$variables`, decimals and prose as they were.
	Every form the one language reads (formulas, cells, LaTeX…) is graded in `one-language.test.ts`.
*/

import { describe, expect, test } from 'bun:test'
import { vulgarFractions } from '../../math/notation-symbols'
import { compilePlot, plotFigure } from '../../plots/plot-model'
import { parsePlotSource } from '../../plots/plot-source'
import { evaluateNote, type NoteContext } from '../evaluate'
import { formatValue, parseStrict } from '../expression'
import { findQuery } from '../query'
import { scan } from '../scan'
import { writtenFraction, writtenFractionAt } from './fractions'
import { holdsPaperNotation } from './notation'

const context: NoteContext = { external: () => ({ error: 'No such' }), isThisNote: () => false }

/** What the last calculation of a note shows: its answer, `error …`, or `nothing` when no line asks. */
function shown(note: string): string {
	const answer = evaluateNote(scan(note), context).answers.at(-1)
	if (!answer) return 'nothing'
	return 'value' in answer.result ? formatValue(answer.result.value) : `error ${answer.result.error}`
}

describe('a set fraction is the fraction, as (1/2) is', () => {
	test("Arthur's example: ½ * 6 = answers as 1/3 * 6 = does", () => {
		expect(shown('1/3 * 6 =')).toBe('2')
		expect(shown('½ * 6 =')).toBe('3')
	})

	test('every one-character fraction is its numerator over its denominator', () => {
		expect(vulgarFractions.length).toBe(19)
		for (const { symbol, num, den } of vulgarFractions) expect([symbol, shown(`${symbol} * ${den} =`)]).toEqual([symbol, String(num)])
	})

	test('it is one operand: a power, a root and a sign take it whole', () => {
		expect(shown('2^½ =')).toBe(shown('2^(1/2) ='))
		expect(shown('½² =')).toBe('0.25')
		expect(shown('-½ =')).toBe('-0.5')
		expect(shown('6 / ¾ =')).toBe('8')
	})

	test('exact inside EXACTLY, a decimal outside it', () => {
		expect(shown('EXACTLY(½ + ⅓) =')).toBe('5/6')
		expect(shown('½ + ⅓ =')).toBe('0.833333333333')
		expect(shown('EXACTLY(1½ + ⅔) =')).toBe('13/6')
		expect(shown('EXACTLY(3⁄4 - ¹⁄₄) =')).toBe('1/2')
	})

	test('the fraction slash: 3⁄4 is 3/4, and 13⁄4 thirteen quarters', () => {
		expect(shown('3⁄4 * 4 =')).toBe('3')
		expect(shown('13⁄4 =')).toBe('3.25')
		expect(shown('1⁄0 =')).toMatch(/^error /)
	})

	test('superscript over subscript: ¹⁄₂ and ¹²⁄₁₆', () => {
		expect(shown('¹⁄₂ * 4 =')).toBe('2')
		expect(shown('¹²⁄₁₆ =')).toBe('0.75')
	})
})

describe('mixed numbers', () => {
	test('a whole number before it: 1½ is 1.5, -1½ is -1.5, 1¹⁄₂ too', () => {
		expect(shown('1½ =')).toBe('1.5')
		expect(shown('-1½ =')).toBe('-1.5')
		expect(shown('10 - 1½ =')).toBe('8.5')
		expect(shown('1¹⁄₂ * 2 =')).toBe('3')
		expect(shown('1½² =')).toBe('2.25')
	})

	test('3 ½ with a space is the mixed number 3½, as recipes write it, not 3 × ½', () => {
		expect(shown('3 ½ =')).toBe('3.5')
		expect(shown('3\t½ * 2 =')).toBe('7')
	})

	test('with a unit: 2¾ cups in mL', () => {
		expect(shown('2¾ cups in mL =')).toBe(shown('2.75 cups in mL ='))
		expect(shown('½ km in m =')).toBe('500 m')
		// Bracketed, it is no number to take a unit, as `(2) cups` isn't.
		expect(shown('(½) cups in mL =')).toBe('nothing')
	})

	test('the fraction-slash form is never mixed: 1 3⁄4 is no mixed number', () => {
		expect(writtenFractionAt('1 3⁄4', 0)).toBeNull()
		// The line answers what it answers for `1 3/4 =`: the calculation after the prose `1`.
		expect(shown('1 3⁄4 =')).toBe(shown('1 3/4 ='))
	})
})

describe('beside other notation', () => {
	test('implicit × after it, as after a number', () => {
		expect(shown('**$x = 4**\n½ $x =')).toBe('2')
		expect(shown('½(2 + 2) =')).toBe('2')
		expect(shown('½π =')).toBe(shown('π / 2 ='))
	})

	test("after a $variable's name it is part of the name, as a superscript is", () => {
		expect(parseStrict('$a½')).toEqual({ type: 'variable', name: 'a½', start: 0, end: 3 })
	})

	test('a decimal glued to one is no maths, and 3⁄4.5 is no set fraction', () => {
		expect(parseStrict('1.5½')).toBeNull()
		expect(writtenFractionAt('3⁄4.5', 0)).toBeNull()
		expect(writtenFractionAt('3⁄45', 0)?.den.value).toBe(45)
	})

	test('a line asking finds the whole of it, from inside a sentence', () => {
		expect(findQuery('Add 1½ * 2 =')?.expression).toBe('1½ * 2')
		expect(findQuery('Half of it: ½ * 6 =')?.expression).toBe('½ * 6')
	})

	test('an older version read none of it, so it counts as paper notation (older saves)', () => {
		for (const text of ['½', '1½', '3⁄4', '¹⁄₂']) expect([text, holdsPaperNotation(parseStrict(text)!, text)]).toEqual([text, true])
		expect(holdsPaperNotation(parseStrict('1/2')!, '1/2')).toBe(false)
	})
})

describe('writtenFraction: a tree written as one set fraction', () => {
	test('the whole text is one, brackets and spaces aside', () => {
		expect(writtenFraction('½')).toMatchObject({ num: { value: 1 }, den: { value: 2 } })
		expect(writtenFraction(' (1½) ')).toMatchObject({ whole: { value: 1 }, num: { value: 1 }, den: { value: 2 } })
		expect(writtenFraction('½ * 2')).toBeNull()
		expect(writtenFraction('1/2')).toBeNull()
	})
})

describe('plots read it too', () => {
	test('y = ½ * $x and y = $x^½', () => {
		const plot = (source: string) => plotFigure(compilePlot(parsePlotSource(source), null)).curves[0].y!(4)
		expect(plot('y = ½ * $x')).toBe(2)
		expect(plot('y = $x^½')).toBe(2)
	})
})

describe('in LaTeX, a one-token argument takes a mixed number’s first digit, as TeX sets it', () => {
	test('a power takes the first digit, and the rest multiplies: 10^2½ is 10²·½', () => {
		expect(shown('$10^2½$ =')).toBe('50')
		expect(shown('$10^2 ½$ =')).toBe('50')
		expect(shown('$2^12½$ =')).toBe('5')
		// In braces the power is the whole mixed number.
		expect(shown('$2^{2½}$ =')).toBe(shown('2^2.5 ='))
	})

	test('anywhere else the mixed number is one number, as in a calculation', () => {
		expect(shown('$1½ \\cdot 2$ =')).toBe('3')
		expect(shown('$-1½$ =')).toBe('-1.5')
		expect(shown('$3 ½$ =')).toBe('3.5')
	})
})

describe('in LaTeX, a whole number written straight before a fraction of whole numbers is a mixed number', () => {
	test('as it is drawn, and as 1½ reads: 1\\frac{1}{2} is 1.5', () => {
		expect(shown('$1\\frac{1}{2}$ =')).toBe('1.5')
		expect(shown('$1\\tfrac12$ =')).toBe('1.5')
		expect(shown('$1 \\dfrac{1}{2}$ =')).toBe('1.5')
		expect(shown('$12\\frac34$ =')).toBe('12.75')
		expect(shown('$-1\\frac12$ =')).toBe('-1.5')
		expect(shown('$1\\frac{1}{2}\\,\\mathrm{cups} \\to \\mathrm{mL}$ =')).toBe(shown('1½ cups in mL ='))
		expect(shown('$\\operatorname{EXACTLY}(1\\frac12 + \\frac13)$ =')).toBe('11/6')
	})

	test('multiplying is written with an operator, or a letter or bracket between', () => {
		expect(shown('$1 \\cdot \\frac12$ =')).toBe('0.5')
		expect(shown('$2 \\times \\frac{1}{2}$ =')).toBe('1')
		expect(shown('$2(1)\\frac12$ =')).toBe('1')
		expect(shown('$\\frac12\\frac12$ =')).toBe('0.25')
	})

	test('a fraction of anything but whole numbers still multiplies, and a decimal before one too', () => {
		expect(shown('**$x = 3**\n$2\\frac{x}{3}$ =')).toBe('2')
		expect(shown('**$x = 4**\n$2\\frac{1}{x}$ =')).toBe('0.5')
		expect(shown('$1.5\\frac12$ =')).toBe('0.75')
		// As before: a power's one-token argument takes its digit, and two numbers in a row are refused.
		expect(shown('**$x = 3**\n$x^2\\frac12$ =')).toBe('4.5')
		expect(shown('$\\frac12 3$ =')).toBe('error Two numbers in a row: 2 and 3')
	})
})

describe('a fraction after a $variable', () => {
	test('is no product, as no number after a variable is: starting a line, it is refused with how to write one, as `$a 2 + 1 =` is', () => {
		expect(shown('**$a = 3**\n$a 2 + 1 =')).toBe("error A number after a $variable isn't multiplied by it: write $a * 2")
		expect(shown('**$a = 3**\n$a ½ =')).toBe("error A number after a $variable isn't multiplied by it: write $a * ½")
		expect(shown('**$a = 3**\n$a * ½ =')).toBe('1.5')
		// With words before the variable, the calculation after it is the sentence's, as `Week 3 $sales =` is.
		expect(shown('**$a = 3**\nRent $a ½ =')).toBe('0.5')
	})
})
