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
*/

import { answerOf } from '../symbolic/arrange'
import type { SymNode } from '../symbolic/node'
import { valueKey } from '../value-key'
import { sameValue } from './numeric'

/** A rule's words, with maths in between: `['Take out the common factor ', tree]`. */
export type Rule = readonly (string | SymNode)[]

/** One step: the rule used and what it gave. */
export interface Step {
	rule: Rule
	result: SymNode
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
 * @returns the working when each step equals the one before it at every sample point, there is at least one
 *   step, and the last step written as an answer is exactly `answer`; else null
 */
export function checked(working: Working, answer: unknown): Working | null {
	if (working.steps.length === 0) return null
	let before = working.start
	for (const step of working.steps) {
		if (sameValue(before, step.result) !== 'equal') return null
		before = step.result
	}
	return valueKey(answerOf(before)) === valueKey(answer) ? working : null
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
	 * @returns whether a step was added
	 */
	add(rule: Rule, result: SymNode): boolean {
		const key = this.keyOf(result)
		if (key === this.#currentKey) return false
		this.steps.push({ rule, result })
		this.#current = result
		this.#currentKey = key
		return true
	}

	/** The working so far. */
	working(): Working {
		return { start: this.start, steps: [...this.steps] }
	}
}
