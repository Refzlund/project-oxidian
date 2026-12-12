/*
	──────────────────────────────
	   Note maths: percentages
	──────────────────────────────
	Two forms Tahoe Math read that calculate nothing in a note today (Port Tahoe Math extras, Math Q11):

	  `20% of 150`    30: the percentage times what follows `of`, binding as `*` does (`20% of 150 + 5` is 35)
	  `150 + 20%`     180, and `150 - 20%` 120: a percentage at the very end, after `+` or `-`, as calculators
	                  read it. The base is everything before it (`$a * 2 + 10%` is ($a * 2) × 1.1).

	→ KEY: `%` stays the remainder everywhere else (decision 2: nothing written so far changes meaning), so
	  `10% -3` is still 1. Each form is a token only in its own place: `% of` with `of` as a whole word, the
	  trailing `%` only at the end of the text with nothing but spaces after it. A `%` anywhere else is the
	  core remainder, and one with nothing after it still makes no maths (`150 * 20%`, `(150 + 20%)`).
	→ KEY: the trailing percentage is a number, `$variable` or `{{…}}` straight after the `+`/`-`
	  (`150 + 2 * 10%` is no maths: Tahoe read it as 150.2, a calculator as 180, so neither is assumed).
	→ NOTE: in a `=` formula the same text follows Sheets: `=150 + 20%` is 150.2 there. Math Q11 states that
	  cost; formulas never see these tokens.
	→ NOTE: the tree keeps the meaning in note-only nodes, `20% of 150` as `postfix % (20) * 150` and
	  `150 + 20%` as `150 * postfix +% (20)`, so EXACTLY and every value kind work through `*` as usual.
*/

import type { Node } from '../../sheets/engine/parse'
import type { InfixRule, NodeEvaluator, Notation } from './grammar'
import { eachValue, noteOperate } from './note-values'
import type { TokenReader } from './tokens'

/** The symbol of `% of`. */
const percentOf = '% of'
/** The symbol of a `%` that ends the text. */
const trailingPercent = 'trailing %'

const percentOfPattern = /%\s*of(?![\p{L}\p{N}_])/uy
const trailingPattern = /%\s*$/y

/** `% of` and a `%` at the very end, read before the core `%` (order 700) so each wins in its place. */
const reader: TokenReader = {
	order: 690,
	read({ text }, at) {
		if (text[at] !== '%') return null
		percentOfPattern.lastIndex = at
		if (percentOfPattern.test(text))
			return {
				kind: 'operator',
				op: percentOf,
				start: at,
				end: percentOfPattern.lastIndex
			}
		trailingPattern.lastIndex = at
		return trailingPattern.test(text) ? { kind: 'operator', op: trailingPercent, start: at, end: at + 1 } : null
	}
}

/** Whether a node may be a trailing percentage: a number, `$variable` or `{{…}}` as written. */
const isPercentage = (node: Node): boolean => node.type === 'number' || node.type === 'variable' || node.type === 'external'

const infix: InfixRule[] = [
	{
		symbol: percentOf,
		power: 30,
		parse(left, token, parser) {
			const right = parser.expression(30)
			if (!right) return null
			const percentage: Node = {
				type: 'postfix',
				op: '%',
				operand: left,
				start: left.start,
				end: token.start + 1
			}
			return {
				type: 'binary',
				op: '*',
				left: percentage,
				right,
				start: left.start,
				end: right.end
			}
		}
	},
	{
		// Looser than `+` and `-` (20), so it receives `base + percentage` whole and splits it.
		symbol: trailingPercent,
		power: 15,
		parse(left, token) {
			if (left.type !== 'binary' || (left.op !== '+' && left.op !== '-') || !isPercentage(left.right)) return null
			const factor: Node = {
				type: 'postfix',
				op: `${left.op}%`,
				operand: left.right,
				start: left.right.start,
				end: token.end
			}
			return {
				type: 'binary',
				op: '*',
				left: left.left,
				right: factor,
				start: left.start,
				end: token.end
			}
		}
	}
]

/** `1 ± p/100` for one value, by note rules. */
function factor(sign: '+' | '-', value: unknown): ReturnType<typeof noteOperate> {
	const share = noteOperate('/', value, 100)
	return 'error' in share ? share : noteOperate(sign, 1, share.value)
}

const evaluators: NodeEvaluator[] = [
	{
		type: 'postfix',
		op: '%',
		value: (operand) => noteOperate('/', operand, 100)
	},
	{
		type: 'postfix',
		op: '+%',
		value: (operand) => eachValue(operand, (element) => factor('+', element))
	},
	{
		type: 'postfix',
		op: '-%',
		value: (operand) => eachValue(operand, (element) => factor('-', element))
	}
]

/** `20% of 150` and `150 + 20%`. */
export const percentages: Notation = {
	name: 'percentages',
	readers: [reader],
	infix,
	evaluators
}

/** The operator token symbols this notation reads (tests). */
export const percentageOperators: ReadonlySet<string> = new Set([percentOf, trailingPercent])
