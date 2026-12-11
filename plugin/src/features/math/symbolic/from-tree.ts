/*
	──────────────────────────────
	   Parse tree → expression tree
	──────────────────────────────
	Turns what a function that reads trees (`call: 'nodes'`) was given into a `SymNode`, with the binder
	of its call: an assigned `$a` becomes its value, a `$x` nothing assigns stays the unknown `x` (Math
	Q1, Q2), and a `{{…}}` becomes its value. A variable holding an expression is spliced in, so
	`EXPAND($e * 2)` works on `$e`'s tree.

	→ KEY: the conversion keeps what was written: `SQRT(8)` stays a call even with no unknown in it, so a
	  symbolic engine can keep it exact. Only parts an expression can't hold (`%`, comparisons, `&`, a
	  `50%`) are worked out to a value, and only when they read no unknown; with one, they are an error.
	→ NOTE: an `==` is the function's to read (SOLVE splits it into its sides); here it is an error.
*/

import { isCellError, type CellError } from '../../sheets/model'
import type { Binder } from '../../sheets/engine/functions/definition'
import { childNodes, type Node } from '../../sheets/engine/parse'
import { err, isRange, toMatrix, type Value } from '../../sheets/engine/values'
import { isRich } from '../value'
import type { SymBinaryOperator, SymNode } from './node'

/** The operators an expression tree can hold. */
const symbolicOperators = new Set<string>(['+', '-', '*', '/', '^'])

/**
 * A parse tree as an expression tree, its values bound.
 * @param bind - the call's binder: a `$name`'s value or undefined (an unknown), and a part's value
 * @returns the expression, or the first error met: a bound value that is an error, a list, or notation an
 *   expression can't hold around an unknown (`$x % 2`)
 * @example symbolic(parseStrict('$x^2 + $a')!, bind) // with $a = 3: the tree of `$x^2 + 3`
 */
export function symbolic(node: Node, bind: Binder): SymNode | CellError {
	switch (node.type) {
		case 'number':
		case 'string':
		case 'boolean':
		case 'value':
			return { type: 'value', value: node.value }
		case 'variable': {
			const value = bind.variable(node.name)
			return value === undefined ? { type: 'symbol', name: node.name } : fromValue(value)
		}
		case 'external':
			return fromValue(bind.value(node))
		case 'unary': {
			const operand = symbolic(node.operand, bind)
			if (isCellError(operand) || node.op === '+') return operand
			return { type: 'unary', op: '-', operand }
		}
		case 'binary': {
			if (!symbolicOperators.has(node.op)) return worked(node, bind)
			const left = symbolic(node.left, bind)
			if (isCellError(left)) return left
			const right = symbolic(node.right, bind)
			if (isCellError(right)) return right
			return { type: 'binary', op: node.op as SymBinaryOperator, left, right }
		}
		case 'call': {
			const args: SymNode[] = []
			for (const arg of node.args) {
				const converted = symbolic(arg, bind)
				if (isCellError(converted)) return converted
				args.push(converted)
			}
			return { type: 'call', name: node.name, args }
		}
		case 'equation':
			return err('#VALUE!', 'An equation (==) is read by the function it is given to; it is not part of an expression.')
		default:
			return worked(node, bind)
	}
}

/**
 * A part an expression can't hold as written (`10 % 3`, `$a < 2`, `{1, 2}`), as its value: fine while it
 * reads no unknown, an error with one.
 */
function worked(node: Node, bind: Binder): SymNode | CellError {
	if (readsUnknown(node, bind)) return err('#VALUE!', "This can't be part of an expression with an unknown in it: only + - * / ^ and functions can.")
	return fromValue(bind.value(node))
}

/** Whether a tree reads a `$name` nothing assigns. */
function readsUnknown(node: Node, bind: Binder): boolean {
	if (node.type === 'variable') return bind.variable(node.name) === undefined
	return childNodes(node).some((child) => readsUnknown(child, bind))
}

/**
 * A value as an expression part: an expression's own tree, a lone cell of a list or range as itself, an
 * error as the answer, any other scalar as a constant (a blank as 0, as arithmetic reads it).
 */
function fromValue(value: Value): SymNode | CellError {
	if (isRange(value) || Array.isArray(value)) {
		const matrix = toMatrix(value)
		if (matrix.length === 1 && matrix[0].length === 1) return fromValue(matrix[0][0])
		return err('#VALUE!', "A list can't be part of an expression.")
	}
	if (isCellError(value)) return value
	if (isRich(value) && value.kind === 'expression') return value.node
	return { type: 'value', value: value ?? 0 }
}
