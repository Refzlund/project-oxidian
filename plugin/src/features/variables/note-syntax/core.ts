/*
	──────────────────────────────
	   Note maths: what it always read
	──────────────────────────────
	Numbers (E notation too), `$variables`, `{{references}}`, quoted text, `TRUE`/`FALSE`, function calls,
	brackets, signs, `+ - * / % ^` and the comparisons `< <= > >= <>`. `%` is the remainder (op `mod`).

	Precedence, loosest first (`power`):

	  comparisons  < <= > >= <>    10, left to right   (Sheets': `$a < $b + 1` compares with $b + 1)
	  add          + -             20, left to right
	  multiply     * / %           30, left to right
	  sign         - +             (prefix; its operand binds at 35, so -2^2 is -(2^2) = -4, as in maths)
	  power        ^               40, right to left   (2^3^2 is 512; `=` formulas read 64)

	→ KEY: each reader is today's tokenizer's alternative, in its order, so every text reads as it did
	  (the differential test checks this against the parser this replaced).
	→ NOTE: a function argument is separated by `,` or `;` (decision 7 types `;` as `,`); `;` means
	  nothing else outside an array literal (`arrays.ts`).
*/

import type { BinaryOperator, Node } from '../../sheets/engine/parse'
import { literalText } from '../../sheets/engine/tokens'
import { braceTarget } from '../brace'
import { variableNameSource } from '../reference'
import type { InfixRule, Notation, Parser, PrefixRule } from './grammar'
import type { Token, TokenReader } from './tokens'

/** A token reader from one sticky regex, the token made from its match. */
function regexReader(order: number, pattern: RegExp, token: (match: RegExpExecArray, start: number, end: number) => Token): TokenReader {
	return {
		order,
		read({ text }, at) {
			pattern.lastIndex = at
			const match = pattern.exec(text)
			return match ? token(match, at, pattern.lastIndex) : null
		}
	}
}

/** `\1`-style escapes in quoted text, as written: `\"` is `"`. */
const unescape = (text: string) => text.replace(/\\(.)/g, '$1')

const readers: TokenReader[] = [
	// `{{…}}` first: it can hold anything, nested `{{…}}` included.
	{
		order: 100,
		read(source, at) {
			if (!source.text.startsWith('{{', at)) return null
			const brace = source.braceAt(at)
			return brace ? { kind: 'reference', raw: brace.raw, start: at, end: brace.to } : null
		}
	},
	// E notation too (`1.26765060023e+30`), as cells read it: answers are written that way.
	regexReader(200, /(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?/uy, (m, start, end) => ({ kind: 'number', value: Number(m[0]), ...literalText(m[0]), start, end })),
	regexReader(300, new RegExp(`\\\\?\\$(${variableNameSource})`, 'uy'), (m, start, end) => ({ kind: 'variable', name: m[1], start, end })),
	regexReader(400, /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/uy, (m, start, end) => ({ kind: 'string', value: unescape(m[1] ?? m[2]), start, end })),
	// A word directly followed by `(` is a function, dotted names included (`NORM.DIST`).
	regexReader(500, /([\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}\p{N}_]+)*)\(/uy, (m, start, end) => ({ kind: 'function', name: m[1].toUpperCase(), start, end })),
	// TRUE and FALSE in any case, as Sheets reads them; not part of a longer word (`Trueman`).
	regexReader(600, /([Tt][Rr][Uu][Ee]|[Ff][Aa][Ll][Ss][Ee])(?![\p{L}\p{N}_.])/uy, (m, start, end) => ({ kind: 'boolean', value: m[1].toUpperCase() === 'TRUE', start, end })),
	regexReader(700, /<=|>=|<>|[-+*/%^(),;<>]/uy, (m, start, end) =>
		'(),;'.includes(m[0]) ? { kind: 'punctuation', char: m[0], start, end } : { kind: 'operator', op: m[0], start, end }
	)
]

/** A prefix rule for a token that is a whole operand by itself. */
function leaf(symbol: string, node: (token: Token) => Node | null): PrefixRule {
	return { symbol, parse: (token) => node(token) }
}

/** A sign: `-` or `+` before an operand. */
function sign(op: '-' | '+'): PrefixRule {
	return {
		symbol: op,
		parse(token, parser) {
			const operand = parser.expression(35)
			return operand && { type: 'unary', op, operand, start: token.start, end: operand.end }
		}
	}
}

/**
 * A binary operator.
 * @param op - the tree's operator (`mod` for `%`)
 * @param rightToLeft - `2^3^2` is `2^(3^2)`
 */
export function binaryOperator(symbol: string, power: number, op: BinaryOperator, rightToLeft = false): InfixRule {
	return {
		symbol,
		power,
		parse(left, _token, parser) {
			const right = parser.expression(rightToLeft ? power - 1 : power)
			return right && { type: 'binary', op, left, right, start: left.start, end: right.end }
		}
	}
}

/** The arguments after `NAME(`, up to and including the closing `)`, separated by `,` or `;`. */
function call(token: Extract<Token, { kind: 'function' }>, parser: Parser): Node | null {
	const args: Node[] = []
	const readsTrees = parser.readsTrees(token.name)
	let close = parser.take(')')
	while (!close) {
		const arg = parser.argument(readsTrees)
		if (!arg) return null
		args.push(arg)
		close = parser.take(')')
		if (!close && !parser.take(',') && !parser.take(';')) return null
	}
	return { type: 'call', name: token.name, args, start: token.start, end: close.end }
}

const prefix: PrefixRule[] = [
	leaf('number', (t) => (t.kind === 'number' ? { type: 'number', value: t.value, ...(t.text !== undefined && { text: t.text }), start: t.start, end: t.end } : null)),
	leaf('string', (t) => (t.kind === 'string' ? { type: 'string', value: t.value, start: t.start, end: t.end } : null)),
	leaf('boolean', (t) => (t.kind === 'boolean' ? { type: 'boolean', value: t.value, start: t.start, end: t.end } : null)),
	leaf('variable', (t) => (t.kind === 'variable' ? { type: 'variable', name: t.name, start: t.start, end: t.end } : null)),
	leaf('reference', (t) => {
		if (t.kind !== 'reference') return null
		const target = braceTarget(t.raw)
		return target && { type: 'external', raw: t.raw, target, start: t.start, end: t.end }
	}),
	{ symbol: 'function', parse: (token, parser) => (token.kind === 'function' ? call(token, parser) : null) },
	{
		symbol: '(',
		parse(token, parser) {
			const inner = parser.expression(0)
			const close = inner && parser.take(')')
			return close ? { ...inner, start: token.start, end: close.end } : null
		}
	},
	sign('-'),
	sign('+')
]

const infix: InfixRule[] = [
	...(['<', '<=', '>', '>=', '<>'] as const).map((op) => binaryOperator(op, 10, op)),
	binaryOperator('+', 20, '+'),
	binaryOperator('-', 20, '-'),
	binaryOperator('*', 30, '*'),
	binaryOperator('/', 30, '/'),
	binaryOperator('%', 30, 'mod'),
	binaryOperator('^', 40, '^', true)
]

/** What note maths has always read. */
export const core: Notation = { name: 'core', readers, prefix, infix }
