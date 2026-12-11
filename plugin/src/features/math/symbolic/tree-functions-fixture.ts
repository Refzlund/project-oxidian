/*
	──────────────────────────────
	   Test-only tree functions
	──────────────────────────────
	No shipped function reads its arguments as trees yet (the symbolic tasks add them), so tests that need
	one register these while they run:

	- QUOTE(expression): its argument as an expression; an equation (`a == b`) as `a - b`.
	- UNKNOWNS(expression): how many different unknowns its argument has, so a test can see which `$name`
	  the binder left unassigned.

	→ GOTCHA: they go into the shared registry, so `useTreeFunctions` removes them after the file's
	  tests; `registry-names.test.ts` must never see them.
*/

import { afterAll, beforeAll } from 'bun:test'
import { defineNodes, type Binder, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import { functionDefinitions } from '../../sheets/engine/functions/registry'
import type { Node } from '../../sheets/engine/parse'
import { isCellError, type CellError } from '../../sheets/model'
import { expression } from '../value'
import { symbolic } from './from-tree'
import type { SymNode } from './node'

/** An argument as an expression tree: an equation as its left side minus its right. */
function argumentTree(arg: Node, bind: Binder): SymNode | CellError {
	if (arg.type !== 'equation') return symbolic(arg, bind)
	const left = symbolic(arg.left, bind)
	if (isCellError(left)) return left
	const right = symbolic(arg.right, bind)
	return isCellError(right) ? right : { type: 'binary', op: '-', left, right }
}

/** The different unknowns in a tree. */
function unknownsIn(node: SymNode, into = new Set<string>()): Set<string> {
	if (node.type === 'symbol') into.add(node.name)
	else if (node.type === 'unary') unknownsIn(node.operand, into)
	else if (node.type === 'binary') {
		unknownsIn(node.left, into)
		unknownsIn(node.right, into)
	} else if (node.type === 'call') for (const arg of node.args) unknownsIn(arg, into)
	return into
}

/** QUOTE(expression): its argument as an expression. */
export const quote: FunctionDefinition = defineNodes('Math', 'QUOTE(expression)', 'Test only: its argument, as an expression.', ([arg], bind) => {
	const tree = argumentTree(arg, bind)
	return isCellError(tree) ? tree : expression(tree)
})

/** UNKNOWNS(expression): how many different unknowns its argument has. */
export const unknowns: FunctionDefinition = defineNodes('Math', 'UNKNOWNS(expression)', 'Test only: the number of unknowns in its argument.', ([arg], bind) => {
	const tree = argumentTree(arg, bind)
	return isCellError(tree) ? tree : unknownsIn(tree).size
})

/** Registers QUOTE and UNKNOWNS for the calling test file's tests, and removes them after. */
export function useTreeFunctions(): void {
	const registry = functionDefinitions as Map<string, FunctionDefinition>
	beforeAll(() => {
		registry.set('QUOTE', quote)
		registry.set('UNKNOWNS', unknowns)
	})
	afterAll(() => {
		registry.delete('QUOTE')
		registry.delete('UNKNOWNS')
	})
}
