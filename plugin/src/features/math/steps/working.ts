/*
	──────────────────────────────
	          A working
	──────────────────────────────
	How an answer was reached: where it started, then each step's rule and what it gave. Rules are short
	sentences, which may hold maths (`Take out the common factor 3 $x^2`), so a rule is text and trees in
	order, printed as note maths for a hover and as LaTeX in a note.

	→ KEY: a working is only ever shown after `checked`: every step is worked out with numbers against the
	  step before it (`numeric.ts`), and the last step must be the answer itself, tree for tree. Anything
	  less and there are no steps: a wrong step is worse than none.
	→ KEY: what "true" means depends on the step, which says how it is checked (`StepCheck`): an
	  expression equals the one before; an antiderivative has the same slope (it is fixed only up to a
	  constant); an equation has the same roots (a step that multiplies by a denominator says by what, and the
	  roots that denominator brought in are dropped by a step of their own); a system has the same solutions.
*/

import { answerOf } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { isRich } from '../value'
import { valueKey } from '../value-key'
import { sameSolutions } from './linear-systems'
import { hasNoValueAt, proportional, sameSlope, sameValue, unknownsOf } from './numeric'
import { equationsOf, isCall, isStatement, statementNames, type Equation } from './statements'
import { exactOf } from './terms'

/** A rule's words, with maths in between: `['Take out the common factor ', tree]`. */
export type Rule = readonly (string | SymNode)[]

/**
 * How a step is checked against the one before (see the header):
 * - `equal`: the same value at every sample point (the default);
 * - `derivative`: the same value wherever the step before has one: a derivative's rule holds where the
 *   function has a value (`D(LN($x), $x)` is 1/$x for $x > 0, though 1/$x also has values below 0);
 * - `slope`: the same slope d/dx, for antiderivatives, which are equal only up to a constant;
 * - `equivalent`: an equation (or roots joined by "or") with the same roots: the product of each
 *   equation's difference, each raised to its `powers` entry (1 when left out), is a non-zero constant
 *   times the step before's product times `multiplier` (a denominator multiplied by, "where it isn't 0");
 * - `excludes`: the step before's roots less some at which the working's first equation has no value (a
 *   denominator is 0 there), so they are no roots of it: roots that multiplying by a denominator brought in;
 * - `system`: a system of linear equations in `names` with the same solutions.
 */
export type StepCheck =
	| { kind: 'equal' }
	| { kind: 'derivative' }
	| { kind: 'slope'; variable: string }
	| { kind: 'equivalent'; multiplier?: SymNode; powers?: readonly number[] }
	| { kind: 'excludes' }
	| { kind: 'system'; names: readonly string[] }

/** One step: the rule used, what it gave, and how it is checked (`equal` when left out). */
export interface Step {
	rule: Rule
	result: SymNode
	check?: StepCheck
}

/** How an answer was reached. */
export interface Working {
	/** What the steps start from: the function's argument, its variables' values put in. */
	start: SymNode
	steps: Step[]
}

/**
 * @description A working whose every step is true and which ends at the answer, or null.
 * @param answer - the function's answer as the job gave it (a number, or an expression)
 * @returns the working when each step holds of the one before it by its check (`StepCheck`), there is at
 *   least one step, and the last step written as an answer is exactly `answer`; else null
 */
export function checked(working: Working, answer: unknown): Working | null {
	if (working.steps.length === 0) return null
	let before = working.start
	for (const step of working.steps) {
		if (!stepHolds(working.start, before, step)) return null
		before = step.result
	}
	return endsAt(before, answer) ? working : null
}

/** Whether a step is true of the one before it, by its check; `start` is where the working began. */
function stepHolds(start: SymNode, before: SymNode, step: Step): boolean {
	const check = step.check ?? { kind: 'equal' }
	switch (check.kind) {
		case 'equal':
			return !isStatement(before) && !isStatement(step.result) && sameValue(before, step.result) === 'equal'
		case 'derivative':
			return !isStatement(before) && !isStatement(step.result) && sameValue(before, step.result, true) === 'equal'
		case 'slope':
			return !isStatement(before) && !isStatement(step.result) && sameSlope(before, step.result, check.variable) === 'equal'
		case 'equivalent': {
			const old = differenceProduct(before)
			const next = differenceProduct(step.result, check.powers)
			if (!old || !next) return false
			const scaled: SymNode = check.multiplier ? { type: 'binary', op: '*', left: check.multiplier, right: old } : old
			return proportional(next, scaled) === 'equal'
		}
		case 'excludes':
			return excludesHolds(start, before, step.result)
		case 'system': {
			const old = equationsOf(before)
			const next = equationsOf(step.result)
			return !!old && !!next && isCall(before, statementNames.and) && isCall(step.result, statementNames.and) && sameSolutions(old, next, check.names)
		}
	}
}

/** The equations of a one-unknown statement (an equation, or roots joined by "or"), or null for a system. */
function alternatives(node: SymNode): Equation[] | null {
	return isCall(node, statementNames.and) ? null : equationsOf(node)
}

/**
 * The product of a statement's differences (left - right), each raised to its power: its roots are the
 * statement's. "No solution" is 1, which has none.
 */
function differenceProduct(node: SymNode, powers?: readonly number[]): SymNode | null {
	const equations = alternatives(node)
	if (!equations) return null
	if (equations.length === 0) return { type: 'value', value: 1 }
	const factors = equations.map((equation, index): SymNode => {
		const difference = differenceOf(equation)
		const power = powers?.[index] ?? 1
		return power === 1 ? difference : { type: 'binary', op: '^', left: difference, right: { type: 'value', value: power } }
	})
	return factors.reduce((left, right) => ({ type: 'binary', op: '*', left, right }))
}

/** A root equation `$x = r` with r an exact number: the root, else null. */
function exactRoot(equation: Equation): { name: string; value: NonNullable<ReturnType<typeof exactOf>> } | null {
	if (equation.left.type !== 'symbol' || equation.right.type !== 'value') return null
	const value = exactOf(equation.right.value)
	return value && { name: equation.left.name, value }
}

/** An equation's difference, left - right: 0 at its roots, and with no value where it has none. */
const differenceOf = (equation: Equation): SymNode => ({ type: 'binary', op: '-', left: equation.left, right: equation.right })

/**
 * Whether `after` is `before`'s roots with some left out, each of them an exact root at which `start` (the
 * equation the working began from) has no value: a root the multiplying brought in, which `start` never
 * had. The test is on `start` itself, not on what a step says it multiplied by, so no step can name a
 * multiplier that makes a true root look brought in.
 */
function excludesHolds(start: SymNode, before: SymNode, after: SymNode): boolean {
	const old = alternatives(before)
	const next = alternatives(after)
	if (!old || !next) return false
	const key = (equation: Equation) => valueKey([equation.left, equation.right])
	const kept = new Set(next.map(key))
	if (next.some((equation) => !old.some((one) => key(one) === key(equation)))) return false
	const dropped = old.filter((equation) => !kept.has(key(equation)))
	const first = alternatives(start)
	if (dropped.length === 0 || !first || first.length === 0) return false
	return dropped.every((equation) => {
		const root = exactRoot(equation)
		return !!root && first.every((one) => hasNoValueAt(differenceOf(one), root.name, root.value))
	})
}

/**
 * Whether a working's last step is the answer: an expression as the answer's tree; roots as SOLVE's list
 * (in any order); a system's values as the answer's one row, in the unknowns' order.
 */
function endsAt(last: SymNode, answer: unknown): boolean {
	if (!isStatement(last)) return valueKey(answerOf(last)) === valueKey(answer)
	const equations = equationsOf(last)
	if (!equations) return false
	const values = equations.map((equation) => valueKey(answerOf(equation.right)))
	if (isRich(answer) && answer.kind === 'solutions') {
		if (isCall(last, statementNames.and)) return false
		const roots = equations.every((equation) => equation.left.type === 'symbol' && unknownsOf(equation.right).length === 0)
		const expected = answer.items.map((item) => valueKey(item))
		return roots && values.length === expected.length && [...values].sort().join('|') === [...expected].sort().join('|')
	}
	if (Array.isArray(answer) && answer.length === 1 && Array.isArray(answer[0]) && isCall(last, statementNames.and)) {
		const row = answer[0] as unknown[]
		return row.length === values.length && row.every((value, index) => valueKey(value) === values[index])
	}
	return false
}

/**
 * @description A working being built: each step is added only when it changes the tree, so a rule that
 * had nothing to do leaves no line.
 */
export class Steps {
	readonly steps: Step[] = []
	#current: SymNode
	#currentKey: string

	constructor(
		readonly start: SymNode,
		private readonly keyOf: (node: SymNode) => string
	) {
		this.#current = start
		this.#currentKey = keyOf(start)
	}

	/** The tree the last step gave (the start before any). */
	get current(): SymNode {
		return this.#current
	}

	/**
	 * @description Adds a step, unless it gives the tree it starts from. Side effect: `current` becomes `result`.
	 * @param check - how the step is checked; `equal` when left out
	 * @returns whether a step was added
	 */
	add(rule: Rule, result: SymNode, check?: StepCheck): boolean {
		const key = this.keyOf(result)
		if (key === this.#currentKey) return false
		this.steps.push(check ? { rule, result, check } : { rule, result })
		this.#current = result
		this.#currentKey = key
		return true
	}

	/**
	 * @description Ends the working at the answer's own tree: a step to it when it reads differently from
	 * `current`, else `current` swapped for it in the last step. A tree read from a note holds exact numbers
	 * where the answer holds plain ones, so the two can read the same and still not be the answer tree for
	 * tree; the swapped step is checked as before, now against the answer itself.
	 * Side effect: `current` becomes `answer`.
	 * @param check - how a step to the answer is checked; `equal` when left out
	 */
	finish(rule: Rule, answer: SymNode, check?: StepCheck): void {
		if (this.add(rule, answer, check)) return
		const last = this.steps.at(-1)
		if (!last) return
		this.steps[this.steps.length - 1] = { ...last, result: answer }
		this.#current = answer
	}

	/** The working so far. */
	working(): Working {
		return { start: this.start, steps: [...this.steps] }
	}
}
