/*
	Maths written as on paper (`notation.ts`): the task's examples, each piece of notation, the guards that
	keep prose and `$variables` as they were, and `=` formulas staying Google Sheets'.
*/

import { describe, expect, test } from 'bun:test'
import { combiningOperators, divideSign, greekLetters, minusSign, rootSigns, superscripts, symbolWords, timesSigns } from '../../math/notation-symbols'
import { quantity } from '../../math/value'
import { evaluateNote } from '../evaluate'
import { nextVariables } from '../frontmatter'
import { evaluate, formatValue, parseStrict, readsAsNoteMaths, type Result } from '../expression'
import { evaluate as evaluateCell, type EvalContext } from '../../sheets/engine/evaluate'
import { parseFormula } from '../../sheets/engine/parse'
import { findQuery } from '../query'
import { scan } from '../scan'
import { evaluateFormula, isFormula } from '../spreadsheet-functions'
import { noteTokens } from './notations'

const vars: Record<string, unknown> = {
	x: 3,
	a: 1,
	b: 2,
	c: -3,
	r: 2,
	list: [1, 4, 9],
	'x²': 10,
	e: 5,
	d: quantity(5, 'km')
}

/** What a note text shows (`formatValue`), `error …`, or `not maths` when it isn't maths at all. */
function shown(text: string): string {
	const node = parseStrict(text)
	if (!node) return 'not maths'
	const result = evaluate(node, {
		variable: (name): Result => (name in vars ? { value: vars[name] } : { error: `$${name} is not assigned` }),
		reference: () => ({ error: 'none' })
	})
	return 'error' in result ? `error ${result.error}` : formatValue(result.value)
}

describe("the task's examples", () => {
	test.each([
		['2 $x + 3($a + $b)', '15'],
		['√16 + ∛27', '7'],
		['π * $r ^ 2', '12.5663706144'],
		['5! + ABS(-5)', '125'],
		['2·3 × 4 ÷ 8', '3'],
		['3² + ($a + 1)²', '13']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('a line asking for them answers the whole of it', () => {
		expect(findQuery('2 $x + 3($a + $b) =')?.expression).toBe('2 $x + 3($a + $b)')
		expect(findQuery('Then 5! + ABS(-5) =')?.expression).toBe('5! + ABS(-5)')
		expect(findQuery('√16 + ∛27 =')?.expression).toBe('√16 + ∛27')
	})
})

describe('operators as on paper', () => {
	test.each([
		['6 · 7', '42'],
		['6 ⋅ 7', '42'],
		['6×7', '42'],
		['84 ÷ 2', '42'],
		['50 − 8', '42'],
		['−8 + 50', '42'],
		['$x ≥ 3', 'TRUE'],
		['$x ≤ 2', 'FALSE'],
		['$x ≠ 3', 'FALSE'],
		['5 ± 2', '7, 3'],
		['±3', '3, -3']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('they bind as the operators they stand for', () => {
		expect(shown('2 + 3 × 4')).toBe('14')
		expect(shown('12 ÷ 2 · 3')).toBe('18')
		expect(shown('1 + 2 ≥ 3')).toBe('TRUE')
		expect(shown('10 − 2 − 3')).toBe('5')
	})

	test('± puts each side in the tree once: one RAND() draw, and a long chain stays quick', () => {
		const random = Math.random
		let draws = 0
		Math.random = () => {
			draws++
			return 0.5
		}
		try {
			// A template literal: the EXACTLY differential harvests quoted strings, and RAND() differs in and out of EXACTLY.
			expect(shown(`RAND() ± 1`)).toBe('1.5, -0.5')
		} finally {
			Math.random = random
		}
		expect(draws).toBe(1)
		const chain = `1${' ± 1'.repeat(40)}`
		const started = performance.now()
		expect(findQuery(`${chain} =`)?.expression).toBe(chain)
		expect(performance.now() - started).toBeLessThan(500)
	})

	test('± gives both answers, and arithmetic works on each: the quadratic formula', () => {
		// $a = 1, $b = 2… so x² + 2x - 3 has the roots 1 and -3.
		expect(shown('(-$b ± √(($b)² - 4 $a $c)) / (2 $a)')).toBe('1, -3')
	})

	test('the symbols are the shared table’s, so a maths region and a calculation agree', () => {
		const symbol = (typed: string) => [...combiningOperators, ...symbolWords, ...greekLetters].find((entry) => entry.typed === typed)?.symbol
		expect(shown(`3 ${symbol('>=')} 3`)).toBe('TRUE')
		expect(shown(`3 ${symbol('<=')} 2`)).toBe('FALSE')
		expect(shown(`3 ${symbol('!=')} 2`)).toBe('TRUE')
		expect(shown(`1 ${symbol('+-')} 1`)).toBe('2, 0')
		expect(shown(`${symbol('sqrt')}9`)).toBe('3')
		expect(shown(`${symbol('pi')} * 0`)).toBe('0')
		expect(shown(`1 < ${symbol('inf')}`)).toBe('TRUE')
	})

	test('so are the symbols nothing typed becomes: the times signs, ÷, −, the roots and superscripts', () => {
		for (const sign of Object.values(timesSigns)) expect(shown(`6 ${sign.symbol} 7`)).toBe('42')
		expect(shown(`84 ${divideSign.symbol} 2`)).toBe('42')
		expect(shown(`50 ${minusSign.symbol} 8`)).toBe('42')
		expect(shown(`${minusSign.symbol}8 + 50`)).toBe('42')
		expect(shown(`${rootSigns.cube}27`)).toBe('3')
		expect(shown(`${rootSigns.fourth}16`)).toBe('2')
		expect(shown(`2${superscripts.digits[3]}`)).toBe('8')
		expect(shown(`10${superscripts.minus}${superscripts.digits[1]}`)).toBe('0.1')
		expect(shown(`2${superscripts.plus}${superscripts.digits[1]}${superscripts.digits[0]}`)).toBe('1024')
	})

	test('a sentence ending in one of them keeps its answer: no calculation starts with an operator', () => {
		expect(findQuery('Income − $x =')?.expression).toBe('$x')
		expect(findQuery('Error ± $x =')?.expression).toBe('$x')
		expect(findQuery('Price × $x =')?.expression).toBe('$x')
		expect(findQuery('Then −3 + $x =')?.expression).toBe('−3 + $x')
	})

	test('the combining operators stay as typed: `>=`, `<>` and `3+-2` mean what they meant', () => {
		expect(shown('3 >= 3')).toBe('TRUE')
		expect(shown('3 <> 3')).toBe('FALSE')
		expect(shown('3+-2')).toBe('1')
	})
})

describe('roots, constants and factorial', () => {
	test.each([
		['√16', '4'],
		['√(9 + 16)', '5'],
		['√$x', '1.73205080757'],
		['∛27', '3'],
		['∛-27', '-3'],
		['∜16', '2'],
		['√√16', '2'],
		['√3²', '3'],
		['2√3', '3.46410161514'],
		['√{4, 9}', '2, 3'],
		['√-4', 'error A negative number has no real square root: IMSQRT gives the complex one'],
		['√"a"', 'error Not a number: a'],
		['π', '3.14159265359'],
		['2π', '6.28318530718'],
		['2 π', '6.28318530718'],
		['π²', '9.86960440109'],
		['e ^ 1', '2.71828182846'],
		['2 * e', '5.43656365692'],
		['EXP(e - 1)', '5.57494152476'],
		['1 < ∞', 'TRUE'],
		['-∞ < -1e300', 'TRUE'],
		['$x > -∞', 'TRUE'],
		['$d < ∞', 'TRUE'],
		['∞ <> ∞', 'FALSE'],
		['∞ + 1', 'error ∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'],
		['1/∞', 'error ∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'],
		['2 * ∞', 'error ∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'],
		['"a" + ∞', 'error ∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'],
		['-∞', 'error ∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'],
		['SUM(∞, -∞)', 'error ∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'],
		['MAX(∞, 1)', 'error ∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'],
		['2 ± ∞', 'error ∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'],
		// An answer past the largest float is ∞ too: compared it works, and arithmetic with it is no longer text (`∞1`).
		['SUM(1e308, 1e308) > 5', 'TRUE'],
		['SUM(1e308, 1e308) + 1', 'error ∞ can only be compared (as in $x < ∞): arithmetic with it has no number for an answer'],
		['"a" < ∞', 'error ∞ compares only with a number: a'],
		['$list < ∞', 'error ∞ compares only with a number: 1, 4, 9'],
		['e² + 1', '8.38905609893'],
		['e⁻¹ * 2', '0.735758882343'],
		['π(2)', '6.28318530718'],
		['2π($r + 1)', '18.8495559215'],
		['2 * e²', '14.7781121979'],
		['5!', '120'],
		['0!', '1'],
		['$x!', '6'],
		['(1 + 2)!', '6'],
		['2^3!', '64'],
		['-3!', '-6'],
		['3!²', 'not maths'],
		['5.5!', 'error Factorial needs a whole number of 0 or more: 5.5'],
		['(-1)!', 'error Factorial needs a whole number of 0 or more: -1'],
		['171!', 'error 171! is too large for a number: EXACTLY(171!) keeps every digit'],
		['$list!', '1, 24, 362880']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('inside EXACTLY a factorial keeps every digit', () => {
		expect(shown('EXACTLY(25!)')).toBe('15511210043330985984000000')
		expect(shown('25!')).toBe('1.55112100433e+25')
		expect(shown('EXACTLY(5001!)')).toBe('error 5001! is too large to work out exactly')
	})

	test('π and e are their functions, so symbolic maths keeps them exact', () => {
		expect(parseStrict('π')).toMatchObject({
			type: 'call',
			name: 'PI',
			args: []
		})
		expect(parseStrict('e + 1')).toMatchObject({
			type: 'binary',
			left: { type: 'call', name: 'EXP' }
		})
	})
})

describe('superscript powers', () => {
	test.each([
		['3²', '9'],
		['2³', '8'],
		['2¹⁰', '1024'],
		['10⁻³', '0.001'],
		['(1 + 1)³', '8'],
		['-3²', '-9'],
		['2^3²', '512'],
		['2 $x²', '20']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('after a variable’s name they stay part of the name, so no variable is renamed', () => {
		expect(parseStrict('$x²')).toMatchObject({ type: 'variable', name: 'x²' })
		expect(shown('($x)²')).toBe('9')
	})

	test('only straight after a number, a `)` or a constant', () => {
		for (const text of ['3 ²', '3i²', '"a"²', '²', '$x ²']) expect(shown(text)).toBe('not maths')
	})
})

describe('implicit multiplication', () => {
	test.each([
		['2 $x', '6'],
		['2$x', '6'],
		['2 \\$x', '6'],
		['$a $b', '2'],
		['3($a + $b)', '9'],
		['($a + $b)($b + $b)', '12'],
		['$b($x)', '6'],
		['2 $x^2', '18'],
		['1/2 $x', '1.5'],
		['5 $x / 6', '2.5'],
		['-3 $x', '-9'],
		['$x^2 $b', '18'],
		['5! $a', '120']
	])('%s is %s', (text, answer) => {
		expect(shown(text)).toBe(answer)
	})

	test('it is a plain `*` node, binding as `*` does', () => {
		expect(parseStrict('2 $x^2')).toMatchObject({
			type: 'binary',
			op: '*',
			left: { type: 'number' },
			right: { type: 'binary', op: '^' }
		})
		expect(parseStrict('1/2 $x')).toMatchObject({
			type: 'binary',
			op: '*',
			left: { type: 'binary', op: '/' }
		})
	})

	test('never before a function, a number, `{{…}}` or `e`, nor before a `(` after a space', () => {
		for (const text of ['2 SQRT(4)', '$x SIN($x)', '2 3', '$x 3', '2 {{$a}}', '{{$a}} $b', '2 ($a + 1)', '($a) ($b)', '2 e']) expect(shown(text)).toBe('not maths')
	})

	test('a sentence before maths isn’t captured by it', () => {
		expect(findQuery('Chapter 3 ROUND(2.5) =')?.expression).toBe('ROUND(2.5)')
		expect(findQuery('Page 2 (see above) 1 + 1 =')?.expression).toBe('1 + 1')
	})

	test('a number in a sentence before a variable keeps the answer it had: the variable alone', () => {
		const lines: [line: string, answer: string][] = [
			['Pages 1-2 $x =', '$x'],
			['In 2026 $revenue =', '$revenue'],
			['version 2.0 $x =', '$x'],
			['Week 3 $sales =', '$sales'],
			['Total (2) $x =', '$x'],
			['On 12/24 $cost =', '$cost'],
			['Wow 5! $total =', '$total'],
			['Thanks $name! $total =', '$total'],
			['Area: 2 $x + 1 =', '$x + 1']
		]
		expect(lines.map(([line]) => [line, findQuery(line)?.expression])).toEqual(lines)
	})

	test('on its own line, or where nothing shorter is a calculation, it is the calculation', () => {
		expect(findQuery('2 $x + 1 =')?.expression).toBe('2 $x + 1')
		expect(findQuery('- **3($a + $b) =**')?.expression).toBe('3($a + $b)')
		expect(findQuery('| Area | π $r² = |')?.expression).toBe('π $r²')
		// Nothing after `Total` is a calculation without the implicit ×, so the whole product is.
		expect(findQuery('Total 3($a + $b) =')?.expression).toBe('3($a + $b)')
	})
})

describe('`e` only beside an operator, never in prose or `$variables`', () => {
	test('E notation and imaginary numbers keep their letters', () => {
		expect(shown('1.26765060023e+30')).toBe('1.26765060023e+30')
		expect(shown('2e3')).toBe('2000')
		expect(shown('3i')).toBe('3i')
		for (const text of ['2e', '2e + 1', '1.e + 1', '2.5e * 2']) expect(shown(text)).toBe('not maths')
		// Not even a token there, so `2e +` isn't maths being typed either (auto-escape asks `readsAsNoteMaths`).
		for (const text of ['2e + 1', '1 + 2e', '1.5e - 1']) expect(readsAsNoteMaths(text)).toBe(false)
	})

	test('alone, in a word or in a name it is no constant', () => {
		for (const text of ['e', '(e)', 'e e', 'e.g. + 1', 'exp(1) + e2', 'e2 + 1', 'e_x + 1', 'é + 1', 'the + 1']) expect(shown(text)).toBe('not maths')
		for (const text of ['1 + e2', '1 + eπ', '1 + e_x']) expect(readsAsNoteMaths(text)).toBe(false)
		expect(shown('$e + 1')).toBe('6')
		expect(shown('\\$e * 2')).toBe('10')
	})

	test('an assignment of `e` stays text; a line asking for it alone asks nothing', () => {
		const evaluation = evaluateNote(scan('**$grade = e**\n$grade ='), {
			external: () => ({ error: 'none' }),
			isThisNote: () => false
		})
		expect(evaluation.finalValues.get('grade')).toEqual({ value: 'e' })
		expect(findQuery('e =')).toBeNull()
		expect(findQuery('Plan e =')).toBeNull()
	})

	test('"the e * 2 + 1 =" reads `e * 2 + 1` (Math Q10)', () => {
		expect(findQuery('the e * 2 + 1 =')?.expression).toBe('e * 2 + 1')
	})
})

describe('`pi` is π where `e` would be the constant: beside an operator or as an argument', () => {
	test('in any case, as a function name is', () => {
		expect(shown('sin(pi/2)')).toBe('1')
		expect(shown('2 * pi')).toBe(shown('2 * π'))
		expect(shown('Pi * 2')).toBe(shown('π * 2'))
		expect(shown('ROUND(PI, 2)')).toBe('3.14')
		expect(shown('2 * pi²')).toBe(shown('2 * π²'))
		expect(findQuery('Circle: 2 * pi * $r =')?.expression).toBe('2 * pi * $r')
	})

	test('alone, in a word, a name or a call it is no constant', () => {
		for (const text of ['pi', '(pi)', 'pi pi', 'api * 2', 'pi2 + 1', 'pi_x + 1', '2pi + 1', 'pie + 1', 'pi.x + 1']) expect(shown(text)).toBe('not maths')
		expect(shown('pi()')).toBe(shown('PI()'))
		expect(findQuery('Raspberry Pi 4 - 2 =')?.expression).toBe('4 - 2')
		expect(findQuery('pi =')).toBeNull()
	})

	test('in a spreadsheet cell too, where a named range called pi wins over it, as one called e does', () => {
		/** A cell formula's value, with a named range `pi` holding 10 when `named`. */
		const cell = (formula: string, named = false): unknown => {
			const parsed = parseFormula(formula)
			if (!parsed.ok) return parsed.error
			const context = {
				sheetId: 's1',
				row: 0,
				col: 0,
				sheet: () => 's1',
				namedRange: (name: string) => (named && name === 'pi' ? 10 : undefined),
				variable: () => null,
				reference: () => null,
				now: () => new Date(),
				random: Math.random
			} as unknown as EvalContext
			return evaluateCell(parsed.node, context)
		}
		expect(cell('=2*pi')).toBe(2 * Math.PI)
		expect(cell('=SIN(pi/2)')).toBe(1)
		expect(cell('=2*pi', true)).toBe(20)
		// On its own `pi` is a named range, as in Sheets, and with none of that name the constant, as a bare `e` is.
		expect(cell('=pi', true)).toBe(10)
		expect(cell('=pi')).toBe(Math.PI)
	})
})

describe('`!` is a factorial only in note maths', () => {
	test('it must touch its operand, and `5!=` still asks nothing', () => {
		for (const text of ['5 !', '5!!', '!5', '"a"!', '{1}!']) expect(shown(text)).toBe('not maths')
		expect(findQuery('5!=')).toBeNull()
		expect(findQuery('5! =')?.expression).toBe('5!')
		expect(readsAsNoteMaths('5 != 3')).toBe(false)
	})

	test("in a spreadsheet's formula `!` after a sheet's name stays the separator, and the paper notation is read (rule 8)", () => {
		expect(parseFormula("='Sheet 2'!A1")).toMatchObject({
			ok: true,
			node: { type: 'reference' }
		})
		expect(isFormula('=SUM(1, 2)')).toBe(true)
		const resolver = {
			variable: () => ({ value: 3 }),
			reference: () => ({ error: 'none' })
		}
		for (const formula of ['=5!', '=3 × 4', '=√16', '=2 $x', '=3²', '=π', '=e^2 + 1', '=5 ± 1', '=3 ≥ 2']) {
			expect([formula, evaluateFormula(formula, resolver)]).toEqual([formula, evaluate(parseStrict(formula.slice(1))!, resolver)])
		}
		expect(evaluateFormula('=5!', resolver)).toEqual({ value: 120 })
		expect(findQuery('=5! =')).toBeNull()
	})
})

describe('saving beside an older Oxidian, which read this notation as text', () => {
	test("what it saved for the same value is left as it is, so two devices don't rewrite each other's save", () => {
		const same = (stored: unknown, value: unknown) => nextVariables({ variables: { $v: stored }, exact: undefined }, new Map([['v', { value }]]))
		for (const [stored, value] of [
			['3²', 9],
			['2 · 3', 6],
			['20% of 150', 30],
			['150 + 20%', 180],
			['5!', 120],
			['√16', 4],
			['half of 10', 5],
			['2(3)', 6],
			['6 ÷ 2', 3],
			['−3', -3],
			['1 ± 1', [[2, 0]]]
		] as const)
			expect([stored, same(stored, value)]).toEqual([stored, null])
	})

	test('a value that changed is written, and so is text with no new notation in it', () => {
		expect(nextVariables({ variables: { $v: '3²' }, exact: undefined }, new Map([['v', { value: 10 }]]))).toEqual({ variables: { $v: 10 }, exact: null })
		expect(nextVariables({ variables: { $v: '9' }, exact: undefined }, new Map([['v', { value: 9 }]]))).toEqual({ variables: { $v: 9 }, exact: null })
	})
})

describe('answers write back as maths', () => {
	test('a constant’s and a root’s answers are plain numbers, which read again', () => {
		for (const text of ['π * 2', '√2', '5!', '10⁻³']) {
			const answer = shown(text)
			expect(readsAsNoteMaths(answer)).toBe(true)
			expect(shown(answer)).toBe(answer)
		}
	})

	test('tokens: implicit × is zero-width, so every other token keeps its place', () => {
		const tokens = noteTokens('2 $x')!
		expect(tokens.map((token) => [token.kind, token.start, token.end])).toEqual([
			['number', 0, 1],
			['operator', 2, 2],
			['variable', 2, 4]
		])
	})
})
