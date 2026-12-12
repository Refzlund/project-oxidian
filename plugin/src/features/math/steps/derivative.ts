/*
	──────────────────────────────
	      Steps for a derivative (D)
	──────────────────────────────
	D's working: from `D(f, $x)`, each pass applies the rule that fits every derivative still written (the
	outermost ones), until none is left; then the result is worked out and written as D's answer.

	| rule            | D(…) becomes                                |
	|-----------------|---------------------------------------------|
	| constant        | 0 (nothing in it changes with the variable) |
	| variable        | 1                                           |
	| sum             | D(u) ± D(v)                                 |
	| constant factor | c · D(u), D(u) / c                          |
	| product         | D(u) v + u D(v)                             |
	| quotient        | (D(u) v − u D(v)) / v²                      |
	| power           | n uⁿ⁻¹ · D(u) (chain rule when u isn't $x)   |
	| exponential     | cᵘ LN(c) · D(u)                             |
	| a function      | its derivative at u · D(u) (chain rule)     |

	→ KEY: every step holds derivatives, which are checked numerically (`numeric.ts`): each `D(f, $x)` is
	  worked out by a central difference at the sample points, and must agree with the step before within
	  1E-7. The last step, D's own answer, is checked the same way against the step before it.
	→ NOTE: only a first derivative, as an expression. D of a higher order, or D's value at a point, has no
	  steps; nor has a power whose base and exponent both hold the variable (`$x^$x`).
*/

import { arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { exact } from '../value'
import { newSteps } from './expand'
import { unknownsOf } from './numeric'
import { derivativeOf, holds, statementNames } from './statements'
import { constantNode, exactOf, plus } from './terms'
import type { Rule, Steps } from './working'

const value = (n: number): SymNode => ({ type: 'value', value: n })
const times = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '*', left, right })
const over = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '/', left, right })
const minus = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '-', left, right })
const power = (left: SymNode, right: SymNode): SymNode => ({ type: 'binary', op: '^', left, right })
const call = (name: string, ...args: SymNode[]): SymNode => ({ type: 'call', name, args })
const negated = (operand: SymNode): SymNode => ({ type: 'unary', op: '-', operand })

/** Whether a tree changes with the variable. */
const varies = (node: SymNode, variable: string): boolean => unknownsOf(node).includes(variable)

/**
 * Each function's derivative at its argument u (before the chain rule's · D(u)): `SIN` → COS(u).
 * A function not listed has no steps.
 */
const functionDerivatives: Record<string, (u: SymNode) => SymNode> = {
	SIN: (u) => call('COS', u),
	COS: (u) => negated(call('SIN', u)),
	TAN: (u) => power(call('SEC', u), value(2)),
	EXP: (u) => call('EXP', u),
	LN: (u) => over(value(1), u),
	LOG10: (u) => over(value(1), times(u, call('LN', value(10)))),
	SQRT: (u) => over(value(1), times(value(2), call('SQRT', u))),
	ASIN: (u) => over(value(1), call('SQRT', minus(value(1), power(u, value(2))))),
	ACOS: (u) => negated(over(value(1), call('SQRT', minus(value(1), power(u, value(2)))))),
	ATAN: (u) => over(value(1), { type: 'binary', op: '+', left: value(1), right: power(u, value(2)) }),
	SINH: (u) => call('COSH', u),
	COSH: (u) => call('SINH', u),
	SEC: (u) => times(call('SEC', u), call('TAN', u)),
	CSC: (u) => negated(times(call('CSC', u), call('COT', u))),
	COT: (u) => negated(power(call('CSC', u), value(2)))
}

/** One derivative rewritten by its rule: what it becomes and the rule's name. */
interface Rewrite {
	node: SymNode
	rule: string
}

/** `n - 1` for an exponent: worked out when n is a number, else written out. */
function lessOne(exponent: SymNode): SymNode {
	const n = exponent.type === 'value' ? exactOf(exponent.value) : null
	return n ? constantNode(plus(n, exact(-1n))) : minus(exponent, value(1))
}

/** A derivative's inner part times D(u), the chain rule's second factor, left out when u is the variable itself. */
function chained(outer: SymNode, inner: SymNode, variable: string): SymNode {
	return inner.type === 'symbol' && inner.name === variable ? outer : times(outer, derivativeOf(inner, variable))
}

/**
 * @description The rule that fits `D(u, $x)`, and what it becomes.
 * @returns the rewrite, or null when no rule here fits
 */
function rewrite(u: SymNode, variable: string): Rewrite | null {
	if (!varies(u, variable)) return { node: value(0), rule: 'Constant rule' }
	const d = (node: SymNode) => derivativeOf(node, variable)
	switch (u.type) {
		case 'symbol':
			return { node: value(1), rule: 'Variable rule' }
		case 'unary':
			return { node: negated(d(u.operand)), rule: 'Constant factor rule' }
		case 'binary': {
			const { left, right } = u
			if (u.op === '+' || u.op === '-') return { node: { type: 'binary', op: u.op, left: d(left), right: d(right) }, rule: 'Sum rule' }
			if (u.op === '*') {
				if (!varies(left, variable)) return { node: times(left, d(right)), rule: 'Constant factor rule' }
				if (!varies(right, variable)) return { node: times(d(left), right), rule: 'Constant factor rule' }
				return { node: { type: 'binary', op: '+', left: times(d(left), right), right: times(left, d(right)) }, rule: 'Product rule' }
			}
			if (u.op === '/') {
				if (!varies(right, variable)) return { node: over(d(left), right), rule: 'Constant factor rule' }
				return { node: over(minus(times(d(left), right), times(left, d(right))), power(right, value(2))), rule: 'Quotient rule' }
			}
			// A power: the variable only in the base, or only in the exponent.
			if (!varies(right, variable)) {
				const lowered = lessOne(right)
				// u¹ is u, and u⁰ is 1 (u isn't 0 where the power before it has a value).
				const raised = lowered.type === 'value' && lowered.value === 1 ? left : power(left, lowered)
				const outer = lowered.type === 'value' && lowered.value === 0 ? right : times(right, raised)
				const isVariable = left.type === 'symbol' && left.name === variable
				return { node: chained(outer, left, variable), rule: isVariable ? 'Power rule' : 'Power rule and chain rule' }
			}
			if (!varies(left, variable)) {
				const isVariable = right.type === 'symbol' && right.name === variable
				return { node: chained(times(u, call('LN', left)), right, variable), rule: isVariable ? 'Exponential rule' : 'Exponential rule and chain rule' }
			}
			return null
		}
		case 'call': {
			const derivative = u.args.length === 1 ? functionDerivatives[u.name] : undefined
			if (!derivative) return null
			const [inner] = u.args
			const isVariable = inner.type === 'symbol' && inner.name === variable
			return { node: chained(derivative(inner), inner, variable), rule: isVariable ? `Derivative of ${u.name}` : `Derivative of ${u.name} and chain rule` }
		}
		default:
			return null
	}
}

/** The tree with every outermost derivative rewritten by its rule, the rules used, or null when one has none. */
function pass(node: SymNode, rules: string[]): SymNode | null {
	if (node.type === 'call' && node.name === statementNames.derivative) {
		const [inner, variable] = node.args
		if (variable?.type !== 'symbol') return null
		const found = rewrite(inner, variable.name)
		if (!found) return null
		if (!rules.includes(found.rule)) rules.push(found.rule)
		return found.node
	}
	switch (node.type) {
		case 'unary': {
			const operand = pass(node.operand, rules)
			return operand && { ...node, operand }
		}
		case 'binary': {
			const left = pass(node.left, rules)
			const right = left && pass(node.right, rules)
			return right && { ...node, left, right }
		}
		case 'call': {
			const args = node.args.map((arg) => pass(arg, rules))
			return args.every((arg) => arg !== null) ? { ...node, args: args as SymNode[] } : null
		}
		default:
			return node
	}
}

/** The most passes a derivative's working takes. */
const mostPasses = 30

/**
 * @description D's working for a first derivative as an expression.
 * @param answer - D's answer tree, which the working ends at
 * @returns the steps, or null when a rule doesn't fit (a function not listed, `$x^$x`)
 */
export function derivativeSteps(tree: SymNode, variable: string, answer: SymNode): Steps | null {
	const steps = newSteps(derivativeOf(tree, variable))
	// A rule holds where the function has a value: each step may give values where the step before has none.
	const onDomain = { kind: 'derivative' } as const
	for (let round = 0; round < mostPasses && holds(steps.current, statementNames.derivative); round++) {
		const rules: string[] = []
		const next = pass(steps.current, rules)
		if (!next) return null
		steps.add([rules.join('; ')] as Rule, next, onDomain)
	}
	if (holds(steps.current, statementNames.derivative)) return null
	steps.add(['Work it out'], arrange(steps.current))
	steps.finish(['Simplify'], answer)
	return steps
}

/**
 * @description A tree's derivative as an expression, by the same rules (no steps kept): for a substitution
 * in an integral, which needs du.
 * @returns the derivative, worked out with `arrange`, or null when a rule doesn't fit
 */
export function derivativeTree(tree: SymNode, variable: string): SymNode | null {
	let current = derivativeOf(tree, variable)
	for (let round = 0; round < mostPasses && holds(current, statementNames.derivative); round++) {
		const next = pass(current, [])
		if (!next) return null
		current = next
	}
	return holds(current, statementNames.derivative) ? null : arrange(current)
}
