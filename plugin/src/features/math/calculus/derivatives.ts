/*
	──────────────────────────────
	   Derivatives and gradients
	──────────────────────────────
	What D, GRADIENT, JACOBIAN and HESSIAN work out in the maths worker: nerdamer's `diff`, one order
	at a time, each step checked against the numeric derivative of the step before (`checks.ts`).

	→ KEY: a step that disagrees refuses the answer. A step no sample point can decide (a function with no
	  real value at any of them) is given: `diff` applies rules, it doesn't search, and it is the part of
	  nerdamer that has been right every time it was checked.
*/

import { answerOf, arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import type { Expression, Scalar } from '../value'
import { derivativeVerdict } from './checks'
import { Refused, messageText, nerdamerForPeople, nerdamerName, namesOf, readAnswer, substitute, textOf, valueAnswer, type NerdamerPort } from './port'

/**
 * @description The derivative of a tree with respect to one unknown, as a tree, each order checked.
 * @param names - the job's names; `variable` must be among them
 * @param order - a whole number, 0 for the tree itself
 * @throws Refused when nerdamer can't differentiate it or a step disagrees with the numbers
 */
export function derivativeTree(port: NerdamerPort, tree: SymNode, variable: string, order: number, names: readonly string[]): SymNode {
	let current = tree
	for (let step = 0; step < order; step++) {
		const text = port.run(`diff(${textOf(current, names)},${nerdamerName(variable, names)})`)
		const next = readAnswer(text, names, 'diff')
		if (!next) throw new Refused(`Oxidian can't write this derivative: nerdamer answered ${nerdamerForPeople(text, names)}.`)
		if (derivativeVerdict(current, next, names, variable) === 'disagrees') {
			throw new Refused('The derivative nerdamer found didn’t match the numbers when checked, so it isn’t shown.')
		}
		current = next
	}
	return current
}

/**
 * @description D's answer: the derivative of an order, arranged; or, given a point, its value there.
 * @param at - where to take its value (a tree), or null for the derivative itself
 * @param exactly - the call is inside EXACTLY (see `valueAnswer`)
 */
export function derivative(port: NerdamerPort, tree: SymNode, variable: string, order: number, at: SymNode | null, exactly: boolean): Scalar | Expression {
	const names = namesOf(at ? [tree, at] : [tree], variable)
	const found = derivativeTree(port, tree, variable, order, names)
	if (!at) return answerOf(arrange(found))
	return valueAnswer(valueAt(port, found, variable, at, names), port, exactly)
}

/**
 * @description A tree's value with `variable` replaced by `at`, worked out by nerdamer.
 * @throws Refused when it has none there (a division by zero, ∞)
 */
export function valueAt(port: NerdamerPort, tree: SymNode, variable: string, at: SymNode, names: readonly string[]): SymNode {
	let text: string
	try {
		text = port.run(textOf(substitute(tree, variable, at), names))
	} catch (error) {
		throw new Refused(`It has no value at $${variable} = ${messageText(at)}: ${(error as Error).message}`)
	}
	const value = readAnswer(text, names, 'limit')
	if (!value) throw new Refused(`It has no value at that point (nerdamer answered ${nerdamerForPeople(text, names)}).`)
	return value
}

/**
 * @description JACOBIAN's (and GRADIENT's) answer: each tree's first derivative with respect to each unknown,
 * a row per tree, a column per unknown.
 */
export function jacobian(port: NerdamerPort, trees: readonly SymNode[], variables: readonly string[]): (Scalar | Expression)[][] {
	const names = namesOf(trees, ...variables)
	return trees.map((tree) => variables.map((variable) => answerOf(arrange(derivativeTree(port, tree, variable, 1, names)))))
}

/** HESSIAN's answer: every second derivative of a tree, row i column j being ∂²/∂xᵢ∂xⱼ. */
export function hessian(port: NerdamerPort, tree: SymNode, variables: readonly string[]): (Scalar | Expression)[][] {
	const names = namesOf([tree], ...variables)
	const firsts = variables.map((variable) => derivativeTree(port, tree, variable, 1, names))
	return firsts.map((first) => variables.map((variable) => answerOf(arrange(derivativeTree(port, first, variable, 1, names)))))
}
