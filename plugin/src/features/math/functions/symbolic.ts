/*
	──────────────────────────────
	   SIMPLIFY, EXPAND, FACTOR, COLLECT, CANCEL, SUBS
	──────────────────────────────
	The first symbolic functions: they read their arguments as the trees written (`call: 'nodes'`), so a
	`$x` nothing assigns is an unknown there (Math Q1), and answer an expression (`$x + 1`) or a number.
	Their work runs as maths jobs in the worker (nerdamer, `engines/jobs/nerdamer.ts`), so typing never
	waits for it: a cell shows `#BUSY!` and a note "working…" until the answer arrives.

	→ KEY: only these functions see unknowns (Math Q2). Anywhere else `$totl * 2 =` with `$totl` unassigned
	  still says it isn't assigned, so a typo stays visible.
	→ KEY: a written decimal is read exactly, as EXACTLY reads it: `SIMPLIFY(0.5 $x + $x)` is `3 $x / 2`,
	  not `1.5 $x`. A variable keeps its own value (a float stays a float), as in EXACTLY.
	→ KEY: none of these names is a Google Sheets function (`SUBSTITUTE` is Sheets' text function, hence
	  SUBS); `registry-names.test.ts` keeps it so. EXPAND is an Excel function, so formulas using any of
	  them export to xlsx as their values (`sheets/xlsx-write.ts`).
	→ NOTE: a call these can't send to nerdamer is worked out first where it can be (it reads no unknown,
	  or it is another symbolic function, whose answer is spliced in); around an unknown it is refused,
	  naming the functions that can be used (`symbolic/nerdamer-syntax.ts`).
→ GOTCHA: this file and the registry import each other (it asks the registry which calls read trees;
  `job-function.ts` imports it too), so it must be loaded through the registry: a module that imports it
  first throws "Cannot access 'symbolicFunctions' before initialization". Hence xlsx export lists these
  names itself rather than importing them.
*/

import { defineNodes, type Binder, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import type { Node } from '../../sheets/engine/parse'
import { err, type Value } from '../../sheets/engine/values'
import { isCellError, type CellError } from '../../sheets/model'
import { jobValue } from '../job-function'
import { symbolic, type CallRule } from '../symbolic/from-tree'
import { crossesToNerdamer, writeProblem } from '../symbolic/nerdamer-syntax'
import type { SymNode } from '../symbolic/node'
import { exactLiterals } from './exactly'
import { argumentBinder } from './formula-of'

/** Which calls an argument keeps for nerdamer; the rest are worked out first (see `CallRule`). */
const nerdamerCalls: CallRule = {
	keeps: crossesToNerdamer,
	// (Looked up when called: the registry lists this module's functions, so it is still being built while this loads.)
	readsTrees: (name) => functionDefinitions.get(name)?.call === 'nodes'
}

/**
 * @description An argument as an expression tree for a job: its literals exact, its values bound (an
 * unassigned `$x` an unknown), and checked to be one nerdamer can be sent.
 * @returns the tree, or an error: a bound value's own error (an answer still being worked out stays one),
 *   or `#VALUE!` saying why the tree can't be worked with symbolically
 */
export function expressionArgument(node: Node, bind: Binder): SymNode | CellError {
	const tree = symbolic(exactLiterals(node), bind, nerdamerCalls)
	if (isCellError(tree)) return tree
	const problem = writeProblem(tree)
	return problem ? err('#VALUE!', problem) : tree
}

/**
 * The name of the unknown an argument names (`$x` in `COLLECT(…, $x)`), or an error: it must be written as
 * a `$name`. A value the caller gives that name doesn't matter: the unknown is the function's own where it
 * binds it (`formula-of.ts` `argumentBinder`).
 * @param fn - the function's name, for the message
 */
export function unknownArgument(node: Node, fn: string): string | CellError {
	if (node.type !== 'variable') return err('#VALUE!', `${fn} needs an unknown such as $x here.`)
	return node.name
}

/** A job over one argument's tree: its answer, `#BUSY!` while it is worked out, or the argument's error. */
function treeJob(fn: string, node: Node, bind: Binder): Value {
	const tree = expressionArgument(node, bind)
	return isCellError(tree) ? tree : jobValue(fn, [tree])
}

/** COLLECT: the expression's terms grouped by their power of the unknown. */
function collect(args: Node[], bind: Binder): Value {
	const [node, unknown] = args
	const name = unknownArgument(unknown, 'COLLECT')
	if (isCellError(name)) return name
	const tree = expressionArgument(node, argumentBinder({ name: 'COLLECT', args }, 0, bind))
	return isCellError(tree) ? tree : jobValue('nerdamer.collect', [tree, name])
}

/**
 * @description A tree with each unknown named in `values` replaced by its tree, all in one pass: what is
 * put in is not looked through again, so `$x → $y, $y → $x` swaps the two.
 * @param values - each unknown's name (without `$`) and the tree that replaces it
 */
function substituted(tree: SymNode, values: ReadonlyMap<string, SymNode>): SymNode {
	switch (tree.type) {
		case 'value':
			return tree
		case 'symbol':
			return values.get(tree.name) ?? tree
		case 'unary':
			return { ...tree, operand: substituted(tree.operand, values) }
		case 'binary':
			return { ...tree, left: substituted(tree.left, values), right: substituted(tree.right, values) }
		case 'call':
			return { ...tree, args: tree.args.map((arg) => substituted(arg, values)) }
	}
}

/**
 * SUBS: the expression with a value put in for each unknown named, all at once (`SUBS($x + $y, $x, $y, $y,
 * $x)` swaps them), then worked out. A value may itself be an expression with unknowns. The unknowns are its
 * own in the expression, the values the caller's: below `**$x = 2**`, `SUBS($x^2, $x, $x + 1)` is 9.
 */
function subs(args: Node[], bind: Binder): Value {
	const [node, ...pairs] = args
	if (pairs.length % 2 !== 0) return err('#N/A', 'SUBS takes the expression, then each unknown followed by its value.')
	const values = new Map<string, SymNode>()
	for (let i = 0; i < pairs.length; i += 2) {
		const name = unknownArgument(pairs[i], 'SUBS')
		if (isCellError(name)) return name
		if (values.has(name)) return err('#VALUE!', `SUBS is given $${name} twice.`)
		const value = expressionArgument(pairs[i + 1], bind)
		if (isCellError(value)) return value
		values.set(name, value)
	}
	// Replaced in the finished tree, not while reading it: an unknown inside what is already worked out (a
	// variable holding an expression, a nested SIMPLIFY's answer) is only there once the tree is built.
	const tree = expressionArgument(node, argumentBinder({ name: 'SUBS', args }, 0, bind))
	return isCellError(tree) ? tree : jobValue('nerdamer.subs', [substituted(tree, values)])
}

/** The symbolic functions, for the registry. */
export const symbolicFunctions: FunctionDefinition[] = [
	defineNodes(
		'Math',
		'SIMPLIFY(expression)',
		'The expression in a simpler form, unknowns such as $x kept: SIMPLIFY(($x^2 - 1) / ($x - 1)) is $x + 1.',
		([node], bind) => treeJob('nerdamer.simplify', node, bind),
		{ engine: 'worker' }
	),
	defineNodes('Math', 'EXPAND(expression)', 'The expression multiplied out: EXPAND(($x + 2)^2) is $x^2 + 4 $x + 4.', ([node], bind) => treeJob('nerdamer.expand', node, bind), {
		engine: 'worker'
	}),
	defineNodes('Math', 'FACTOR(expression)', 'The expression as a product of factors: FACTOR($x^2 - 5 $x + 6) is ($x - 2)($x - 3).', ([node], bind) => treeJob('nerdamer.factor', node, bind), {
		engine: 'worker'
	}),
	defineNodes('Math', 'COLLECT(expression, unknown)', 'The expression multiplied out, its terms grouped by their power of the unknown.', collect, { engine: 'worker' }),
	defineNodes('Math', 'CANCEL(expression)', 'The expression as one fraction with what its top and bottom share cancelled.', ([node], bind) => treeJob('nerdamer.cancel', node, bind), {
		engine: 'worker'
	}),
	defineNodes('Math', 'SUBS(expression, unknown, value, [unknown2, value2, …])', 'The expression with each unknown replaced by its value: SUBS($x^2 + 1, $x, 3) is 10.', subs, {
		engine: 'worker'
	})
]
