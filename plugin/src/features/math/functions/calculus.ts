/*
	──────────────────────────────
	   D, INTEGRAL, LIMIT, TAYLOR, SUMOF, PRODUCTOF, GRADIENT, JACOBIAN, HESSIAN
	──────────────────────────────
	The calculus functions. Like SIMPLIFY (`symbolic.ts`) they read their arguments as the trees written
	(`call: 'nodes'`), so a `$x` nothing assigns is an unknown in them (Math Q1, Q2), and their work runs as
	maths jobs in the worker (`engines/jobs/calculus.ts`): a cell shows `#BUSY!` and a note "working…" until
	the answer arrives.

	→ KEY: every symbolic answer is checked numerically in the worker before it is shown (`calculus/checks.ts`):
	  a wrong integral, limit or sum is refused rather than given.
	→ KEY: a VALUE (a definite integral, a limit, a sum to ∞, a derivative at a point) is a number: exact
	  while it is a fraction (`1/3`, `120`), a decimal otherwise (`√π` is 1.77245385091), as everywhere
	  outside EXACTLY (Math Q5); inside EXACTLY the exact form (`SQRT(PI())`, `PI()^2 / 6`). An answer still
	  holding an unknown (a derivative, an antiderivative, `$n($n + 1) / 2`) is an expression.
	→ KEY: ∞ is read and written by `math/infinity.ts`: `∞` in note maths, the text "∞"/"inf" in a `=`
	  formula; an infinite limit answers ±Infinity in note maths (shown `∞`) and the text "∞" in a formula.
	→ KEY: where a function no symbolic engine knows stands around the unknown (`GAMMA($x)`), a definite
	  integral, a derivative at a point and a sum with number bounds are worked out numerically on the main
	  thread, within a budget (`calculus/formula-points.ts`); the rest is refused as SIMPLIFY refuses it.
	→ KEY: the unknown each one takes is its own in its expression, whatever the caller assigns (Math Q3,
	  `formula-of.ts` `argumentBinder`): with `$x = 3` above, `D($x^2, $x)` is `2 $x`, never the derivative
	  of the number 9. A bound, point, order or degree is the caller's: `D($x^2, $x, 1, $x)` is 6 there. An
	  answer holding $x stays an expression; SUBS puts the note's value in when that is what is meant.
	→ NOTE: none of these names is a Google Sheets or Excel function (`SUM` and `PRODUCT` are, with another
	  meaning, hence SUMOF and PRODUCTOF); `registry-names.test.ts` keeps it so, and xlsx export writes them
	  as values (`sheets/xlsx-write.ts`).
	→ GOTCHA: like `symbolic.ts`, this file and the registry import each other, so the registry is only read
	  when a function runs, never while this module loads.
*/

import type { EvalContext } from '../../sheets/engine/evaluate'
import { defineNodes, type Binder, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import type { Node } from '../../sheets/engine/parse'
import { err, isMulti, toMatrix, toScalar, type Matrix, type Value } from '../../sheets/engine/values'
import { isCellError, type CellError } from '../../sheets/model'
import { formulaPointsDerivative, formulaPointsIntegral, formulaPointsSeries } from '../calculus/formula-numerics'
import { isKeptIntegral } from '../calculus/port'
import { infiniteValue, infinityAnswer, infinityOf } from '../infinity'
import { jobValue } from '../job-function'
import { symbolic, type CallRule } from '../symbolic/from-tree'
import { crossesToNerdamer, writeProblem } from '../symbolic/nerdamer-syntax'
import type { SymNode } from '../symbolic/node'
import { isRich } from '../value'
import { exactLiterals } from './exactly'
import { argumentBinder } from './formula-of'

/*
	──────────────────────────────
	      Reading the arguments
	──────────────────────────────
*/

/** Calls a tree keeps for nerdamer; the rest are worked out first (`CallRule`), as SIMPLIFY's are. */
const symbolicCalls: CallRule = {
	keeps: crossesToNerdamer,
	readsTrees: (name) => functionDefinitions.get(name)?.call === 'nodes'
}

/**
 * A definite integral's integrand keeps an inner definite INTEGRAL as a call too, so a multiple integral
 * reaches the worker whole and can be worked out numerically there when no inner one has an exact form.
 */
const integrandCalls: CallRule = {
	keeps: (name, count) => crossesToNerdamer(name, count) || (name === 'INTEGRAL' && count === 4),
	readsTrees: symbolicCalls.readsTrees
}

/** A tree for a job, or why it can't be one: the binding's own error, or a `problem` (a function that can't cross). */
type TreeArgument = SymNode | CellError | { problem: CellError }

/**
 * @description An argument as an expression tree for a job: its literals exact (as SIMPLIFY reads them),
 * its values bound, an unassigned `$x` an unknown.
 * @returns the tree; a bound value's error; or `{ problem }` when the tree holds what nerdamer can't take
 *   around an unknown (`GAMMA($x)`), which a numeric way may still work out
 */
function treeArgument(node: Node, bind: Binder, calls: CallRule): TreeArgument {
	const tree = symbolic(exactLiterals(node), bind, calls)
	if (isCellError(tree)) return tree
	const normal = withInfiniteBounds(tree)
	const problem = problemOf(normal)
	return problem ? { problem: err('#VALUE!', problem) } : normal
}

/** Whether a tree argument is a tree. */
const isTree = (argument: TreeArgument): argument is SymNode => !isCellError(argument) && !('problem' in argument)

/** A tree argument's error: its own, or its problem. */
const errorOf = (argument: Exclude<TreeArgument, SymNode>): CellError => ('problem' in argument ? argument.problem : argument)

/** A SymNode bound written as ∞ (a value ±Infinity or a text form, maybe under a sign), as ±Infinity; else null. */
function symbolicInfinity(node: SymNode): number | null {
	if (node.type === 'value') return infiniteValue(node.value)
	if (node.type === 'unary') {
		const inner = symbolicInfinity(node.operand)
		return inner === null ? null : -inner
	}
	return null
}

/** A tree whose kept inner integrals have their ∞ bounds as value nodes holding ±Infinity. */
function withInfiniteBounds(node: SymNode): SymNode {
	switch (node.type) {
		case 'value':
		case 'symbol':
			return node
		case 'unary':
			return { ...node, operand: withInfiniteBounds(node.operand) }
		case 'binary':
			return { ...node, left: withInfiniteBounds(node.left), right: withInfiniteBounds(node.right) }
		case 'call': {
			const args = node.args.map(withInfiniteBounds)
			if (!isKeptIntegral({ ...node, args })) return { ...node, args }
			const bound = (arg: SymNode): SymNode => {
				const infinite = symbolicInfinity(arg)
				return infinite === null ? arg : { type: 'value', value: infinite }
			}
			return { ...node, args: [args[0], args[1], bound(args[2]), bound(args[3])] }
		}
	}
}

/** Why a tree can't go to the worker, or null: `writeProblem`'s reasons, a kept inner integral and its ∞ bounds allowed. */
function problemOf(node: SymNode): string | null {
	if (node.type === 'call' && isKeptIntegral(node)) {
		const bound = (arg: SymNode) => (symbolicInfinity(arg) !== null ? null : problemOf(arg))
		return problemOf(node.args[0]) ?? bound(node.args[2]) ?? bound(node.args[3])
	}
	switch (node.type) {
		case 'value':
		case 'symbol':
			return writeProblem(node)
		case 'unary':
			return problemOf(node.operand)
		case 'binary':
			return problemOf(node.left) ?? problemOf(node.right)
		case 'call':
			if (!crossesToNerdamer(node.name, node.args.length)) return writeProblem(node)
			for (const arg of node.args) {
				const problem = problemOf(arg)
				if (problem) return problem
			}
			return null
	}
}

/**
 * @description The unknown an argument names (`$x` in `D(…, $x)`), or an error: it must be written as a
 * `$name`. A value the caller gives that name doesn't matter: the unknown is the function's own.
 * @param fn - the function's name, for the message
 */
function unknownArgument(node: Node, fn: string): string | CellError {
	if (node.type !== 'variable') return err('#VALUE!', `${fn} needs an unknown such as $x here.`)
	return node.name
}

/** The binder a calculus function reads its expression (its first argument) with: its unknowns its own there. */
const ownIn = (fn: string, args: readonly Node[], bind: Binder): Binder => argumentBinder({ name: fn, args }, 0, bind)

/** Several unknowns, `{$x, $y}` (or one `$x`), with how they were laid out: across (a row) or down (a column). */
interface UnknownList {
	names: string[]
	down: boolean
}

/** The unknowns GRADIENT, JACOBIAN and HESSIAN take, each a `$name`, none twice. */
function unknownListArgument(node: Node, fn: string): UnknownList | CellError {
	const rows = node.type === 'array' ? node.rows : [[node]]
	const down = rows.length > 1
	if (rows.length > 1 && rows.some((row) => row.length !== 1)) return err('#VALUE!', `${fn} takes its unknowns as one row or one column: {$x, $y}.`)
	const names: string[] = []
	for (const item of rows.flat()) {
		const name = unknownArgument(item, fn)
		if (isCellError(name)) return name
		if (names.includes(name)) return err('#VALUE!', `${fn} is given $${name} twice.`)
		names.push(name)
	}
	return { names, down }
}

/** Whether an optional argument was left out (`D(f, $x, , 2)` leaves out the order). */
const leftOut = (node: Node | undefined): boolean => node === undefined || node.type === 'empty'

/**
 * @description A whole-number argument (an order, a degree) between bounds.
 * @param what - what it is, for the message
 */
function wholeArgument(node: Node, bind: Binder, fn: string, what: string, max: number): number | CellError {
	const value = toScalar(bind.value(node))
	if (isCellError(value)) return value
	const number = typeof value === 'number' ? value : typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'exact' && value.den === 1n ? Number(value.num) : Number.NaN
	if (!Number.isInteger(number) || number < 0 || number > max) return err('#NUM!', `${fn}'s ${what} must be a whole number from 0 to ${max}.`)
	return number
}

/**
 * @description A bound or point: ±∞ as a value node holding ±Infinity (`∞` in note maths, "∞"/"inf" in a
 * formula: `math/infinity.ts`), anything else as a tree (it may hold an unknown: `INTEGRAL($x, $x, 0, $a)`).
 */
function boundArgument(node: Node, bind: Binder): SymNode | CellError {
	const written = infinityOf(node)
	if (written !== null) return { type: 'value', value: written }
	if (node.type === 'string' || node.type === 'reference' || node.type === 'external' || node.type === 'variable') {
		const value = bind.value(node)
		const infinite = isMulti(value) ? null : infiniteValue(toScalar(value))
		if (infinite !== null) return { type: 'value', value: infinite }
	}
	const tree = treeArgument(node, bind, symbolicCalls)
	return isTree(tree) ? tree : errorOf(tree)
}

/** Whether a bound is ±∞. */
const isInfiniteBound = (node: SymNode): boolean => node.type === 'value' && typeof node.value === 'number' && !Number.isFinite(node.value)

/** Whether a tree is a number: no unknown in it. */
function isConstant(node: SymNode): boolean {
	if (node.type === 'symbol') return false
	if (node.type === 'unary') return isConstant(node.operand)
	if (node.type === 'binary') return isConstant(node.left) && isConstant(node.right)
	if (node.type === 'call') return node.args.every(isConstant)
	return true
}

/*
	──────────────────────────────
	          Answers
	──────────────────────────────
*/

/** A job's answer as the function gives it: ±Infinity in its dialect (`infinityAnswer`), anything else as it is (`#BUSY!` while pending). */
function answered(value: Value, ctx: EvalContext): Value {
	if (typeof value === 'number' && !Number.isFinite(value) && !Number.isNaN(value)) return infinityAnswer(value, ctx)
	return value
}

/*
	──────────────────────────────
	       The functions
	──────────────────────────────
*/

/** D: the derivative of an order (1 by default) with respect to an unknown; with `at`, its value there. */
function derivative(args: Node[], bind: Binder, ctx: EvalContext): Value {
	const [node, unknown, orderNode, atNode] = args
	const name = unknownArgument(unknown, 'D')
	if (isCellError(name)) return name
	const order = leftOut(orderNode) ? 1 : wholeArgument(orderNode, bind, 'D', 'order', 100)
	if (isCellError(order)) return order
	const at = leftOut(atNode) ? null : boundArgument(atNode, bind)
	if (isCellError(at)) return at
	if (at && isInfiniteBound(at)) return err('#VALUE!', 'D takes its value at a number, not at ∞.')

	const tree = treeArgument(node, ownIn('D', args, bind), symbolicCalls)
	if (isTree(tree)) return answered(jobValue('calculus.derivative', [tree, name, order, at, Boolean(ctx.exact)]), ctx)
	// No symbolic derivative can be formed: at a point given as a number, a numeric one.
	if ('problem' in tree && at && isConstant(at)) return formulaPointsDerivative(node, name, order, at, ownIn('D', args, bind), tree.problem)
	return errorOf(tree)
}

/** INTEGRAL: an antiderivative (two arguments), or the integral between two bounds (four). */
function integral(args: Node[], bind: Binder, ctx: EvalContext): Value {
	const [node, unknown, fromNode, toNode] = args
	const name = unknownArgument(unknown, 'INTEGRAL')
	if (isCellError(name)) return name
	if (leftOut(fromNode) !== leftOut(toNode)) return err('#N/A', 'INTEGRAL takes both bounds, or neither.')
	if (leftOut(fromNode)) {
		const tree = treeArgument(node, ownIn('INTEGRAL', args, bind), symbolicCalls)
		return isTree(tree) ? jobValue('calculus.antiderivative', [tree, name]) : errorOf(tree)
	}
	const from = boundArgument(fromNode, bind)
	if (isCellError(from)) return from
	const to = boundArgument(toNode, bind)
	if (isCellError(to)) return to

	const tree = treeArgument(node, ownIn('INTEGRAL', args, bind), integrandCalls)
	if (isTree(tree)) return answered(jobValue('calculus.definite', [tree, name, from, to, Boolean(ctx.exact)]), ctx)
	if ('problem' in tree && isConstant(from) && isConstant(to)) return formulaPointsIntegral(node, name, from, to, ownIn('INTEGRAL', args, bind), tree.problem)
	return errorOf(tree)
}

/** The sides LIMIT reads from its fourth argument, by their written forms. */
const sides: Readonly<Record<string, 'both' | 'left' | 'right'>> = { '+': 'right', right: 'right', '-': 'left', left: 'left', both: 'both' }

/** LIMIT: the limit as the unknown approaches a point (or ±∞), from both sides or one ("+", "-"). */
function limit(args: Node[], bind: Binder, ctx: EvalContext): Value {
	const [node, unknown, pointNode, sideNode] = args
	const name = unknownArgument(unknown, 'LIMIT')
	if (isCellError(name)) return name
	const point = boundArgument(pointNode, bind)
	if (isCellError(point)) return point
	let side: 'both' | 'left' | 'right' = 'both'
	if (!leftOut(sideNode)) {
		const written = toScalar(bind.value(sideNode))
		if (isCellError(written)) return written
		const found = typeof written === 'string' ? sides[written.trim().toLowerCase()] : undefined
		if (!found) return err('#VALUE!', 'LIMIT’s side is "+" (from the right, above) or "-" (from the left, below).')
		side = found
	}
	const tree = treeArgument(node, ownIn('LIMIT', args, bind), symbolicCalls)
	return isTree(tree) ? answered(jobValue('calculus.limit', [tree, name, point, side, Boolean(ctx.exact)]), ctx) : errorOf(tree)
}

/** TAYLOR: the Taylor polynomial of a degree at a point, in rising powers of ($x - point). */
function taylor(args: Node[], bind: Binder): Value {
	const [node, unknown, pointNode, degreeNode] = args
	const name = unknownArgument(unknown, 'TAYLOR')
	if (isCellError(name)) return name
	const point = boundArgument(pointNode, bind)
	if (isCellError(point)) return point
	if (isInfiniteBound(point)) return err('#VALUE!', 'TAYLOR needs a point that is a number, not ∞.')
	const degree = wholeArgument(degreeNode, bind, 'TAYLOR', 'degree', 30)
	if (isCellError(degree)) return degree
	const tree = treeArgument(node, ownIn('TAYLOR', args, bind), symbolicCalls)
	return isTree(tree) ? jobValue('calculus.taylor', [tree, name, point, degree]) : errorOf(tree)
}

/** SUMOF and PRODUCTOF: the terms for each whole value of the counter from `from` to `to` (which may be ∞). */
function accumulation(kind: 'sum' | 'product') {
	const fn = kind === 'sum' ? 'SUMOF' : 'PRODUCTOF'
	return (args: Node[], bind: Binder, ctx: EvalContext): Value => {
		const [node, unknown, fromNode, toNode] = args
		const name = unknownArgument(unknown, fn)
		if (isCellError(name)) return name
		const from = boundArgument(fromNode, bind)
		if (isCellError(from)) return from
		const to = boundArgument(toNode, bind)
		if (isCellError(to)) return to
		if (isInfiniteBound(from) || (isInfiniteBound(to) && (to as { value: number }).value < 0)) return err('#VALUE!', `${fn} counts up from a number: only its last value may be ∞.`)
		const tree = treeArgument(node, ownIn(fn, args, bind), symbolicCalls)
		if (isTree(tree)) return jobValue(`calculus.${kind}`, [tree, name, from, to, Boolean(ctx.exact)])
		if ('problem' in tree && isConstant(from) && isConstant(to)) return formulaPointsSeries(kind, node, name, from, to, ownIn(fn, args, bind), tree.problem)
		return errorOf(tree)
	}
}

/** GRADIENT: the first derivatives of an expression, laid out as its unknowns are. */
function gradient(args: Node[], bind: Binder): Value {
	const [node, unknowns] = args
	const list = unknownListArgument(unknowns, 'GRADIENT')
	if (isCellError(list)) return list
	const tree = treeArgument(node, ownIn('GRADIENT', args, bind), symbolicCalls)
	if (!isTree(tree)) return errorOf(tree)
	return answeredLayout(jobValue('calculus.jacobian', [[tree], list.names]), list.down)
}

/** A row answer laid out down when the unknowns were (a column `{$x; $y}` gives a column). */
function answeredLayout(value: Value, down: boolean): Value {
	if (!down || !Array.isArray(value)) return value
	const matrix = value as Matrix
	return matrix[0].map((_, column) => matrix.map((row) => row[column]))
}

/** The expressions JACOBIAN takes: an array of them `{f, g}`, or one. */
function expressionListArgument(node: Node, bind: Binder): SymNode[] | CellError {
	const items = node.type === 'array' ? node.rows.flat() : null
	if (items) {
		const trees: SymNode[] = []
		for (const item of items) {
			const tree = treeArgument(item, bind, symbolicCalls)
			if (!isTree(tree)) return errorOf(tree)
			trees.push(tree)
		}
		return trees
	}
	// One argument holding several expressions (a range of cells, a variable holding a list), or one expression.
	const value = node.type === 'reference' || node.type === 'variable' || node.type === 'external' ? bind.value(node) : null
	if (value !== null && isMulti(value)) {
		const trees: SymNode[] = []
		for (const cell of toMatrix(value).flat()) {
			const tree: SymNode | null = isRich(cell) && cell.kind === 'expression' ? cell.node : typeof cell === 'number' || (isRich(cell) && cell.kind === 'exact') ? { type: 'value', value: cell } : null
			if (!tree) return isCellError(cell) ? cell : err('#VALUE!', 'JACOBIAN takes expressions or numbers.')
			const problem = problemOf(tree)
			if (problem) return err('#VALUE!', problem)
			trees.push(tree)
		}
		return trees
	}
	const tree = treeArgument(node, bind, symbolicCalls)
	return isTree(tree) ? [tree] : errorOf(tree)
}

/** JACOBIAN: the first derivatives of several expressions, a row per expression, a column per unknown. */
function jacobian(args: Node[], bind: Binder): Value {
	const [node, unknowns] = args
	const list = unknownListArgument(unknowns, 'JACOBIAN')
	if (isCellError(list)) return list
	const trees = expressionListArgument(node, ownIn('JACOBIAN', args, bind))
	if (isCellError(trees)) return trees
	return jobValue('calculus.jacobian', [trees, list.names])
}

/** HESSIAN: the second derivatives of an expression, row i column j being ∂²/∂xᵢ∂xⱼ. */
function hessian(args: Node[], bind: Binder): Value {
	const [node, unknowns] = args
	const list = unknownListArgument(unknowns, 'HESSIAN')
	if (isCellError(list)) return list
	const tree = treeArgument(node, ownIn('HESSIAN', args, bind), symbolicCalls)
	return isTree(tree) ? jobValue('calculus.hessian', [tree, list.names]) : errorOf(tree)
}

/** The calculus functions, for the registry. */
export const calculusFunctions: FunctionDefinition[] = [
	defineNodes('Math', 'D(expression, unknown, [order], [at])', 'The derivative with respect to an unknown: D($x^3, $x) is 3 $x^2. With at, its value there.', derivative, {
		engine: 'worker'
	}),
	defineNodes('Math', 'INTEGRAL(expression, unknown, [from], [to])', 'The integral: INTEGRAL($x^2, $x) is $x^3 / 3; INTEGRAL($x^2, $x, 0, 3) is 9. A bound may be ∞.', integral, {
		engine: 'worker'
	}),
	defineNodes('Math', 'LIMIT(expression, unknown, point, [side])', 'The limit as the unknown approaches a point or ∞: LIMIT(SIN($x) / $x, $x, 0) is 1. Side "+" or "-" for one side.', limit, {
		engine: 'worker'
	}),
	defineNodes('Math', 'TAYLOR(expression, unknown, point, degree)', 'The Taylor polynomial at a point: TAYLOR(EXP($x), $x, 0, 2) is 1 + $x + $x^2 / 2.', taylor, { engine: 'worker' }),
	defineNodes('Math', 'SUMOF(expression, unknown, from, to)', 'The sum of the expression for each whole value of the unknown from one bound to the other (which may be ∞).', accumulation('sum'), {
		engine: 'worker'
	}),
	defineNodes(
		'Math',
		'PRODUCTOF(expression, unknown, from, to)',
		'The product of the expression for each whole value of the unknown from one bound to the other (which may be ∞).',
		accumulation('product'),
		{
			engine: 'worker'
		}
	),
	defineNodes('Math', 'GRADIENT(expression, unknowns)', 'The first derivatives with respect to each unknown: GRADIENT($x^2 * $y, {$x, $y}) is {2 $x $y, $x^2}.', gradient, { engine: 'worker' }),
	defineNodes('Math', 'JACOBIAN(expressions, unknowns)', 'The first derivatives of each expression with respect to each unknown, a row per expression.', jacobian, { engine: 'worker' }),
	defineNodes('Math', 'HESSIAN(expression, unknowns)', 'The second derivatives with respect to each pair of unknowns.', hessian, { engine: 'worker' })
]
