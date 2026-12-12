/*
	──────────────────────────────
	   Equations, derivatives and integrals in a working
	──────────────────────────────
	A working's steps are expression trees (`SymNode`). Solving and calculus need a few more things to
	write, so they are trees too, as calls with names no formula function can have:

	| node                                 | means                                   |
	|--------------------------------------|-----------------------------------------|
	| `=`(left, right)                     | the equation left = right                |
	| `or`(eq, eq, …)                      | one of the equations holds (roots)       |
	| `and`(eq, eq, …)                     | all of them hold (a system)              |
	| `none`()                             | no solution                              |
	| `D`(f, x)                            | the derivative of f with respect to x    |
	| `∫`(f, x)                            | an antiderivative of f with respect to x |

	→ KEY: `D` is the formula function's own name and is written as it is called (`D(f, $x)`). The others
	  are lower case or symbols, which a formula's function names never are (they are upper case), so a
	  working's statement can't be taken for a call the user wrote.
	→ NOTE: an equation, `or`, `and` and `none` stand only at the top of a step; `D` and `∫` stand anywhere
	  inside an expression.
*/

import type { SymNode } from '../symbolic/node'

/** The name of each kind of statement node (see the header). */
export const statementNames = { equation: '=', or: 'or', and: 'and', none: 'none', derivative: 'D', integral: '∫' } as const

/** An equation node's two sides. */
export interface Equation {
	left: SymNode
	right: SymNode
}

/** The equation left = right. */
export const equation = (left: SymNode, right: SymNode): SymNode => ({ type: 'call', name: statementNames.equation, args: [left, right] })

/** One of the equations holds; a single one stands alone, none is "no solution". */
export function either(equations: readonly SymNode[]): SymNode {
	if (equations.length === 0) return { type: 'call', name: statementNames.none, args: [] }
	return equations.length === 1 ? equations[0] : { type: 'call', name: statementNames.or, args: equations }
}

/** All the equations hold (a system). */
export const all = (equations: readonly SymNode[]): SymNode => ({ type: 'call', name: statementNames.and, args: equations })

/** d/dx of a tree. */
export const derivativeOf = (node: SymNode, variable: string): SymNode => ({
	type: 'call',
	name: statementNames.derivative,
	args: [node, { type: 'symbol', name: variable }]
})

/** An antiderivative of a tree. */
export const integralOf = (node: SymNode, variable: string): SymNode => ({
	type: 'call',
	name: statementNames.integral,
	args: [node, { type: 'symbol', name: variable }]
})

/** Whether a node is a call of a name. */
export const isCall = (node: SymNode, name: string): boolean => node.type === 'call' && node.name === name

/** Whether a node is a statement about equations (an equation, `or`, `and` or `none`) rather than an expression. */
export const isStatement = (node: SymNode): boolean =>
	isCall(node, statementNames.equation) || isCall(node, statementNames.or) || isCall(node, statementNames.and) || isCall(node, statementNames.none)

/**
 * @description A statement's equations: one for an equation, each of `or`'s or `and`'s, none for `none`.
 * @returns them, or null for a node that isn't a statement
 */
export function equationsOf(node: SymNode): Equation[] | null {
	if (node.type !== 'call') return null
	if (node.name === statementNames.equation) return [{ left: node.args[0], right: node.args[1] }]
	if (node.name === statementNames.or || node.name === statementNames.and) {
		const found = node.args.map(equationsOf)
		return found.every((one) => one?.length === 1) ? found.map((one) => (one as Equation[])[0]) : null
	}
	return node.name === statementNames.none ? [] : null
}

/** Whether a tree holds a node of a name anywhere. */
export function holds(node: SymNode, name: string): boolean {
	switch (node.type) {
		case 'call':
			return node.name === name || node.args.some((arg) => holds(arg, name))
		case 'unary':
			return holds(node.operand, name)
		case 'binary':
			return holds(node.left, name) || holds(node.right, name)
		default:
			return false
	}
}
