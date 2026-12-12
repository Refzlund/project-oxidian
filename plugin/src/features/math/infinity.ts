/*
	──────────────────────────────
	        ∞ in and out
	──────────────────────────────
	The one place that knows how ∞ is written, read and answered, for every function that takes or gives an
	end that may be infinite. Today INTERVAL reads its ends with `infinityArgument`, and an interval writes
	them with `infinityWritten` (SOLVE's included). `infinityAnswer` is for a function whose answer is ∞;
	none ships yet: it is there for the calculus functions (a limit, the bounds of an integral or a sum).

	| dialect      | written as an argument            | answered as                    |
	|--------------|-----------------------------------|--------------------------------|
	| note maths   | `∞`, `-∞` (read by `notation.ts`) | the number ±Infinity, shown ∞  |
	| `=` formulas | the text "∞", "-∞", "inf", "-inf" | the text "∞" or "-∞"           |

	→ KEY: ∞ is a bound, never a number to work with: arithmetic with it stays an error ("∞ can only be
	  compared", `variables/expression.ts`), and a function that doesn't read its argument with
	  `infinityArgument` gets that error, as SUM(∞) does. A function that takes a bound reads its argument
	  trees (`call: 'nodes'`), so the bound reaches it before note maths works it out.
	→ KEY: `=` formulas follow Sheets, which has no ∞ literal, so there the text form stands in for it both
	  ways: an answer written into a cell or formula calculates again, and is never `#NUM!`.
	→ NOTE: the texts are read trimmed and in any case (`" INF "` is ∞); a leading `+` is allowed (`"+∞"`).
*/

import type { EvalContext } from '../sheets/engine/evaluate'
import type { Binder } from '../sheets/engine/functions/definition'
import type { Node } from '../sheets/engine/parse'
import { isMulti, toScalar, type Value } from '../sheets/engine/values'

/** Whether a value is ∞ or -∞: the number ±Infinity, as note maths holds it. */
export const isInfinite = (value: unknown): value is number => value === Number.POSITIVE_INFINITY || value === Number.NEGATIVE_INFINITY

/**
 * @description `∞`, `-∞` or `+∞` as note maths writes it (`notation.ts` reads `∞` as a value node, a sign
 * as a unary node around it), as ±Infinity; null for any other node.
 * @example infinityOf(parseStrict('-∞')!) // -Infinity
 */
export function infinityOf(node: Node): number | null {
	if (node.type === 'value') return isInfinite(node.value) ? node.value : null
	if (node.type !== 'unary') return null
	const operand = infinityOf(node.operand)
	return operand === null ? null : node.op === '-' ? -operand : operand
}

/** The texts that stand for ∞ where no ∞ literal exists (`=` formulas): with an optional sign, any case. */
const infinityText = /^([+-]?)\s*(?:∞|inf)$/i

/**
 * @description A value as ±∞ when it is one: ±Infinity itself, or the text "∞", "-∞", "inf", "-inf"
 * (trimmed, any case, `+` allowed). Null for anything else, "infinity" and "1e999" included.
 * @example infiniteValue('-inf') // -Infinity
 */
export function infiniteValue(value: unknown): number | null {
	if (isInfinite(value)) return value
	if (typeof value !== 'string') return null
	const match = infinityText.exec(value.trim())
	if (!match) return null
	return match[1] === '-' ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY
}

/**
 * @description An argument of a function that takes a bound, in either dialect: ±Infinity when it is
 * written as ∞ (note maths' `∞`/`-∞`, or a text form that `infiniteValue` reads), otherwise its value as
 * the caller's binder works it out (an error stays the error). A single cell holding a text form is ∞ too.
 * @param node - the argument as written (the function reads trees, `call: 'nodes'`)
 * @param bind - the call's binder
 * @example infinityArgument(node of `-∞`, bind) // -Infinity; of `"inf"` in a formula: Infinity; of `2`: 2
 */
export function infinityArgument(node: Node, bind: Binder): Value {
	const written = infinityOf(node)
	if (written !== null) return written
	const value = bind.value(node)
	// One cell holding the text (`=LIMIT(…, A1)` with A1 "inf") counts as written in place; a range never does.
	return (isMulti(value) ? null : infiniteValue(toScalar(value))) ?? value
}

/**
 * @description ±∞ as an answer in the caller's dialect: the number ±Infinity in note maths (shown `∞`,
 * which reads back), the text "∞" or "-∞" in a `=` formula, so a cell never shows `#NUM!` for it.
 * @param sign - which ∞: positive for ∞, negative for -∞
 * @param ctx - the call's context; its `dialect` is `note` in note maths
 */
export function infinityAnswer(sign: number, ctx: Pick<EvalContext, 'dialect'>): Value {
	if (ctx.dialect === 'note') return sign < 0 ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY
	return sign < 0 ? '-∞' : '∞'
}

/**
 * @description How an infinite end is written inside an answer's text: `∞` / `-∞` in note maths and the
 * saved form, `"∞"` / `"-∞"` (quoted) in formula text, so either calculates again where it is written.
 * @param quoted - whether the text is for a `=` formula
 */
export function infinityWritten(value: number, quoted: boolean): string {
	const symbol = value < 0 ? '-∞' : '∞'
	return quoted ? `"${symbol}"` : symbol
}
