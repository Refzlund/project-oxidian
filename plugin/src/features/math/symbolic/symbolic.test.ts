import { describe, expect, test } from 'bun:test'
import { callDefinition, type EvalContext } from '../../sheets/engine/evaluate'
import { define, defineLazy, defineNodes, type Binder, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import { parseFormula, type Node } from '../../sheets/engine/parse'
import { err } from '../../sheets/engine/values'
import { valueOf, workbookWith } from '../../sheets/engine/workbook-fixture'
import { evaluateNote, type NoteContext } from '../../variables/evaluate'
import { evaluate as evaluateNoteMaths, formatValue, parseStrict } from '../../variables/expression'
import { scan } from '../../variables/scan'
import { sameValue } from '../compare'
import { complex, exact, expression, quantity, type Expression, type Scalar } from '../value'
import { exactText, insertText, noteText, readExact } from '../value-text'
import type { SymBinaryOperator, SymNode } from './node'
import { latexSyntax, markdownSyntax, noteSyntax } from './print'
import { readExpression } from './read'
import { quote, useTreeFunctions } from './tree-functions-fixture'

const x: SymNode = { type: 'symbol', name: 'x' }
const num = (value: Scalar): SymNode => ({ type: 'value', value })
const bin = (op: SymBinaryOperator, left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op, left, right })
const neg = (operand: SymNode): SymNode => ({ type: 'unary', op: '-', operand })

/** A style that writes unknowns as `$name` and numbers plainly, for the printers on their own. */
const plain = { number: String, scalar: (value: Scalar) => (typeof value === 'number' || typeof value === 'string' ? String(value) : noteText(value as never)), symbol: (name: string) => `$${name}`, spaced: true }

useTreeFunctions()

const context: NoteContext = {
	external: (target) => (target.kind === 'property' ? { value: 10 } : { error: 'No such note' }),
	isThisNote: () => false
}

/** The answers of a note's calculations, as shown. */
const answers = (note: string) =>
	evaluateNote(scan(note), context).answers.map((a) => ('error' in a.result ? `error: ${a.result.error}` : formatValue(a.result.value)))

describe('a function that reads trees (`call: nodes`)', () => {
	test('gets an unassigned `$x` as an unknown and an assigned `$a` as its value (Math Q1)', () => {
		expect(answers('**$a = 3**\nQUOTE($x^2 + $a) =')).toEqual(['$x^2 + 3'])
		expect(answers('QUOTE(2 * $x + {{rate}}) =')).toEqual(['2 $x + 10'])
	})

	test('anywhere else an unassigned `$x` is still the error it was (Math Q2)', () => {
		expect(answers('$x * 2 =')).toEqual(['error: $x is not assigned above this line'])
		expect(answers('ABS($x) =')).toEqual(['error: $x is not assigned above this line'])
	})

	test("an assigned error is that error, not an unknown; a list can't be part of one", () => {
		expect(answers('**$e = 1/0**\nQUOTE($e + $x) =')).toEqual(['error: Division by zero'])
		expect(answers('**$l = {1, 2}**\nQUOTE($l + $x) =')).toEqual(["error: A list can't be part of an expression."])
	})

	test('a variable holding an expression is spliced in, so the next function works on its tree', () => {
		expect(answers('**$e = QUOTE($x + 1) =**\nQUOTE($e * 2) =')).toEqual(['$x + 1', '($x + 1) * 2'])
	})

	test('a resolver that can say nothing of what is assigned counts every name as assigned', () => {
		const bare = { variable: (name: string) => ({ error: `$${name} is not assigned above this line` }), reference: () => ({ error: 'none' }) }
		expect(evaluateNoteMaths(parseStrict('UNKNOWNS($x)')!, bare)).toEqual({ error: '$x is not assigned above this line', code: '#NAME?' })
		expect(evaluateNoteMaths(parseStrict('UNKNOWNS($x)')!, { ...bare, isAssigned: () => false })).toEqual({ value: 1 })
	})

	test('solving for an unknown, the sought variable counts as assigned to each guess', () => {
		// UNKNOWNS($y) is 0 while $y has its guess, so `0 + $y = 3`; were $y an unknown there, it would be 2.
		expect(evaluateNote(scan('**UNKNOWNS($y) + $y = 3**'), context).finalValues.get('y')).toEqual({ value: 3 })
	})

	test('an equation in its argument reaches it as one (`==`)', () => {
		expect(answers('QUOTE($x^2 == 4) =')).toEqual(['$x^2 - 4'])
		expect(scan('**$r = QUOTE($x == 1) =**').assignments).toMatchObject([{ name: 'r', expression: 'QUOTE($x == 1)' }])
	})

	test('works in `=` formulas too, in notes and with an unknown', () => {
		expect(answers('**$a = 2**\n=QUOTE($x / $a)')).toEqual(['$x / 2'])
		expect(answers('=QUOTE($x == 0) =')).toEqual(['$x - 0'])
	})

	test('keeps what was written: a call stays a call, MOD too; `%` before an operand is refused, with an unknown or without (rule 3)', () => {
		expect(answers('QUOTE(SQRT(8) * $x) =')).toEqual(['SQRT(8) $x'])
		expect(answers('QUOTE(MOD(10, 3) + $x) =')).toEqual(['MOD(10, 3) + $x'])
		expect(answers('QUOTE(10 % 3 + $x) =')).toEqual(['error: % is a percentage (50% is 0.5). For the remainder, write MOD(10, 3)'])
		expect(answers('QUOTE($x % 3) =')).toEqual(['error: % is a percentage (50% is 0.5). For the remainder, write MOD($x, 3)'])
	})
})

describe('the calling conventions', () => {
	/** A formula's context with `$a` = 3, `$x` unknown and everything else unknown by name. */
	const formulaContext = (extra: Partial<EvalContext> = {}): EvalContext => ({
		sheetId: null,
		row: 0,
		col: 0,
		sheet: () => err('#REF!'),
		range: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[null]] }),
		dynamicRange: (sheetId, range) => ({ kind: 'range', sheetId, range, values: [[null]] }),
		isFormula: () => false,
		namedRange: () => undefined,
		variable: (name) => (name === 'a' ? 3 : err('#NAME?', `Unknown variable $${name}`)),
		reference: () => err('#REF!'),
		now: () => new Date(0),
		random: () => 0.5,
		...extra
	})
	/** The argument trees of `F(…)`. */
	const argsOf = (list: string): Node[] => {
		const parsed = parseFormula(`=F(${list})`)
		if (!parsed.ok || parsed.node.type !== 'call') throw new Error(list)
		return parsed.node.args
	}
	const binderOf = (ctx: EvalContext): Binder => ({ variable: (name) => (ctx.isUnknown?.(name) ? undefined : ctx.variable(name)), value: () => 0, exactly: () => 0 })
	const seen: string[] = []
	const record = (call: 'values' | 'exact'): ((args: unknown[]) => string) => (args) => {
		seen.push(call)
		return `${call}:${args.join(',')}`
	}
	const both: FunctionDefinition = { ...defineNodes('Math', 'F(a, [b])', '', () => null), call: 'values', impl: record('values'), exact: record('exact') }

	test('a `values` function answers with `exact` in exact mode, else `impl`, in a note and a cell alike (one language)', () => {
		const run = (extra: Partial<EvalContext>) => callDefinition(both, argsOf('1, 2'), { variable: () => undefined, value: (node) => (node.type === 'number' ? node.value : null), exactly: () => null }, formulaContext(extra))
		expect(run({})).toBe('values:1,2')
		expect(run({ exact: true })).toBe('exact:1,2')
		const onlyImpl: FunctionDefinition = { ...both, exact: undefined }
		expect(callDefinition(onlyImpl, argsOf('1'), { variable: () => undefined, value: () => 7, exactly: () => 7 }, formulaContext({ exact: true }))).toBe('values:7')
	})

	test('a `nodes` function gets the trees as written and a binder; unknowns only where the context says so', () => {
		let got: { args: Node[]; a: unknown; x: unknown } | null = null
		const spy: FunctionDefinition = defineNodes('Math', 'F(a, b)', '', (args, bind) => {
			got = { args, a: bind.variable('a'), x: bind.variable('x') }
			return 1
		})
		const args = argsOf('$x + 1, {{note}}')
		const withUnknowns = formulaContext({ isUnknown: (name) => name === 'x' })
		callDefinition(spy, args, binderOf(withUnknowns), withUnknowns)
		expect(got!.args).toBe(args)
		expect([got!.a, got!.x]).toEqual([3, undefined])
		// A workbook has no `isUnknown` yet: there `$x` reads as its own error.
		callDefinition(spy, args, binderOf(formulaContext()), formulaContext())
		expect(got!.x).toEqual(err('#NAME?', 'Unknown variable $x'))
	})

	test('values are worked out left to right before the call; thunks only when asked, in the order asked', () => {
		const asked: unknown[] = []
		const spy: Binder = { variable: () => undefined, value: (node) => (asked.push(node.type === 'number' ? node.value : node.type), 0), exactly: () => 0 }
		const lazy = defineLazy('Logical', 'F(a, b, c)', '', ([a, , c]) => (c(), a()))
		callDefinition(lazy, argsOf('1, 2, 3'), spy, formulaContext())
		expect(asked).toEqual([3, 1])
		asked.length = 0
		callDefinition(define('Math', 'F(a, b, c)', '', () => 0), argsOf('1, 2, 3'), spy, formulaContext())
		expect(asked).toEqual([1, 2, 3])
	})

	test('IF in note maths works out only the branch it takes', () => {
		const read: string[] = []
		const resolver = { variable: (name: string) => (read.push(name), { value: 1 }), reference: () => ({ error: 'none' }) }
		expect(evaluateNoteMaths(parseStrict('IF(TRUE, $a, $b) + IFERROR($c, $d)')!, resolver)).toEqual({ value: 2 })
		expect(read).toEqual(['a', 'c'])
	})

	test('a cell whose formula holds an equation reads the cells in it: it recalculates when they change', () => {
		const book = workbookWith({ A1: '5', B1: '=QUOTE(A1 == 2)' })
		expect(noteText(valueOf(book, 'B1') as Expression)).toBe('5 - 2')
		expect([...book.setInput('s1', 'A1', '7')].sort()).toEqual(['s1!A1', 's1!B1'])
		expect(noteText(valueOf(book, 'B1') as Expression)).toBe('7 - 2')
	})

	test('the argument count is checked for every convention', () => {
		expect(callDefinition(quote, [], binderOf(formulaContext()), formulaContext())).toEqual(err('#N/A', 'Wrong number of arguments to QUOTE. Expected 1 arguments, but got 0 arguments.'))
	})

	test('the functions that took thunks still do, EXACTLY and the symbolic functions read trees, and every other one takes values', () => {
		const shipped = [...functionDefinitions.values()].filter((d) => d.name !== 'QUOTE' && d.name !== 'UNKNOWNS')
		const byCall = (call: string) => shipped.filter((d) => d.call === call).map((d) => d.name).sort()
		expect(byCall('thunks')).toEqual(['CHOOSE', 'IF', 'IFERROR', 'IFNA', 'IFS', 'SWITCH'])
		// EXACTLY makes its argument's literals exact before working it out (`math/functions/exactly.ts`); the
		// symbolic functions (`math/functions/symbolic.ts`), the calculus ones (`math/functions/calculus.ts`) and SOLVE
		// (`math/functions/solve.ts`; INTERVAL reads ∞ as a bound) read unknowns; the searches bind their variables in
		// the trees (`math/functions/optimise.ts`); ODE and DSOLVE read their equations' D(…) as notation
		// (`math/functions/differential.ts`).
		const calculus = ['D', 'GRADIENT', 'HESSIAN', 'INTEGRAL', 'JACOBIAN', 'LIMIT', 'PRODUCTOF', 'SUMOF', 'TAYLOR']
		const searches = ['CURVEFIT', 'FINDROOT', 'MAXIMIZE', 'MINIMIZE']
		const differential = ['DSOLVE', 'ODE']
		const solving = ['INTERVAL', 'SOLVE']
		expect(byCall('nodes')).toEqual(['CANCEL', 'COLLECT', 'EXACTLY', 'EXPAND', 'FACTOR', 'SIMPLIFY', 'SUBS', ...searches, ...calculus, ...differential, ...solving].sort())
		expect(byCall('values').length).toBe(shipped.length - 30)
	})
})

describe('printing', () => {
	const cubic = bin('+', bin('^', x, num(3)), bin('*', num(6), bin('^', x, num(2))))

	test('note syntax writes `\\$` only before the unknowns Q4 asks it to', () => {
		const product = bin('*', x, { type: 'symbol', name: 'y' })
		expect(noteSyntax(product, plain)).toBe('$x $y')
		expect(noteSyntax(product, plain, (before) => before.length > 0)).toBe('$x \\$y')
		// A text constant's `$` isn't an unknown's, so it is left alone.
		expect(noteSyntax(bin('+', num('$5'), x), plain, () => true)).toBe('$5 + \\$x')
		expect(insertText(expression(product), (before) => before.endsWith(' '))).toBe('$x \\$y')
	})

	test('the Markdown form shows as the note syntax once Markdown has read its escapes', () => {
		const tree = bin('*', { type: 'symbol', name: '_a' }, bin('+', { type: 'symbol', name: 'b_' }, num(1)))
		const markdown = markdownSyntax(tree, plain)
		expect(markdown).toBe('\\$\\_a(\\$b\\_ + 1)')
		expect(markdown.replace(/\\(.)/g, '$1')).toBe(noteSyntax(tree, plain))
	})

	test('LaTeX', () => {
		const latex = (node: SymNode) => latexSyntax(node, plain, 'frac')
		// Full size where asked, in the fraction's parts too; a power's fractions are the line's size whatever is asked.
		const full = (node: SymNode) => latexSyntax(node, plain, 'dfrac')
		expect(full(bin('/', bin('/', num(1), x), num(exact(2n, 3n))))).toBe('\\dfrac{\\dfrac{1}{x}}{\\dfrac{2}{3}}')
		expect(full(bin('^', bin('/', num(1), x), bin('/', num(1), num(2))))).toBe('\\left(\\dfrac{1}{x}\\right)^{\\frac{1}{2}}')
		expect(full(bin('^', x, num(exact(1n, 3n))))).toBe('x^{\\frac{1}{3}}')
		expect(full({ type: 'call', name: 'SQRT', args: [bin('/', x, num(2))] })).toBe('\\sqrt{\\dfrac{x}{2}}')
		expect(latex(cubic)).toBe('x^{3} + 6 \\cdot x^{2}')
		expect(latex(bin('/', bin('+', x, num(1)), num(2)))).toBe('\\frac{x + 1}{2}')
		expect(latex(bin('^', bin('/', num(1), x), num(2)))).toBe('\\left(\\frac{1}{x}\\right)^{2}')
		expect(latex(neg(bin('^', x, num(2))))).toBe('-x^{2}')
		expect(latex(bin('^', neg(x), num(2)))).toBe('\\left(-x\\right)^{2}')
		expect(latex(bin('-', x, bin('-', x, num(1))))).toBe('x - \\left(x - 1\\right)')
		expect(latex(bin('*', bin('+', x, num(1)), x))).toBe('\\left(x + 1\\right) \\cdot x')
		expect(latex({ type: 'call', name: 'SQRT', args: [x] })).toBe('\\sqrt{x}')
		expect(latex({ type: 'call', name: 'SIN', args: [x] })).toBe('\\sin\\left(x\\right)')
		expect(latex({ type: 'call', name: 'NORM.DIST', args: [x, num(0)] })).toBe('\\operatorname{NORM.DIST}\\left(x, 0\\right)')
		expect(latex(bin('*', { type: 'symbol', name: 'my_rate' }, num(2)))).toBe('\\mathrm{my\\_rate} \\cdot 2')
		expect(latex(num(exact(-1n, 3n)))).toBe('-\\frac{1}{3}')
		expect(latex(bin('*', num(1.5e30), x))).toBe('1.5 \\times 10^{30} \\cdot x')
		expect(latex(bin('+', num(complex(1, 2)), x))).toBe('\\text{1 + 2i} + x')
		// In text, `^`, `~` and `\` are written by name: `\^` and `\~` are accents, `\\` a line break.
		expect(latex(bin('*', num(quantity(9.81, 'm/s^2')), x))).toBe('\\text{9.81 m/s\\textasciicircum{}2} \\cdot x')
		expect(latex(num('a~b\\c {d} 5% & $e'))).toBe('\\text{a\\textasciitilde{}b\\textbackslash{}c \\{d\\} 5\\% \\& \\$e}')
		// A name that isn't one letter is upright, its `_` escaped: `$_` is no subscript.
		expect(latex(bin('+', { type: 'symbol', name: '_' }, { type: 'symbol', name: 'θ' }))).toBe('\\mathrm{\\_} + θ')
	})
})

describe('reading an expression back', () => {
	/** A random expression tree: constants of several kinds, unknowns, signs, operators and calls. */
	function randomTree(random: () => number, depth = 0): SymNode {
		const pick = <T>(options: readonly T[]) => options[Math.floor(random() * options.length)]
		const leaves: SymNode[] = [x, { type: 'symbol', name: 'rate' }, num(0), num(2), num(2.5), num(-3), num(-0.25), num(1e21), num(exact(1n, 3n)), num(exact(-7n, 2n)), num(exact(2n ** 100n)), num(exact(-(2n ** 70n))), num(true), num('a "b"')]
		if (depth > 3 || random() < 0.3) return pick(leaves)
		const shape = random()
		if (shape < 0.15) return neg(randomTree(random, depth + 1))
		if (shape < 0.25) return { type: 'call', name: pick(['SIN', 'ROUND', 'NORM.DIST']), args: [randomTree(random, depth + 1), randomTree(random, depth + 1)] }
		return bin(pick(['+', '-', '*', '/', '^'] as const), randomTree(random, depth + 1), randomTree(random, depth + 1))
	}

	test('its exact text reads back as an expression with the same exact text, for 3000 random trees', () => {
		let state = 4242
		const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648)
		const differ: string[] = []
		for (let i = 0; i < 3000; i++) {
			const value = expression(randomTree(random))
			const text = exactText(value)
			if (!text.includes('$')) continue
			const back = readExact(text) as Expression | undefined
			if (!back || exactText(back) !== text || !sameValue(back, value)) differ.push(text)
		}
		expect(differ.slice(0, 10)).toEqual([])
	})

	test('it undoes the exact shorthand and runs nothing', () => {
		expect(readExpression('$x / (1/3)')?.node).toEqual(bin('/', x, num(exact(1n, 3n))))
		expect(readExpression('$x / (1 / 3)')?.node).toEqual(bin('/', x, bin('/', num(1), num(3))))
		expect(readExpression('-2.5 * $x')?.node).toEqual(bin('*', num(-2.5), x))
		expect(readExpression('ROUND($x, 2)')?.node).toEqual({ type: 'call', name: 'ROUND', args: [x, num(2)] })
		// `\$x`, as a note may hold it, is the same unknown.
		expect(readExpression('\\$x + 1')?.node).toEqual(bin('+', x, num(1)))
		expect(parseStrict('$x + {{$a}}')).not.toBeNull()
		expect(readExpression('$x + {{$a}}')).toBeNull()
	})

	test('text nested deeper than the stack is unreadable, not a crash: the plain value wins', () => {
		expect(readExact(`$x + ${'('.repeat(20_000)}1${')'.repeat(20_000)}`)).toBeUndefined()
	})
})
