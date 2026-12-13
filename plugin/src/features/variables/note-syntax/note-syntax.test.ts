import { describe, expect, test } from 'bun:test'
import type { Node } from '../../sheets/engine/parse'
import { evaluateNote, type NoteContext } from '../evaluate'
import { evaluate, isCalculation, parseStrict, readsAsNoteMaths, type Resolver, type Result } from '../expression'
import { separatesArguments } from '../function-context'
import { findQuery } from '../query'
import { assignedExpression, scan } from '../scan'
import { evaluateFormula, isFormula } from '../spreadsheet-functions'
import { equationRefused } from './equations'
import { grammar, parseTokens, type Notation } from './grammar'
import { notations } from './notations'
import { tokenize } from './tokens'
import { useTreeFunctions } from '../../math/symbolic/tree-functions-fixture'

const missing = (name: string): Result => ({ error: `$${name} is not assigned above this line` })

/** A note maths expression's value, with `vars` assigned. */
const calc = (text: string, vars: Record<string, unknown> = {}) => {
	const node = parseStrict(text)
	if (!node) throw new Error(`${text} is not note maths`)
	return evaluate(node, {
		variable: (name) => (name in vars ? { value: vars[name] } : missing(name)),
		reference: () => ({ error: 'No reference' })
	})
}

/** A tree as nested prefix text, positions left out, for checking how it groups. */
function shape(node: Node): string {
	switch (node.type) {
		case 'number':
			return String(node.value)
		case 'variable':
			return `$${node.name}`
		case 'unary':
			return `(${node.op}${shape(node.operand)})`
		case 'binary':
		case 'equation':
			return `(${shape(node.left)} ${node.type === 'equation' ? '==' : node.op} ${shape(node.right)})`
		case 'call':
			return `${node.name}(${node.args.map(shape).join(' ')})`
		case 'array':
			return `{${node.rows.map((row) => row.map(shape).join(' ')).join(' ; ')}}`
		case 'postfix':
			return `(${shape(node.operand)}${node.op})`
		case 'percent':
			return `(${shape(node.operand)}%)`
		default:
			return node.type
	}
}

const shapeOf = (text: string) => {
	const node = parseStrict(text)
	return node && shape(node)
}

describe('the tree', () => {
	test("is the spreadsheet engine's, with positions in the text", () => {
		expect(parseStrict(' $a + 2')).toEqual({
			type: 'binary',
			op: '+',
			left: { type: 'variable', name: 'a', start: 1, end: 3 },
			right: { type: 'number', value: 2, start: 6, end: 7 },
			start: 1,
			end: 7
		})
		// A bracketed part covers its brackets, as in formulas.
		expect(parseStrict('(1)')).toMatchObject({ type: 'number', start: 0, end: 3 })
	})

	test('`%` is a percentage, a `percent` node; a `{{…}}` is an `external` that knows its target', () => {
		expect(parseStrict('50%')).toMatchObject({ type: 'percent', operand: { type: 'number', value: 50 } })
		expect(calc('50%')).toEqual({ value: 0.5 })
		expect(parseStrict('10 % 3')).toBeNull()
		expect(parseStrict('{{$a}}')).toMatchObject({ type: 'external', raw: '$a', target: { kind: 'variable', name: 'a' } })
	})

	test('precedence: signs under `^`, `^` right to left, `%` tightest, `&` under comparisons, comparisons loosest', () => {
		expect(shapeOf('-2^2')).toBe('(-(2 ^ 2))')
		expect(shapeOf('2^-3*4')).toBe('((2 ^ (-3)) * 4)')
		expect(shapeOf('2^3^2')).toBe('(2 ^ (3 ^ 2))')
		expect(shapeOf('1 - 2 - 3')).toBe('((1 - 2) - 3)')
		expect(shapeOf('$a < $b + 1')).toBe('($a < ($b + 1))')
		expect(shapeOf('1 + 2 * 3%^2')).toBe('(1 + (2 * ((3%) ^ 2)))')
		expect(shapeOf('1 + 2 & 3 < 4')).toBe('(((1 + 2) & 3) < 4)')
		// `=` compares only inside brackets or arguments (or after a leading `=`): a top-level ` = ` asks in a note.
		expect(shapeOf('($a = 1 + 2)')).toBe('($a = (1 + 2))')
		expect(parseStrict('$a = 1')).toBeNull()
	})
})

describe('array literals', () => {
	test('`,` between elements, `;` between rows, as in formulas', () => {
		expect(shapeOf('{1, 2; 3, 4}')).toBe('{1 2 ; 3 4}')
		expect(calc('{1, 2; 3, 4}')).toEqual({ value: [[1, 2], [3, 4]] })
		expect(calc('{1; 2}')).toEqual({ value: [[1], [2]] })
		expect(calc('{$a, $a * 2}', { a: 3 })).toEqual({ value: [[3, 6]] })
		expect(calc('SUM({1, 2; 3, 4})')).toEqual({ value: 10 })
	})

	test('worth the same as the formula `={…}`', () => {
		const resolver: Resolver = {
			variable: (name) => (name === 'a' ? { value: 1 } : missing(name)),
			reference: (target) => (target.kind === 'variable' ? { value: 2 } : { error: 'none' })
		}
		for (const text of ['{1, 2; 3, 4}', '{1, {2, 3}}', '{5}', '{1, 2; 3}', '{ {{$a}}, $a}']) {
			const note = evaluate(parseStrict(text)!, resolver)
			const formula = evaluateFormula(`=${text}`, resolver)
			expect([text, note]).toEqual([text, formula])
		}
		// An element's error stays in its place, in note rules' own words.
		expect(calc('{1/0, 2}')).toMatchObject({ value: [[{ error: '#DIV/0!', message: 'Division by zero' }, 2]] })
		expect(calc('{1, 2; 3}')).toEqual({ error: 'Function ARRAY_COL parameter 2 has mismatched column size. Expected: 2. Actual: 1.', code: '#VALUE!' })
	})

	test('arithmetic and comparisons work element by element, as in Sheets, `+` with text too', () => {
		expect(calc('{1, 2} + 1')).toEqual({ value: [[2, 3]] })
		expect(calc('{1, 2} + {3, 4}')).toEqual({ value: [[4, 6]] })
		expect(calc('{1, 2} * 2')).toEqual({ value: [[2, 4]] })
		expect(calc('-{1, 2}')).toEqual({ value: [[-1, -2]] })
		// With text, `+` joins element by element, as `&` does (rule 6); text Sheets reads as a number is added.
		expect(calc('"Scores: " + $list', { list: [1, 2, 3] })).toEqual({ value: [['Scores: 1', 'Scores: 2', 'Scores: 3']] })
		expect(calc('$list + " points"', { list: [1, 2, 3] })).toEqual({ value: [['1 points', '2 points', '3 points']] })
		expect(calc('"5" + {1, 2}')).toEqual({ value: [[6, 7]] })
		// Every element the same error: the note shows that error, with its reason, not `#VALUE!, #VALUE!, #VALUE!`.
		expect(calc('"x" * $list', { list: [1, 2, 3] })).toEqual({ error: 'Not a number: x', code: '#VALUE!' })
		// A comparison too (rule 19).
		expect(calc('{1, 2} < 2')).toEqual({ value: [[true, false]] })
		// The smaller is stretched over the larger; a list from a property works alike.
		expect(calc('{1, 2} + {10; 20}')).toEqual({ value: [[11, 12], [21, 22]] })
		expect(calc('$list * 2', { list: [1, 2, 3] })).toEqual({ value: [[2, 4, 6]] })
		expect(calc('$list + 1', { list: [1, 2, 3] })).toEqual({ value: [[2, 3, 4]] })
		// A list's text element joins in its own place, as `"a" + 1` joins.
		expect(calc('{1, "a"} + 1')).toEqual({ value: [[2, 'a1']] })
		// An element's error stays in its place, as in the array; where every element is that error, the list is it.
		expect(calc('{1, 0} / {1, 0}')).toMatchObject({ value: [[1, { error: '#DIV/0!', message: 'Division by zero' }]] })
		expect(calc('{1, 0} / 0')).toEqual({ error: 'Division by zero', code: '#DIV/0!' })
		expect(calc('{1, 2, 3} + {1, 2}')).toMatchObject({ value: [[2, 4, { error: '#N/A' }]] })
	})

	test('a calculation only when an element is one', () => {
		expect(isCalculation(parseStrict('{1, 2}')!)).toBe(false)
		expect(isCalculation(parseStrict('{1, $a}')!)).toBe(true)
		expect(findQuery('The pair {1, 2} =')).toBeNull()
		expect(findQuery('Both {$a, $b} =')?.expression).toBe('{$a, $b}')
		// An unknown function inside one is prose, as anywhere else.
		expect(findQuery('See {Smith(2020), $a} =')).toBeNull()
	})

	test('`{{` is always a reference, and a stray `}` or `}}` is no maths', () => {
		expect(parseStrict('{{1, 2}, {3, 4}}')).toBeNull()
		expect(parseStrict('{{{$a}}, 2}')).toBeNull()
		expect(calc('{ {{$a}}, 2}')).toMatchObject({ value: [[{ error: '#VALUE!', message: 'No reference' }, 2]] })
		expect(readsAsNoteMaths('{{')).toBe(false)
		expect(readsAsNoteMaths('107}}')).toBe(false)
		expect(readsAsNoteMaths('2 }')).toBe(false)
		// A `}` after the array it closed is stray too.
		expect(readsAsNoteMaths('{1} }')).toBe(false)
		expect(readsAsNoteMaths('SUM({1, {2}}) + 3}}')).toBe(false)
		expect(readsAsNoteMaths('SUM({1,')).toBe(true)
		expect(parseStrict('{}')).toBeNull()
		expect(parseStrict('{1, 2')).toBeNull()
	})

	test('`;` separates arguments as before, and means nothing outside a call or an array', () => {
		expect(calc('ROUND(2.567; 1)')).toEqual({ value: 2.6 })
		expect(parseStrict('1; 2')).toBeNull()
		expect(parseStrict('(1; 2)')).toBeNull()
		// The typing rule that writes `;` as `,` still leaves a row break alone.
		expect(separatesArguments('ROUND(2.5')).toBe(true)
		expect(separatesArguments('SUM({1, 2')).toBe(false)
	})
})

describe('equations', () => {
	useTreeFunctions()

	test('`==` directly in an argument of a function that reads trees makes an equation, the loosest operator there', () => {
		expect(shapeOf('QUOTE($x^2 + 1 == 0)')).toBe('QUOTE(((($x ^ 2) + 1) == 0))')
		expect(shapeOf('QUOTE($a < 1 == TRUE)')).toBe('QUOTE((($a < 1) == boolean))')
	})

	test('nowhere else, and not twice: in any other function, or outside one, `==` is no maths, as before', () => {
		const texts = ['$a == 1', '($x == 1)', 'QUOTE(($x == 1))', 'QUOTE(1 == 2 == 3)', '{1 == 2}', 'QUOTE(1 = = 2)', 'QUOTE(1 === 2)', 'QUOTE(1 ==)']
		for (const text of [...texts, 'IF($a == 1, 1, 2)', 'ABS(1 == 1)', 'SUM($x == 1, 2)', 'QUOTE(ABS($x == 1))']) {
			expect([text, parseStrict(text)]).toEqual([text, null])
		}
	})

	test('in `=` formulas too: only a function that reads trees takes one, so IFERROR still meets the refusal, which says how to compare', () => {
		const resolver = { variable: missing, reference: () => ({ error: 'none' }) }
		expect(evaluateFormula('=IFERROR(IF(1==5,1,2),0)', resolver)).toEqual({ error: equationRefused, code: '#ERROR!' })
		expect(evaluateFormula('=QUOTE($x == 1)', { ...resolver, isAssigned: () => false })).toMatchObject({ value: { kind: 'expression' } })
		// A resolver that can't say what is assigned counts every name as assigned: `$x` is its own error.
		expect(evaluateFormula('=QUOTE($x == 1)', resolver)).toEqual({ error: '$x is not assigned above this line', code: '#NAME?' })
		// A bare word on either side of the equation is prose, as anywhere in a formula in a note.
		expect(isFormula('=QUOTE(total == 3)')).toBe(false)
		expect(isFormula('=QUOTE(3 == B2)')).toBe(false)
		expect(isFormula('=QUOTE($x == 3)')).toBe(true)
	})

	test("an assignment asking for its answer keeps its `=`: a bracketed `=`, an equation's `==` included, doesn't end the maths", () => {
		expect(assignedExpression(' QUOTE($x^2 == 4) =')).toBe('QUOTE($x^2 == 4)')
		expect(assignedExpression(' QUOTE($x^2 == 4) = 2')).toBe('QUOTE($x^2 == 4)')
		expect(assignedExpression(' QUOTE({1, 2} == {3, 4}) =')).toBe('QUOTE({1, 2} == {3, 4})')
		// `==` written to compare asks too, and the value is its refusal, as a remainder's is (`$a %3 + 1 =`).
		expect(assignedExpression(' IF($a == 1, 2, 3) =')).toBe('IF($a == 1, 2, 3)')
		// As before: what isn't maths before its `=` stays whole (a top-level `==` is no comparison either).
		expect(assignedExpression(' $a == $b =')).toBe('$a == $b =')
		// `=` compares inside an argument (rule 7), so this is maths asking for its answer.
		expect(assignedExpression(' IF($a = 1, 2, 3) =')).toBe('IF($a = 1, 2, 3)')
		expect(assignedExpression(' 1 === 2 =')).toBe('1 === 2 =')
		expect(assignedExpression(' $a + 5 = 8')).toBe('$a + 5')
	})

	test('a bold assignment asking for an equation-taking answer is an assignment plus a calculation', () => {
		const found = scan('**$r = QUOTE($x == 1) =**')
		expect(found.assignments).toMatchObject([{ name: 'r', expression: 'QUOTE($x == 1)', source: 'bold' }])
		expect(found.queries).toMatchObject([{ expression: 'QUOTE($x == 1)' }])
		// Bold equations keep their single `=`: `==` makes none.
		expect(scan('**$x + 1 == 3**').equations).toEqual([])
	})
})

describe('adding a notation', () => {
	/**
	 * `‰` after an operand, and `3i` read before the number `3` and before the real imaginary notation (order
	 * 150, `imaginary.ts`): what a later task's module looks like. (`!` was the example until the paper
	 * notation made it the real factorial, `notation.ts`.)
	 */
	const perMille: Notation = {
		name: 'test per mille',
		readers: [
			{ order: 140, read: ({ text }, at) => (/^\d+i(?![\p{L}\p{N}_])/u.test(text.slice(at)) ? { kind: 'string', value: 'imaginary', start: at, end: at + text.slice(at).search(/i/) + 1 } : null) },
			{ order: 770, read: ({ text }, at) => (text[at] === '‰' ? { kind: 'operator', op: '‰', start: at, end: at + 1 } : null) }
		],
		infix: [{ symbol: '‰', power: 50, parse: (left, token) => ({ type: 'postfix', op: '‰', operand: left, start: left.start, end: token.end }) }],
		evaluators: [{ type: 'postfix', op: '‰', value: (operand) => ({ value: operand === 5 ? 0.005 : null }) }]
	}
	const extended = grammar([...notations(), perMille])
	const read = (text: string) => {
		const tokens = tokenize(text, extended.readers)
		return tokens && parseTokens(text, tokens, extended).node
	}

	test('its module plus one line in the list: readers slot in by order, rules join the tables', () => {
		expect(shape(read('2 * 5‰ + 1')!)).toBe('((2 * (5‰)) + 1)')
		expect(read('3i')).toMatchObject({ type: 'string', value: 'imaginary' })
		expect(extended.evaluators.get('postfix ‰')?.value(5, read('5‰') as never)).toEqual({ value: 0.005 })
		// Without it, nothing reads `‰`.
		expect(parseStrict('5‰')).toBeNull()
	})

	test('a node only a missing notation works out says so', () => {
		const postfix: Node = { type: 'postfix', op: '‰', operand: { type: 'number', value: 5, start: 0, end: 1 }, start: 0, end: 2 }
		expect(evaluate(postfix, { variable: missing, reference: () => ({ error: 'none' }) })).toEqual({ error: "Maths can't work out the postfix ‰ yet", code: '#ERROR!' })
	})

	test('a notation may not take a symbol another already reads', () => {
		const clash: Notation = { name: 'clash', infix: [{ symbol: '+', power: 20, parse: () => null }] }
		expect(() => grammar([...notations(), clash])).toThrow('Maths grammar: clash and core both have a infix rule for +')
	})
})

describe('whole notes', () => {
	const context: NoteContext = { external: () => ({ error: 'none' }), isThisNote: () => false }

	test('arrays assign, calculate and answer', () => {
		const note = '**$m = {1, 2; 3, 4}**\nTotal SUM($m) =\n**$row = {$m}**'
		const evaluation = evaluateNote(scan(note), context)
		expect(evaluation.answers.map((a) => a.result)).toEqual([{ value: 10 }])
		expect(evaluation.finalValues.get('m')).toEqual({ value: [[1, 2], [3, 4]] })
	})
})

describe('common input that used to get nothing, through a whole note', () => {
	const context: NoteContext = { external: () => ({ error: 'none' }), isThisNote: () => false }
	/** Each line's answer in a note with `$a` = 3 and `$rent` = 900 above them: its value, or `error` and why. */
	const answers = (...lines: string[]) =>
		evaluateNote(scan(['**$a = 3**', '**$rent = 900**', ...lines].join('\n')), context).answers.map(({ query, result }) => [
			query.expression,
			'value' in result ? result.value : `error ${result.error}`
		])

	test('pi beside an operator, a fraction of a whole, and == written to compare', () => {
		expect(answers('sin(pi/2) =', '½ of 150 =', '⅓ of $rent =', 'IF($a == 3, 1, 2) =', '=IF($a == 3, 1, 2)')).toEqual([
			['sin(pi/2)', 1],
			['½ of 150', 75],
			['⅓ of $rent', 300],
			['IF($a == 3, 1, 2)', `error ${equationRefused}`],
			['=IF($a == 3, 1, 2)', `error ${equationRefused}`]
		])
	})

	test('a refusal names an inline formula as written, never the stand-in it was read as', () => {
		expect(answers('$\\frac12$ 2 + 1 =', '$\\frac12$ % 3 + 1 =')).toEqual([
			['$\\frac12$ 2 + 1', "error A number after $\\frac12$ isn't multiplied by it: write $\\frac12$ * 2"],
			['$\\frac12$ % 3 + 1', 'error % is a percentage (50% is 0.5). For the remainder, write MOD($\\frac12$, 3)']
		])
	})
})
