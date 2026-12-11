import { describe, expect, test } from 'bun:test'
import type { Node } from '../../sheets/engine/parse'
import { evaluateNote, type NoteContext } from '../evaluate'
import { evaluate, isCalculation, parseStrict, readsAsNoteMaths, type Resolver, type Result } from '../expression'
import { separatesArguments } from '../function-context'
import { findQuery } from '../query'
import { assignedExpression, scan } from '../scan'
import { evaluateFormula } from '../spreadsheet-functions'
import { grammar, parseTokens, type Notation } from './grammar'
import { notations } from './notations'
import { tokenize } from './tokens'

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

	test('`%` is the remainder, op `mod`; a `{{…}}` is an `external` that knows its target', () => {
		expect(parseStrict('10 % 3')).toMatchObject({ type: 'binary', op: 'mod' })
		expect(calc('10 % 3')).toEqual({ value: 1 })
		expect(parseStrict('{{$a}}')).toMatchObject({ type: 'external', raw: '$a', target: { kind: 'variable', name: 'a' } })
	})

	test('precedence: signs under `^`, `^` right to left, comparisons loosest', () => {
		expect(shapeOf('-2^2')).toBe('(-(2 ^ 2))')
		expect(shapeOf('2^-3*4')).toBe('((2 ^ (-3)) * 4)')
		expect(shapeOf('2^3^2')).toBe('(2 ^ (3 ^ 2))')
		expect(shapeOf('1 - 2 - 3')).toBe('((1 - 2) - 3)')
		expect(shapeOf('$a < $b + 1')).toBe('($a < ($b + 1))')
		expect(shapeOf('1 + 2 * 3 % 4')).toBe('(1 + ((2 * 3) mod 4))')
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
		expect(calc('{1, 2; 3}')).toEqual({ error: 'Function ARRAY_COL parameter 2 has mismatched column size. Expected: 2. Actual: 1.' })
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
	test('`==` directly in an argument makes an equation, the loosest operator there', () => {
		expect(shapeOf('SOLVE($x^2 + 1 == 0, $x)')).toBe('SOLVE(((($x ^ 2) + 1) == 0) $x)')
		expect(shapeOf('F($a < 1 == TRUE)')).toBe('F((($a < 1) == boolean))')
	})

	test('nowhere else, and not twice', () => {
		for (const text of ['$a == 1', '($x == 1)', 'F(($x == 1))', 'F(1 == 2 == 3)', '{1 == 2}', 'F(1 = = 2)', 'F(1 === 2)', 'F(1 ==)']) {
			expect([text, parseStrict(text)]).toEqual([text, null])
		}
	})

	test("has no value outside a function that reads it, so it isn't mistaken for TRUE or FALSE", () => {
		expect(calc('ABS(1 == 1)')).toEqual({ error: 'An equation (==) can only be given to a function that solves it, such as SOLVE' })
		expect(evaluateFormula('=ABS(1 == 1)', { variable: missing, reference: () => ({ error: 'none' }) })).toEqual({
			error: 'An equation (==) can only be given to a function that solves it.'
		})
	})

	test("an assignment asking for its answer keeps its `=`: the equation's `==` and bracketed `=` don't end the maths", () => {
		expect(assignedExpression(' SOLVE($x^2 == 4, $x) =')).toBe('SOLVE($x^2 == 4, $x)')
		expect(assignedExpression(' SOLVE($x^2 == 4, $x) = 2')).toBe('SOLVE($x^2 == 4, $x)')
		expect(assignedExpression(' F({1, 2} == {3, 4}) =')).toBe('F({1, 2} == {3, 4})')
		// As before: what isn't maths before its `=` stays whole.
		expect(assignedExpression(' $a == $b =')).toBe('$a == $b =')
		expect(assignedExpression(' IF($a = 1, 2, 3) =')).toBe('IF($a = 1, 2, 3) =')
		expect(assignedExpression(' 1 === 2 =')).toBe('1 === 2 =')
		expect(assignedExpression(' $a + 5 = 8')).toBe('$a + 5')
	})

	test('a bold assignment asking for an equation-taking answer is an assignment plus a calculation', () => {
		const found = scan('**$r = ROUND($x == 1, 2) =**')
		expect(found.assignments).toMatchObject([{ name: 'r', expression: 'ROUND($x == 1, 2)', source: 'bold' }])
		expect(found.queries).toMatchObject([{ expression: 'ROUND($x == 1, 2)' }])
		// Bold equations keep their single `=`: `==` makes none.
		expect(scan('**$x + 1 == 3**').equations).toEqual([])
	})
})

describe('adding a notation', () => {
	/** `!` after an operand, and `3i` read before the number `3`: what a later task's module looks like. */
	const factorial: Notation = {
		name: 'test factorial',
		readers: [
			{ order: 150, read: ({ text }, at) => (/^\d+i(?![\p{L}\p{N}_])/u.test(text.slice(at)) ? { kind: 'string', value: 'imaginary', start: at, end: at + text.slice(at).search(/i/) + 1 } : null) },
			{ order: 770, read: ({ text }, at) => (text[at] === '!' ? { kind: 'operator', op: '!', start: at, end: at + 1 } : null) }
		],
		infix: [{ symbol: '!', power: 50, parse: (left, token) => ({ type: 'postfix', op: '!', operand: left, start: left.start, end: token.end }) }],
		evaluators: [{ type: 'postfix', op: '!', value: (operand) => ({ value: operand === 5 ? 120 : null }) }]
	}
	const extended = grammar([...notations, factorial])
	const read = (text: string) => {
		const tokens = tokenize(text, extended.readers)
		return tokens && parseTokens(tokens, extended)
	}

	test('its module plus one line in the list: readers slot in by order, rules join the tables', () => {
		expect(shape(read('2 * 5! + 1')!)).toBe('((2 * (5!)) + 1)')
		expect(read('3i')).toMatchObject({ type: 'string', value: 'imaginary' })
		expect(extended.evaluators.get('postfix !')?.value(5, read('5!') as never)).toEqual({ value: 120 })
		// Without it, nothing reads `!`.
		expect(parseStrict('5!')).toBeNull()
	})

	test('a node only a missing notation works out says so', () => {
		const postfix: Node = { type: 'postfix', op: '!', operand: { type: 'number', value: 5, start: 0, end: 1 }, start: 0, end: 2 }
		expect(evaluate(postfix, { variable: missing, reference: () => ({ error: 'none' }) })).toEqual({ error: "Note maths can't work out the postfix ! yet" })
	})

	test('a notation may not take a symbol another already reads', () => {
		const clash: Notation = { name: 'clash', infix: [{ symbol: '+', power: 20, parse: () => null }] }
		expect(() => grammar([...notations, clash])).toThrow('Note maths: clash and core both have a infix rule for +')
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
