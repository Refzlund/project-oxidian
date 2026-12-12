/*
	──────────────────────────────
	   Derivatives, gradients, Taylor
	──────────────────────────────
	What D, GRADIENT, JACOBIAN, HESSIAN and TAYLOR work out in the maths worker: nerdamer's `diff`, one order
	at a time, each step checked against the numeric derivative of the step before (`checks.ts`).

	→ KEY: a step that disagrees refuses the answer. A step no sample point can decide (a function with no
	  real value at any of them) is given: `diff` applies rules, it doesn't search, and it is the part of
	  nerdamer that has been right every time it was checked.
	→ KEY: TAYLOR builds its polynomial itself, from the derivatives at the point divided by k!, so each
	  coefficient comes from a checked derivative; it is written in rising powers of ($x - a), as a series is.
	  nerdamer's own `taylor` writes `(-1/2)*(-1+x)^2+…-1+x` and gives up silently on `sqrt(x)` at 0.
*/

import { answerOf, arrange } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { exact, type Expression, type Scalar } from '../value'
import { derivativeVerdict, parameterSets, realOrNull } from './checks'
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

/**
 * @description TAYLOR's answer: Σ f⁽ᵏ⁾(a)/k! ($x - a)^k for k up to the degree, in rising powers.
 * @param point - a, a tree without the variable in it
 * @throws Refused when a derivative has no value at the point (`SQRT($x)` at 0: no Taylor polynomial there)
 */
export function taylor(port: NerdamerPort, tree: SymNode, variable: string, point: SymNode, degree: number): Scalar | Expression {
	const names = namesOf([tree, point], variable)
	const shift: SymNode = isZero(point) ? { type: 'symbol', name: variable } : arrange({ type: 'binary', op: '-', left: { type: 'symbol', name: variable }, right: point })
	const terms: SymNode[] = []
	let current = tree
	let factorial = 1n
	for (let k = 0; k <= degree; k++) {
		if (k > 0) {
			current = derivativeTree(port, current, variable, 1, names)
			factorial *= BigInt(k)
		}
		const coefficient = coefficientAt(port, current, variable, point, names)
		const power: SymNode = k === 0 ? { type: 'value', value: 1 } : k === 1 ? shift : { type: 'binary', op: '^', left: shift, right: { type: 'value', value: k } }
		terms.push({ type: 'binary', op: '*', left: { type: 'binary', op: '/', left: coefficient, right: { type: 'value', value: exact(factorial) } }, right: power })
	}
	const sum = terms.reduce((total, term) => ({ type: 'binary', op: '+', left: total, right: term }))
	return answerOf(arrange(sum, { ascending: true }))
}

/** Whether a tree is the number 0. */
const isZero = (node: SymNode): boolean => node.type === 'value' && node.value === 0

/**
 * A derivative's value at the Taylor point, as a tree free of the variable and finite at the sample values
 * of any other unknown.
 * @throws Refused when it has no finite value there
 */
function coefficientAt(port: NerdamerPort, derivativeTree: SymNode, variable: string, point: SymNode, names: readonly string[]): SymNode {
	const notSmooth = new Refused(`It has no Taylor polynomial at $${variable} = ${messageText(point)}: a derivative has no value there.`)
	let value: SymNode
	try {
		value = valueAt(port, derivativeTree, variable, point, names)
	} catch {
		throw notSmooth
	}
	const real = realOrNull(value, names)
	if (real && parameterSets(names, null).some((values) => !Number.isFinite(real(values)))) throw notSmooth
	return value
}
