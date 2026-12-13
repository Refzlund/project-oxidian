/*
	──────────────────────────────
	   Note maths: notation as on paper
	──────────────────────────────
	Maths written the way it is on paper calculates (the Maths notation in calculations task):

	  operators     `·` `⋅` `×` (times), `÷`, `−` (minus and sign), `≥` `≤` `≠`, `±` (both answers, a list:
	                `a ± b` is `a + b * {1, -1}`, so each side is read and worked out once; `±3` works in a
	                calculation, but `±3 =` asks nothing, as a line's calculation never starts with an operator)
	  roots         `√16`, `∛27`, `∜16` (prefix; the operand binds as a sign's does, so `√3²` is √9)
	  constants     `π`, `∞` (compares only: `$x < ∞`), and `e` where an operator stands beside it (`e^2`, `2 * e`)
	  factorial     `5!` (postfix, tighter than `^`: `2^3!` is 2⁶)
	  superscripts  `3²`, `(…)³`, `10⁻³` straight after a number, a `)` or `π`: a power, as `^` binds
	  implicit ×    `2 $x`, `$a $b`, `3($a + $b)`, `($a)($b)`, `2π`, `2√3`: a `*` node, as `*` binds

	Every symbol comes from the one symbol table the maths editor converts with (`math/notation-symbols.ts`),
	so a symbol means the same in a maths region and in a calculation.

	→ KEY: every place reads this, a `=` formula and a spreadsheet cell too (rule 8 of "One maths language"):
	  Sheets gives none of these symbols a meaning, so reading them changes no Sheets answer. The one
	  exception is a spreadsheet's `!` after a sheet's name (`'Sheet 2'!A1`), which the cells notation reads
	  first (`cells.ts`), so it stays the separator there.
	→ KEY: implicit × is a zero-width operator token put between two operands that would otherwise stand side
	  by side, which never parsed before. It goes only before a `$variable` (a space between is fine, and is
	  how the `$` rule wants it written), before `π √ ∛ ∜`, and before a `(` with NO space after a number, a
	  `$variable`, a `)` or `π`. Never before a function call (`Chapter 3 ROUND(2.5) =` keeps its answer), a
	  number, `{{…}}` or `e`, and never after a `{{…}}`.
	→ KEY: even so, a number in a sentence can stand before a `$variable` (`Week 3 $sales =`), so a calculation
	  holding implicit × is taken from inside a sentence only when no shorter one is there (`query.ts`
	  `readsLikeProse`): that line still answers `$sales`, while `2 $x =` on its own line answers 2 × $x.
	→ KEY: `e` is never read straight after a digit or `.` (`1.26765060023e+30` stays E notation), inside a
	  word or `$e`, or on its own: only with an operator before it, an operator after it, or as a function's
	  argument. So `**$grade = e**` stays the text "e", and "the e * 2 + 1 =" now reads `e * 2 + 1` (Math Q10).
	→ NOTE: superscripts after a `$variable`'s name stay part of the name (`$x²` is the variable `x²`,
	  `reference.ts`), so no variable is renamed; `($x)²` squares it.
	→ NOTE: `!` must touch its operand (`5!`, not `5 !`), and `5!!` is no maths (a double factorial, not 120!).
	  `5!=` asks for nothing, as before: `findQuery` refuses an `=` straight after `!`.
	→ NOTE: `!` and `√` aren't FACT and SQRT, on purpose: `5.5!` is an error where FACT truncates to 120
	  (on paper 5.5! isn't 120), `√-4` names IMSQRT, and `√(9 m²)` is 3 m where SQRT refuses a unit. Inside
	  EXACTLY, `n!` is exact up to 5000! and an error beyond (FACT's exact form has its own limit).
	→ NOTE: `|x|` isn't read (`|` splits table cells): absolute value stays ABS(x). Functions keep their
	  brackets: `sin π/2` is no maths.
*/

import {
	combiningOperators,
	divideSign,
	greekLetters,
	minusSign,
	rootSigns,
	superscripts,
	symbolWords,
	timesSigns,
	type NotationSymbol
} from '../../math/notation-symbols'
import { exact, isRich } from '../../math/value'
import { childNodes, type Node } from '../../sheets/engine/parse'
import { variableNameSource } from '../reference'
import { formatValue, type Result } from '../expression'
import { physicalConstantNode } from './constants'
import { binaryOperator } from './core'
import type { InfixRule, NodeEvaluator, Notation, PrefixRule } from './grammar'
import { eachValue, noteOperate, plainNumber } from './note-values'
import type { Token, TokenReader } from './tokens'

/** The symbol a typed form stands for in the shared table. @throws Error when the table lost the entry */
function sharedSymbol(typed: string, table: readonly NotationSymbol[]): string {
	const entry = table.find((symbol) => symbol.typed === typed)
	if (!entry) throw new Error(`Note maths: the shared notation table has no ${typed}`)
	return entry.symbol
}

const atLeast = sharedSymbol('>=', combiningOperators)
const atMost = sharedSymbol('<=', combiningOperators)
const notEqual = sharedSymbol('!=', combiningOperators)
const plusMinus = sharedSymbol('+-', combiningOperators)
const squareRoot = sharedSymbol('sqrt', symbolWords)
const infinity = sharedSymbol('inf', symbolWords)
const pi = sharedSymbol('pi', greekLetters)

/** The root symbols and the root each takes. */
const roots = new Map<string, number>([
	[squareRoot, 2],
	[rootSigns.cube, 3],
	[rootSigns.fourth, 4]
])

/** Symbols that stand for an operator note maths already has, with that operator and how tightly it binds. */
const operatorSymbols: readonly InfixRule[] = [
	...Object.values(timesSigns).map((sign) => binaryOperator(sign.symbol, 30, '*')),
	binaryOperator(divideSign.symbol, 30, '/'),
	binaryOperator(minusSign.symbol, 20, '-'),
	binaryOperator(atLeast, 10, '>='),
	binaryOperator(atMost, 10, '<='),
	binaryOperator(notEqual, 10, '<>')
]

/** The one-character symbols read as operator tokens: the operators above, `±` and the roots. */
const operatorCharacters = new Set([...operatorSymbols.map((rule) => rule.symbol), plusMinus, ...roots.keys()])

/** The constants written as one symbol. */
const constantCharacters = new Set([pi, infinity])

/** The symbol of the zero-width implicit × token. */
const implicitTimes = 'implicit ×'

/*
	──────────────────────────────
	        Token readers
	──────────────────────────────
*/

/** Whether a token ends an operand, so a superscript, `!` or implicit × may follow it. */
function endsOperand(token: Token | undefined): boolean {
	if (!token) return false
	switch (token.kind) {
		case 'number':
		case 'fraction':
		case 'imaginary':
		case 'variable':
		case 'superscript':
		case 'constant':
			return true
		case 'punctuation':
			return token.char === ')'
		case 'operator':
			return token.op === '!'
		default:
			return false
	}
}

/** The last token read, if any. */
const lastOf = (before: readonly Token[]): Token | undefined => before[before.length - 1]

/** A `$name` (or `\$name`) starts here: the variable reader's own pattern. */
const variableStart = new RegExp(`\\\\?\\$(?:${variableNameSource})`, 'uy')

/** Whether the variable reader reads a variable at `at`. */
function variableAt(text: string, at: number): boolean {
	variableStart.lastIndex = at
	return variableStart.test(text)
}

/** Implicit ×: a zero-width `*` between an operand and what starts the next one (see the KEY above). */
const implicitReader: TokenReader = {
	order: 50,
	read({ text }, at, before) {
		const last = lastOf(before)
		if (!endsOperand(last) || !last) return null
		const char = text[at]
		const glued = last.end === at
		const bracketMayFollow =
			last.kind === 'number' || last.kind === 'fraction' || last.kind === 'variable' || (last.kind === 'constant' && last.name === pi) || (last.kind === 'punctuation' && last.char === ')')
		const startsOperand = variableAt(text, at) || char === pi || roots.has(char) || (char === '(' && glued && bracketMayFollow)
		return startsOperand ? { kind: 'operator', op: implicitTimes, start: at, end: at } : null
	}
}

/** Every character of a superscript power. */
const superscriptCharacters = `${superscripts.digits}${superscripts.minus}${superscripts.plus}`

const superscriptPattern = new RegExp(`[${superscripts.minus}${superscripts.plus}]?[${superscripts.digits}]+`, 'uy')

/** `²`, `⁻³`: a power straight after a number, a set fraction, a `)` or a constant (never after a `$variable`'s name). */
const superscriptReader: TokenReader = {
	order: 205,
	read({ text }, at, before) {
		const last = lastOf(before)
		const after = last && last.end === at && (last.kind === 'number' || last.kind === 'fraction' || last.kind === 'constant' || (last.kind === 'punctuation' && last.char === ')'))
		if (!after) return null
		superscriptPattern.lastIndex = at
		const match = superscriptPattern.exec(text)
		if (!match) return null
		let digits = ''
		const sign = match[0][0]
		const signed = sign === superscripts.minus || sign === superscripts.plus
		for (const char of signed ? match[0].slice(1) : match[0]) digits += superscripts.digits.indexOf(char)
		const value = (sign === superscripts.minus ? -1 : 1) * Number(digits)
		return {
			kind: 'superscript',
			value,
			start: at,
			end: superscriptPattern.lastIndex
		}
	}
}

/** `!` touching the operand before it, which isn't itself a `!`. */
const factorialReader: TokenReader = {
	order: 640,
	read({ text }, at, before) {
		const last = lastOf(before)
		if (text[at] !== '!' || !last || last.end !== at || !endsOperand(last) || (last.kind === 'operator' && last.op === '!')) return null
		return { kind: 'operator', op: '!', start: at, end: at + 1 }
	}
}

/** The one-character operator symbols. */
const symbolReader: TokenReader = {
	order: 650,
	read: ({ text }, at) => (operatorCharacters.has(text[at]) ? { kind: 'operator', op: text[at], start: at, end: at + 1 } : null)
}

/** `π` and `∞`, read before the function reader (500): `π(2)` is π times 2, not a call of a function `Π`. */
const constantReader: TokenReader = {
	order: 450,
	read: ({ text }, at) => (constantCharacters.has(text[at]) ? { kind: 'constant', name: text[at], start: at, end: at + 1 } : null)
}

/** Characters that start an operator: an `e` followed by one is part of a calculation. */
const operatorStart = new RegExp(`[-+*/%^<>!${[...operatorCharacters].join('')}]`, 'u')

/**
 * `e` and `pi`, the constants, only beside an operator or as a function's argument (see the KEY above): never
 * after a digit or `.` (nor `pi` after a letter or `_`), never followed by a letter, decimal digit, `_`, `.` or
 * `(` (`exp(`, `e.g.`, `e2`, `pi(`); a superscript may follow (`2 * e²`). `pi` is π, in any case, as a function's
 * name is (`sin(pi/2)`, `2 * Pi`); its token is the `π` constant, keeping the word as written for a spreadsheet's
 * named range (`constantNode`).
 */
const eReader: TokenReader = {
	order: 660,
	read({ text }, at, before) {
		const word = constantWordAt(text, at, before)
		return word && { kind: 'constant', name: word.name, start: at, end: word.end }
	}
}

/** `pi` in any case, as a whole word (`constantWordAt` checks what stands around it). */
const piWord = /pi/iy

/**
 * The constant a word at `at` stands for (see `eReader`): `e`, or π for `pi`, with where the word ends; null
 * where it is no constant. A spreadsheet's name reader asks too (`cells.ts`), so a word the constant doesn't
 * take is a named range.
 * @param before - the tokens read so far
 */
export function constantWordAt(text: string, at: number, before: readonly Token[]): { name: string; end: number } | null {
	piWord.lastIndex = at
	const isPi = piWord.test(text) && !/[\p{L}\p{Nd}_.]/u.test(text[at - 1] ?? '')
	if (!isPi && (text[at] !== 'e' || /[\d.]/.test(text[at - 1] ?? ''))) return null
	const end = at + (isPi ? 2 : 1)
	if (/[\p{L}\p{Nd}_.(]/u.test(text[end] ?? '')) return null
	const last = lastOf(before)
	const operatorBefore =
		last !== undefined &&
		(last.kind === 'function' ||
			(last.kind === 'operator' && last.op !== '!' && last.op !== implicitTimes) ||
			(last.kind === 'punctuation' && (last.char === ',' || last.char === ';')))
	// The next character after a superscript power (`e² + 1`) and any spaces, found by hand: slicing the rest
	// of the line at every `e` would make a line full of them quadratic (`findQuery` tokenizes from every
	// place a calculation could start).
	let next = end
	while (superscriptCharacters.includes(text[next] ?? ' ')) next++
	while (text[next] === ' ' || text[next] === '\t') next++
	return operatorBefore || operatorStart.test(text[next] ?? '') ? { name: isPi ? pi : 'e', end } : null
}

/*
	──────────────────────────────
	        Grammar rules
	──────────────────────────────
*/

/** A prefix rule whose operand binds as a sign's does (35), so `√3^2` and `−3²` take the power first. */
function prefixOperator(symbol: string, node: (operand: Node, token: Token) => Node): PrefixRule {
	return {
		symbol,
		parse(token, parser) {
			const operand = parser.expression(35)
			return operand && node(operand, token)
		}
	}
}

/**
 * `b * {1, -1}`: what `±` puts in place of `b`, so `a ± b` is `a + b * {1, -1}` and `±b` is `b * {1, -1}`.
 * Each side appears once in the tree, so a chain of `±` doesn't double the tree at each one, and
 * `RAND() ± 1` draws one number. The `{1, -1}` takes the `±`'s own place in the text.
 */
function bothSigns(token: Token, operand: Node): Node {
	const at = { start: token.start, end: token.end }
	const signs: Node = {
		type: 'array',
		rows: [
			[
				{ type: 'number', value: 1, ...at },
				{ type: 'number', value: -1, ...at }
			]
		],
		...at
	}
	return { type: 'binary', op: '*', left: operand, right: signs, start: token.start, end: operand.end }
}

/** `a ± b`: both answers, `a + b` and `a − b`, as a one-row list (so `(-$b ± $r) / 2` divides each). */
const plusMinusInfix: InfixRule = {
	symbol: plusMinus,
	power: 20,
	parse(left, token, parser) {
		const right = parser.expression(20)
		return right && { type: 'binary', op: '+', left, right: bothSigns(token, right), start: left.start, end: right.end }
	}
}

/**
 * A constant as a call of the function that gives it, so symbolic functions keep it exact (`PI()`, `EXP(1)`).
 * @param written - the token's text: `π`, or `pi` as a word
 */
function constantNode(token: Token, written: string): Node | null {
	if (token.kind !== 'constant') return null
	const span = { start: token.start, end: token.end }
	// (`symbol`: a spreadsheet's named range called `π`, `pi` or `e`, as written, wins over the constant, rule 8.)
	if (token.name === pi) return { type: 'call', name: 'PI', args: [], symbol: written, ...span }
	if (token.name === 'e')
		return {
			type: 'call',
			name: 'EXP',
			args: [{ type: 'number', value: 1, ...span }],
			symbol: 'e',
			...span
		}
	if (token.name === infinity) return { type: 'value', value: Number.POSITIVE_INFINITY, ...span }
	// A physical constant by its symbol (`c₀`, `N_A`; `constants.ts`).
	return physicalConstantNode(token)
}

const prefix: PrefixRule[] = [
	{ symbol: 'constant', parse: (token, parser) => constantNode(token, parser.source(token.start, token.end)) },
	...[...roots.keys()].map((symbol) =>
		prefixOperator(symbol, (operand, token) => ({
			type: 'prefix',
			op: symbol,
			operand,
			start: token.start,
			end: operand.end
		}))
	),
	prefixOperator(minusSign.symbol, (operand, token) => ({
		type: 'unary',
		op: '-',
		operand,
		start: token.start,
		end: operand.end
	})),
	prefixOperator(plusMinus, (operand, token) => bothSigns(token, operand))
]

const infix: InfixRule[] = [
	...operatorSymbols,
	plusMinusInfix,
	{
		symbol: implicitTimes,
		power: 30,
		parse(left, _token, parser) {
			const right = parser.expression(30)
			return (
				right && {
					type: 'binary',
					op: '*',
					left,
					right,
					start: left.start,
					end: right.end
				}
			)
		}
	},
	{
		symbol: 'superscript',
		power: 40,
		parse(left, token) {
			if (token.kind !== 'superscript') return null
			const power: Node = {
				type: 'number',
				value: token.value,
				start: token.start,
				end: token.end
			}
			return {
				type: 'binary',
				op: '^',
				left,
				right: power,
				start: left.start,
				end: token.end
			}
		}
	},
	{
		symbol: '!',
		power: 50,
		parse: (left, token) => ({
			type: 'postfix',
			op: '!',
			operand: left,
			start: left.start,
			end: token.end
		})
	}
]

/*
	──────────────────────────────
	          Evaluators
	──────────────────────────────
*/

/** The largest n whose n! a float holds. */
const largestFactorial = 170
/** The largest n whose exact n! is worked out (the wave-b design's bound for work done on the spot); beyond it, an error. */
const largestExactFactorial = 5000n

/** n! of one value: exact for an exact whole number (inside EXACTLY), else a float. */
function factorial(value: unknown): Result {
	if (isRich(value) && value.kind === 'exact') {
		if (value.den !== 1n || value.num < 0n)
			return {
				error: `Factorial needs a whole number of 0 or more: ${formatValue(value)}`
			}
		if (value.num > largestExactFactorial) return { error: `${value.num}! is too large to work out exactly` }
		let product = 1n
		for (let k = 2n; k <= value.num; k++) product *= k
		return { value: exact(product) }
	}
	const n = plainNumber(value)
	if (n === null) return { error: `Not a number: ${formatValue(value)}` }
	if (!Number.isInteger(n) || n < 0)
		return {
			error: `Factorial needs a whole number of 0 or more: ${formatValue(value)}`
		}
	if (n > largestFactorial)
		return {
			error: `${n}! is too large for a number: EXACTLY(${n}!) keeps every digit`
		}
	let product = 1
	for (let k = 2; k <= n; k++) product *= k
	return { value: product }
}

/** The `degree`th root of one value: a real root, so the square root of a negative number has none. */
function root(degree: number, value: unknown): Result {
	const n = plainNumber(value)
	if (n === null) {
		// A complex number or quantity: its power 1/degree, by the value core.
		return isRich(value) ? noteOperate('^', value, 1 / degree) : { error: `Not a number: ${formatValue(value)}` }
	}
	if (degree === 2 && n < 0)
		return {
			error: 'A negative number has no real square root: IMSQRT gives the complex one'
		}
	if (degree % 2 === 0 && n < 0) return { error: `A negative number has no real ${degree}th root` }
	return {
		value: degree === 2 ? Math.sqrt(n) : degree === 3 ? Math.cbrt(n) : n ** (1 / degree)
	}
}

const evaluators: NodeEvaluator[] = [
	{
		type: 'postfix',
		op: '!',
		value: (operand) => eachValue(operand, factorial)
	},
	...[...roots].map(
		([symbol, degree]): NodeEvaluator => ({
			type: 'prefix',
			op: symbol,
			value: (operand) => eachValue(operand, (element) => root(degree, element))
		})
	)
]

/** Maths notation as on paper. */
export const notation: Notation = {
	name: 'notation',
	readers: [implicitReader, superscriptReader, constantReader, factorialReader, symbolReader, eReader],
	prefix,
	infix,
	evaluators
}

/**
 * The symbols that stand between two operands (`×`, `−`, `≥`, `±`…): a calculation never starts with one
 * (`findQuery`'s dangling-operator rule), as it never starts with `*`.
 */
export const binaryOperatorSymbols: ReadonlySet<string> = new Set([...operatorSymbols.map((rule) => rule.symbol), plusMinus])

/**
 * Whether a tree multiplies without a written operator (`2 $x`, `3($a)`), read from the text it came from: an
 * implicit × leaves nothing but spaces between its operands.
 * @param text - the text the tree was parsed from (its positions index it)
 */
export function holdsImplicitProduct(node: Node, text: string): boolean {
	const between = node.type === 'binary' && node.left.end <= node.right.start ? text.slice(node.left.end, node.right.start) : null
	if (node.type === 'binary' && node.op === '*' && between?.trim() === '') return true
	return childNodes(node).some((child) => holdsImplicitProduct(child, text))
}

/**
 * Whether a tree holds the paper notation, a percentage or a question in words, read from the text it came
 * from: a prefix or postfix node (`√`, `!`, `20% of`, `+ 20%`, `half of`), a call not written as its name (`π`,
 * `e`), a sign not written `-`/`+` (`−3`), an operator not written as its symbol (implicit ×, `·`, `÷`, `≥`, a
 * superscript power, `±`), or ∞. A version of Oxidian from before them read such text as no maths at all, so
 * its saves of it are text (`older-saves.ts`).
 * @param text - the text the tree was parsed from (its positions index it)
 */
export function holdsPaperNotation(node: Node, text: string): boolean {
	return writtenAsPaperNotation(node, text) || childNodes(node).some((child) => holdsPaperNotation(child, text))
}

/** Whether one node (not its parts) was written in the notation `holdsPaperNotation` looks for. */
function writtenAsPaperNotation(node: Node, text: string): boolean {
	// From the node's first symbol: a bracketed node's span starts at its `(`.
	const written = () => text.slice(node.start, node.end).replace(/^[\s(]+/, '')
	switch (node.type) {
		case 'prefix':
		case 'postfix':
			return true
		case 'call':
			return written().slice(0, node.name.length).toUpperCase() !== node.name
		case 'unary':
			return written()[0] !== node.op
		case 'binary':
			return node.left.end > node.right.start || text.slice(node.left.end, node.right.start).trim() !== node.op
		case 'value':
			return node.value === Number.POSITIVE_INFINITY
		default:
			return false
	}
}

/** The operator token symbols this notation reads, for telling its text apart (tests). */
export const notationOperators: ReadonlySet<string> = new Set([...operatorCharacters, '!', implicitTimes])
