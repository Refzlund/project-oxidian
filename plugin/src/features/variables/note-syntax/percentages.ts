/*
	──────────────────────────────
	   Percentages
	──────────────────────────────
	`%` is a percentage everywhere (`core.ts`: `50%` is 0.5). Two forms read a percentage as people mean it in
	words, as calculators, Soulver and search engines do (Tasks/One maths language, rules 3 and 4):

	  `20% of 150`    30: the percentage times what follows `of`, binding as `*` does (`20% of 150 + 5` is 35)
	  `½ of 150`      75: a fraction or a decimal takes `of` the same way (`1/2 of 150`, `1½ of 2`, `0.25 of $rent`),
	                  as `half of 150` does in words (`words.ts`). A whole number doesn't: "2 of 150" is prose.
	  `150 + 20%`     180, and `150 - 20%` 120: a `+` or `-` whose right side is a lone percentage, ending the
	                  whole text, adds or takes away that share of everything before it (`$a * 2 + 10%` is
	                  ($a * 2) × 1.1). Anywhere else `%` only divides by 100: `150 + 20% + 5` is 155.2, and
	                  `(150 + 20%)`, `150 + (20%)` and `SUM(150 + 20%)` are 150.2.

	→ KEY: the same in a note and in a cell (rule 4, adopted with Arthur's go-ahead): Excel files translate, so
	  an imported `=A1+20%` is written `=A1+(20%)` and keeps meaning A1 + 0.2 (`sheets/excel-formula.ts`).
	→ KEY: the trailing percentage is a number, `$variable`, `{{…}}` or a cell, straight before the `%`
	  (`150 + 2 * 10%` divides 10 by 100: Tahoe read it as 150.2, a calculator as 180, so neither is assumed).
	→ NOTE: the tree keeps the meaning in notation-only nodes, `20% of 150` as `percent (20) * postfix of (150)`
	  and `150 + 20%` as `postfix of (150) * postfix +% (20)`, so EXACTLY and every value kind work through `*`
	  as usual. `postfix of` passes its value on, but for a date.
	→ KEY: a percentage of a date is an error (`2026-12-24 + 20%`, `20% of TODAY()`): the value core works
	  `date * number` out on the serials, as Sheets does (`math/kinds/date.ts`), which gave a meaningless
	  55656 here. The refusal is the percentage's own, so `date * 2` keeps the value core's answer.
*/

import { isRich } from '../../math/value'
import type { Node } from '../../sheets/engine/parse'
import type { Result } from '../expression'
import type { InfixRule, NodeEvaluator, Notation } from './grammar'
import { eachValue, noteOperate } from './note-values'
import { writtenFraction } from './fractions'
import type { Token, TokenReader } from './tokens'

/** The symbol of `% of`. */
const percentOf = '% of'

const percentOfPattern = /%\s*of(?![\p{L}\p{N}_])/uy

/** The symbol of `of` after a fraction or a decimal (`½ of 150`). */
const shareOf = 'of'

const shareOfPattern = /of(?![\p{L}\p{N}_])/uy

/**
 * `of` as a whole word straight after a number or a set fraction, the only place it can take a share (`shareRule`
 * says which numbers do). Before a spreadsheet's named ranges (610), which would read the word otherwise.
 */
const shareReader: TokenReader = {
	order: 600,
	read({ text }, at, before) {
		const last = before[before.length - 1]
		if (last?.kind !== 'number' && last?.kind !== 'fraction') return null
		if (/[\p{L}\p{N}_]/u.test(text[at - 1] ?? '')) return null
		shareOfPattern.lastIndex = at
		return shareOfPattern.test(text) ? { kind: 'operator', op: shareOf, start: at, end: shareOfPattern.lastIndex } : null
	}
}

/**
 * Whether a node, as written, is a share a whole is taken `of` by itself: a set fraction (`½`, `1½`, `3⁄4`,
 * `fractions.ts`) or a decimal (`0.25`). Not a whole number: "2 of 150" counts things. (`1/2` is two numbers,
 * which `shareTaken` finds at the end of a division.)
 */
function isShare(node: Node, written: string): boolean {
	return writtenFraction(written) !== null || (node.type === 'number' && written.includes('.'))
}

/**
 * `left of right` with the share taken of `right` where it is written: the operand just before `of`, at the end of
 * `left`'s products, quotients and signs, so `2 * ½ of 150` is 2 × 75 and `$a / ½ of 150` is $a ÷ 75, as `*` and
 * `/` read left to right would otherwise make `(2 * ½) of 150` and `($a / ½) of 150`. A fraction written with
 * `/` (`1/2 of 150`, `3 * 1/2 of 150`) is the last number over the one before it. Null when no share ends `left`,
 * so the text is no maths rather than `of` taken of something else.
 * @param source - the text the nodes were read from, to tell how an operand was written
 */
function shareTaken(left: Node, right: Node, source: (node: Node) => string): Node | null {
	const taken = (share: Node): Node => {
		const whole: Node = { type: 'postfix', op: 'share of', operand: right, start: right.start, end: right.end }
		return { type: 'binary', op: '*', left: share, right: whole, start: share.start, end: right.end }
	}
	return atRightmost(left, (operand) => {
		if (isShare(operand, source(operand))) return taken(operand)
		// `… 1/2`: the division's whole-number denominator and the number before it are the fraction.
		const writtenDivision = operand.type === 'binary' && operand.op === '/' && operand.right.type === 'number' && /^\d+$/.test(source(operand.right))
		if (!writtenDivision) return null
		const denominator = operand.right
		return atRightmost(operand.left, (numerator) => {
			if (numerator.type !== 'number' || !/^\d+$/.test(source(numerator))) return null
			return taken({ type: 'binary', op: '/', left: numerator, right: denominator, start: numerator.start, end: denominator.end })
		})
	})
}

/**
 * `node` with the operand at its right end, down products, quotients and signs, replaced by what `replace` makes of
 * it; `replace` is asked at each level first, the whole node included. Null when it takes none.
 */
function atRightmost(node: Node, replace: (operand: Node) => Node | null): Node | null {
	const replaced = replace(node)
	if (replaced) return replaced
	if (node.type === 'binary' && (node.op === '*' || node.op === '/')) {
		const right = atRightmost(node.right, replace)
		return right && { ...node, right, end: right.end }
	}
	if (node.type === 'unary') {
		const operand = atRightmost(node.operand, replace)
		return operand && { ...node, operand, end: operand.end }
	}
	return null
}

/** `% of`, read before the core `%` (order 700) so it wins where `of` follows as a whole word. */
const reader: TokenReader = {
	order: 690,
	read({ text }, at) {
		if (text[at] !== '%') return null
		percentOfPattern.lastIndex = at
		return percentOfPattern.test(text) ? { kind: 'operator', op: percentOf, start: at, end: percentOfPattern.lastIndex } : null
	}
}

/** Whether a node may be a trailing percentage: a number, `$variable`, `{{…}}` or a cell, as written. */
const isPercentage = (node: Node): boolean => node.type === 'number' || node.type === 'variable' || node.type === 'external' || node.type === 'reference'

/** `node` as what a percentage is taken of: a `postfix of` node in its place, which refuses a date. */
const percentageOf = (node: Node): Node => ({ type: 'postfix', op: 'of', operand: node, start: node.start, end: node.end })

const infix: InfixRule[] = [
	{
		// `½ of 150`: the share times what follows, as `20% of 150` is; `postfix share of` refuses a date.
		symbol: shareOf,
		power: 30,
		parse(left, _token, parser) {
			const right = parser.expression(30)
			return right && shareTaken(left, right, (node) => parser.source(node.start, node.end).trim())
		}
	},
	{
		symbol: percentOf,
		power: 30,
		parse(left, token, parser) {
			const right = parser.expression(30)
			if (!right) return null
			const percentage: Node = { type: 'percent', operand: left, start: left.start, end: token.start + 1 }
			return { type: 'binary', op: '*', left: percentage, right: percentageOf(right), start: left.start, end: right.end }
		}
	}
]

/** The operators looser than `+` and `-`: a trailing percentage ends their right side (`170 < 150 + 20%`). */
const looserThanAdding = new Set(['=', '<>', '<', '>', '<=', '>=', '&'])

/**
 * `150 + 20%`: a `+` or `-` ending the whole text whose right side is a lone percentage, its `%` the text's last
 * token (so not `(150 + 20%)` or `150 + (20%)`), becomes that share of everything before it. The sum may be
 * the right side of a comparison or `&` (`170 < 150 + 20%` compares with 180, as calculators read it), and the
 * whole text may be wrapped in EXACTLY, which works the same calculation out exactly (the answer menu writes it
 * so: `EXACTLY(150 + 20%)` is 180 as `150 + 20%` is).
 */
function trailingPercentage(node: Node, tokens: readonly Token[]): Node {
	const last = tokens[tokens.length - 1]
	const wrapsWholeText = node.type === 'call' && node.name === 'EXACTLY' && node.args.length === 1 && last?.end === node.end
	if (wrapsWholeText) {
		const [arg] = node.args
		const read = trailingPercentage(arg, tokens.slice(0, -1))
		return read === arg ? node : { ...node, args: [read] }
	}
	if (node.type === 'binary' && looserThanAdding.has(node.op) && node.right.end === node.end) {
		const right = trailingPercentage(node.right, tokens)
		return right === node.right ? node : { ...node, right }
	}
	if (node.type !== 'binary' || (node.op !== '+' && node.op !== '-')) return node
	const { right } = node
	const endsText = last?.kind === 'operator' && last.op === '%' && last.end === node.end && right.end === node.end
	if (right.type !== 'percent' || !endsText || !isPercentage(right.operand)) return node
	const factor: Node = { type: 'postfix', op: `${node.op}%`, operand: right.operand, start: right.start, end: right.end }
	return { type: 'binary', op: '*', left: percentageOf(node.left), right: factor, start: node.start, end: node.end }
}

/** Why a date takes no percentage, and what to write instead. */
export const dateRefused = 'A date takes no percentage: add or take away days instead, as in 2026-12-24 + 3'

/** Whether a value is a date, or a list holding one. */
export function holdsDate(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(holdsDate)
	return isRich(value) && value.kind === 'date'
}

/** Why a date takes no share (`½ of 2026-12-24`), and what to write instead. */
const dateShareRefused = 'A date takes no share: add or take away days instead, as in 2026-12-24 + 3'

/** A value a percentage is taken of or made from, passed on as it is; a date is refused. */
const noDate = (value: unknown): Result => (holdsDate(value) ? { error: dateRefused } : { value })

/** `1 ± p/100` for one value, by note rules. */
function factor(sign: '+' | '-', value: unknown): ReturnType<typeof noteOperate> {
	if (holdsDate(value)) return { error: dateRefused }
	const share = noteOperate('/', value, 100)
	return 'error' in share ? share : noteOperate(sign, 1, share.value)
}

const evaluators: NodeEvaluator[] = [
	// (The LaTeX reader writes `20\%` as `postfix %`; the grammar's own `%` is a `percent` node.)
	{
		type: 'postfix',
		op: '%',
		value: (operand) => (holdsDate(operand) ? { error: dateRefused } : noteOperate('/', operand, 100))
	},
	{
		type: 'postfix',
		op: 'of',
		value: noDate
	},
	{
		type: 'postfix',
		op: 'share of',
		value: (operand) => (holdsDate(operand) ? { error: dateShareRefused } : { value: operand })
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

/** `20% of 150`, `½ of 150` and `150 + 20%`. */
export const percentages: Notation = {
	name: 'percentages',
	readers: [reader, shareReader],
	infix,
	whole: [trailingPercentage],
	evaluators
}

/** The operator token symbols this notation reads (tests). */
export const percentageOperators: ReadonlySet<string> = new Set([percentOf, shareOf])
