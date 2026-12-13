/*
	──────────────────────────────
	   The maths language: its core
	──────────────────────────────
	Numbers (E notation too, and `5.`), `$variables`, `{{references}}` (and `Budget:A4:A6` without braces), text
	in quotes, `TRUE`/`FALSE`, error values (`#N/A`), function calls (an argument may be left empty: `IF(A1,,2)`),
	brackets, signs, `+ - * / ^`, `%`, `&` and the comparisons `= < <= > >= <>`. Google Sheets is the base;
	where Sheets contradicts maths, maths wins (Tasks/One maths language).

	Precedence, loosest first (`power`):

	  comparisons  = < <= > >= <>  10, left to right   (`=` only in brackets or arguments, or after a leading `=`)
	  join         &               15, left to right   (`1 + 2 & 3` is 33, as in Sheets)
	  add          + -             20, left to right
	  multiply     * /             30, left to right
	  sign         - +             (prefix; its operand binds at 35, so -2^2 is -(2^2) = -4, as in maths)
	  power        ^               40, right to left   (2^3^2 is 512, as in maths; Sheets reads 64)
	  percent      %               45, postfix         (tighter than `^`, as in Sheets: 2^50% is √2)

	→ KEY: `%` is a percentage everywhere (rule 3): `50%` is 0.5. `%` between two operands (`10 % 3`) is no
	  maths, and says to write MOD(10, 3) for the remainder: it was the remainder in notes before.
	→ KEY: text in quotes is Sheets' (rule 10): `"…"` with `""` for a quote inside, `\` an ordinary character;
	  `'…'` is text too, with `''` for a `'` (in a spreadsheet `'…'!` is a sheet's name, `cells.ts`).
	→ NOTE: a function argument is separated by `,` or `;` (decision 7 types `;` as `,`); `;` means
	  nothing else outside an array literal (`arrays.ts`).
*/

import type { BinaryOperator, Node } from '../../sheets/engine/parse'
import { errorCodes, literalText, matchReference, plainWordPattern } from '../../sheets/engine/tokens'
import type { CellError } from '../../sheets/model'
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

const errorPattern = /#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|ERROR!)/iy

/** `Budget:A4:A6` and `Budget:A4`: a note's cells without braces, as `{{Budget:A4:A6}}` reads them (rule 15). */
const plainNoteRange = /([\p{L}_][\p{L}\p{N}_]*):/uy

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
	// An error value written out, in any case, as Sheets reads it (rule 11).
	regexReader(120, errorPattern, (m, start, end) => ({ kind: 'error', code: errorCodes.find((code) => code === m[0].toUpperCase()) as CellError['error'], start, end })),
	// E notation too (`1.26765060023e+30`), as cells read it: answers are written that way. `5.` is 5 (rule 13).
	regexReader(200, /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/uy, (m, start, end) => ({ kind: 'number', value: Number(m[0]), ...literalText(m[0]), start, end })),
	regexReader(300, new RegExp(`\\\\?\\$(${variableNameSource})`, 'uy'), (m, start, end) => ({ kind: 'variable', name: m[1], start, end })),
	regexReader(400, /"((?:[^"]|"")*)"|'((?:[^']|'')*)'/uy, (m, start, end) => ({
		kind: 'string',
		value: m[1] !== undefined ? m[1].replaceAll('""', '"') : m[2].replaceAll("''", "'"),
		start,
		end
	})),
	// A word directly followed by `(` is a function, dotted names included (`NORM.DIST`).
	regexReader(500, /([\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}\p{N}_]+)*)\(/uy, (m, start, end) => ({ kind: 'function', name: m[1].toUpperCase(), start, end })),
	// TRUE and FALSE in any case, as Sheets reads them; not part of a longer word (`Trueman`).
	regexReader(600, /([Tt][Rr][Uu][Ee]|[Ff][Aa][Ll][Ss][Ee])(?![\p{L}\p{N}_.])/uy, (m, start, end) => ({ kind: 'boolean', value: m[1].toUpperCase() === 'TRUE', start, end })),
	{
		order: 605,
		read({ text }, at) {
			plainNoteRange.lastIndex = at
			const name = plainNoteRange.exec(text)
			// (`Z1:Z3` is a range, not the note Z1: a reference is read first, as Sheets reads it.)
			if (!name || !plainWordPattern.test(name[1]) || matchReference(text, at)) return null
			const target = matchReference(text, plainNoteRange.lastIndex)
			if (!target || target.parts[0].col === undefined || target.parts[0].row === undefined) return null
			return { kind: 'reference', raw: text.slice(at, target.end), start: at, end: target.end }
		}
	},
	regexReader(700, /<=|>=|<>|[-+*/%^(),;<>=&]/uy, (m, start, end) =>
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

/** Whether a token ends a function's argument, so an argument that starts there was left empty (`IF(A1,,2)`). */
const endsArgument = (token: Token | undefined) => token?.kind === 'punctuation' && (token.char === ',' || token.char === ';' || token.char === ')')

/** The arguments after `NAME(`, up to and including the closing `)`, separated by `,` or `;`. */
function call(token: Extract<Token, { kind: 'function' }>, parser: Parser): Node | null {
	const args: Node[] = []
	const readsTrees = parser.readsTrees(token.name)
	let close = parser.take(')')
	while (!close) {
		const next = parser.peek()
		// An empty argument is blank, as in Sheets (rule 12): `ROUND(2.5,)` is 3.
		const arg: Node | null = next && endsArgument(next) ? { type: 'empty', start: next.start, end: next.start } : parser.argument(readsTrees)
		if (!arg) return null
		args.push(arg)
		close = parser.take(')')
		if (!close && !parser.take(',') && !parser.take(';')) return null
	}
	return { type: 'call', name: token.name, args, start: token.start, end: close.end }
}

/**
 * Why `left % right` is no maths: `%` is a percentage, and the remainder it once was in notes is MOD (rule 3).
 * @param right - what followed the `%`, read as the remainder's divisor; null when it isn't an operand
 */
function remainderRefused(left: Node, right: Node | null, parser: Parser): string {
	const written = (node: Node) => parser.source(node.start, node.end).trim()
	const divisor = right ? written(right) : '…'
	return `% is a percentage (50% is 0.5). For the remainder, write MOD(${written(left)}, ${divisor})`
}

/** `50%`: a percentage, binding tighter than `^`; an operand straight after it is the remainder, refused. */
const percent: InfixRule = {
	symbol: '%',
	power: 45,
	parse(left, token, parser) {
		if (parser.startsOperand(parser.peek())) {
			const right = parser.expression(30)
			return parser.remainder(left, right, remainderRefused(left, right, parser), token.start)
		}
		return { type: 'percent', operand: left, start: left.start, end: token.end }
	}
}

const prefix: PrefixRule[] = [
	leaf('number', (t) => (t.kind === 'number' ? { type: 'number', value: t.value, ...(t.text !== undefined && { text: t.text }), start: t.start, end: t.end } : null)),
	leaf('string', (t) => (t.kind === 'string' ? { type: 'string', value: t.value, start: t.start, end: t.end } : null)),
	leaf('boolean', (t) => (t.kind === 'boolean' ? { type: 'boolean', value: t.value, start: t.start, end: t.end } : null)),
	leaf('error', (t) => (t.kind === 'error' ? { type: 'error', code: t.code, start: t.start, end: t.end } : null)),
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
			const inner = parser.bracketed()
			const close = inner && parser.take(')')
			return close ? { ...inner, start: token.start, end: close.end } : null
		}
	},
	sign('-'),
	sign('+')
]

/** The comparison `=`: only where the grammar lets it compare (see `nestedOnly`). */
const equals: InfixRule = { ...binaryOperator('=', 10, '='), nestedOnly: true }

const infix: InfixRule[] = [
	equals,
	...(['<', '<=', '>', '>=', '<>'] as const).map((op) => binaryOperator(op, 10, op)),
	binaryOperator('&', 15, '&'),
	binaryOperator('+', 20, '+'),
	binaryOperator('-', 20, '-'),
	binaryOperator('*', 30, '*'),
	binaryOperator('/', 30, '/'),
	binaryOperator('^', 40, '^', true),
	percent
]

/** The core of the maths language. */
export const core: Notation = { name: 'core', readers, prefix, infix }

/**
 * The number written with a separator round the `,` at `comma` (`1,000`, `1,5`), where it starts, and what to write
 * instead (rule 16): maths has no separators in a number, and a `,` separates a function's arguments. Null when that
 * `,` doesn't stand between two digits. Shared by a calculation (`query.ts`) and a formula that fails to parse there
 * (`notations.ts` `readMaths`), so a note and a cell say the same.
 * @param from - where the text's maths starts: the number is never read back past it
 */
export function commaInNumber(text: string, comma: number, from = 0): { start: number; why: string } | null {
	if (text[comma] !== ',' || !/\d/.test(text[comma - 1] ?? '') || !/\d/.test(text[comma + 1] ?? '')) return null
	let start = comma
	while (start > from && /[\d.,]/.test(text[start - 1])) start--
	let end = comma + 1
	while (end < text.length && /[\d.,]/.test(text[end])) end++
	const written = text.slice(start, end)
	if (/^\d{1,3}(?:,\d{3})+$/.test(written)) return { start, why: `Maths has no thousands separators: write ${written.replaceAll(',', '')}` }
	if (/^\d+,\d+$/.test(written)) return { start, why: `A comma separates a function's arguments: write ${written.replace(',', '.')} for a decimal` }
	return { start, why: `A comma separates a function's arguments: write ${written} as one number, without commas` }
}
