/*
	──────────────────────────────
	   Values for notation evaluators
	──────────────────────────────
	What the evaluators of the paper notation (`notation.ts`), percentages (`percentages.ts`) and questions
	in words (`words.ts`) share: arithmetic by note rules on whatever value an operand has, and a value
	read as a plain number.

	→ KEY: `noteOperate` runs the note evaluator itself on a two-leaf tree, so `half of $list`, `20% of $third`
	  and `5 km * 20%` combine exactly as `$list / 2`, `$third * 0.2` and `5 km * 0.2` do: lists element by
	  element, rich values through the value core, text as the error (or the join, for `+`) it always was.
*/

import type { BinaryOperator, Node } from '../../sheets/engine/parse'
import type { Scalar } from '../../sheets/engine/values'
import { isRich } from '../../math/value'
import { evaluate, toNumber, type Resolver, type Result } from '../expression'
import { elementwise } from '../spreadsheet-functions'
import { toEngineValue } from '../value-crossing'

/** A resolver for trees that read no variable and no reference: the two-leaf trees `noteOperate` builds. */
const readsNothing: Resolver = {
	variable: (name) => ({ error: `$${name} can't be read here` }),
	reference: () => ({ error: "A reference can't be read here" })
}

/**
 * A tree leaf holding a value: the evaluator hands a `value` node's value back unchanged, so a list goes in as
 * the engine holds one (a row; `value-crossing.ts`).
 */
function leaf(value: unknown): Node {
	return { type: 'value', value: toEngineValue({ value }) as Scalar, start: 0, end: 0 }
}

/**
 * `left op right` by note rules, as if written in a note with these values in place.
 * @example noteOperate('/', [1, 2], 2) // { value: [0.5, 1] }
 */
export function noteOperate(op: BinaryOperator, left: unknown, right: unknown): Result {
	return evaluate(
		{
			type: 'binary',
			op,
			left: leaf(left),
			right: leaf(right),
			start: 0,
			end: 0
		},
		readsNothing
	)
}

/** `work` on a value, or on each element of a list or array, as note arithmetic does. */
export function eachValue(value: unknown, work: (element: unknown) => Result): Result {
	return Array.isArray(value) ? elementwise([value], ([element]) => work(element)) : work(value)
}

/**
 * A value as a plain number where it is one without losing anything: a number, text that is exactly a
 * number, TRUE and FALSE as 1 and 0 (as arithmetic reads them), an exact value as its float. Null for
 * anything else, a quantity or complex number included (their unit or imaginary part would be lost).
 */
export function plainNumber(value: unknown): number | null {
	if (typeof value === 'boolean') return Number(value)
	if (isRich(value) && value.kind !== 'exact') return null
	return toNumber(value)
}
