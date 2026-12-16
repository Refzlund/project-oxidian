/*
	──────────────────────────────
	    Printing expression trees
	──────────────────────────────
	Three ways to write a `SymNode`:

	| printer          | where                              | `$x^3 + 6 $x^2` writes          |
	|------------------|------------------------------------|---------------------------------|
	| `noteSyntax`     | a note's answer, the exact form    | `$x^3 + 6 $x^2`, `\$` as Q4 asks   |
	| `markdownSyntax` | a cell that renders Markdown       | `\$x^3 + 6 \$x^2`               |
	| `latexSyntax`    | rendered maths                     | `x^{3} + 6 \cdot x^{2}`          |

	→ KEY: `noteSyntax` reads back as the same tree (`read.ts`), which is what makes it an expression's
	  canonical text: two expressions are equal when it is (`math/compare.ts`).
	→ NOTE: products are written as the Maths notation task reads them (`6 $x^2`, `($x - 2)($x - 3)`), with
	  `*` only where it must stay (`2 * SQRT($x)`); `writesImplicitProducts` switches back to `*` everywhere.
	→ GOTCHA: a part is bracketed exactly when the parser would otherwise read a different tree. Both
	  sides of `-` and `/` matter (`a - (b - c)`), and `-$x^2` is `-($x^2)`, so `(-$x)^2` keeps its brackets.
*/

import type { FractionSize } from '../notation-symbols'
import type { TextStyle } from '../text-style'
import type { SymNode } from './node'

/*
	──────────────────────────────
	          Note maths
	──────────────────────────────
*/

/** How tightly each binary operator binds; unary minus sits between `*` and `^`, as in the note parser. */
const precedence: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '^': 4 }

/** The binding of a unary minus. */
const unaryPrecedence = 3

/** The binding of something that never needs brackets: a number, an unknown, a function call. */
const atomPrecedence = 10

/** A part's text and how tightly it binds, so its parent knows whether to bracket it. */
interface Printed {
	/** The text, without brackets of its own. */
	text: string
	/** The precedence of the part's outermost operator. */
	binds: number
}

/** Stands in for each unknown's `$` until the whole text is known, so `\` goes only where Q4 wants one. */
const dollarMark = '\u0000'

/**
 * A tree as note maths: `$x^3 + 6 $x^2`, in a style (a note's 12 digits, the exact form's every digit).
 * @param escapeDollar - for text written into a note: whether a `$` placed after this much of the text
 *   must be written `\$` (Math Q4); the caller joins the line before the answer and asks
 *   `shouldEscapeDollar` (`variables/escape.ts`). Without it every `$` stays as it is.
 */
export function noteSyntax(node: SymNode, style: TextStyle, escapeDollar?: (before: string) => boolean): string {
	if (!escapeDollar) return nodeText(node, style).text
	const [first, ...unknowns] = nodeText(node, { ...style, symbol: (name) => dollarMark + style.symbol(name) }).text.split(dollarMark)
	let written = first
	// Each part starts with one unknown (`$x`) and runs to the next: its `$` may need a `\`.
	for (const part of unknowns) written += part.startsWith('$') && escapeDollar(written) ? `\\${part}` : part
	return written
}

/** A part's text, bracketed when it binds less tightly than the place it goes. */
function placed(node: SymNode, style: TextStyle, context: number): string {
	const printed = nodeText(node, style)
	return printed.binds < context ? `(${printed.text})` : printed.text
}

/** A node's text and binding. */
function nodeText(node: SymNode, style: TextStyle): Printed {
	switch (node.type) {
		case 'value':
			return leafText(style.scalar(node.value))
		case 'symbol':
			return { text: style.symbol(node.name), binds: atomPrecedence }
		case 'unary':
			return { text: `-${placed(node.operand, style, unaryPrecedence)}`, binds: unaryPrecedence }
		case 'call':
			return { text: `${node.name}(${node.args.map((arg) => placed(arg, style, 0)).join(', ')})`, binds: atomPrecedence }
		case 'binary': {
			const binds = precedence[node.op]
			if (node.op === '^') {
				// Right-associative: a power or a sign may sit in the exponent unbracketed, never in the base.
				return { text: `${placed(node.left, style, binds + 0.5)}^${placed(node.right, style, unaryPrecedence)}`, binds }
			}
			// Left-associative: an equal operator on the right needs brackets (`a - (b - c)`).
			const left = placed(node.left, style, binds)
			const right = placed(node.right, style, binds + 0.5)
			const between = node.op === '*' ? productSeparator(node.left, left, node.right, right, writesImplicitProducts) : ` ${node.op} `
			return { text: `${left}${between}${right}`, binds }
		}
	}
}

/**
 * → KEY: whether products are written as the Maths notation task reads them (`6 $x^2`, `($x - 2)($x - 3)`)
 *   rather than with `*`. On since that task's implicit products are on `next`: an answer must calculate
 *   again where it is inserted, and the round-trip tests hold the parser
 *   to it.
 */
export const writesImplicitProducts = true

/**
 * @description What goes between a product's two parts. With implicit products, Maths notation's rules
 * (Math task "Maths notation in calculations"): a space before an unknown or its power after a number, an
 * unknown or a bracket (`6 $x^2`, `$x $y`, `($x + 1) $y`); nothing before a bracket straight after a
 * number, an unknown or a bracket (`2($x + 1)`, `($x - 2)($x - 3)`); ` * ` anywhere else, before a function
 * call above all (`2 * SQRT($x)`: `Chapter 3 ROUND(2.5)` must stay prose).
 * @param leftText - the left part as written, brackets included (an unknown's `$` may carry a marker first)
 * @param rightText - the right part likewise
 * @param implicit - whether implicit products may be written at all
 */
export function productSeparator(left: SymNode, leftText: string, right: SymNode, rightText: string, implicit: boolean): string {
	if (!implicit) return ' * '
	const ending = operandEnding(left, leftText)
	const rightIsUnknown = right.type === 'symbol' || (right.type === 'binary' && right.op === '^' && right.left.type === 'symbol' && !rightText.startsWith('('))
	if (rightIsUnknown && ending) return ' '
	if (rightText.startsWith('(') && ending && ending !== 'power') return ''
	return ' * '
}

/** What a product's left part ends with, as written: a bracket, an unknown, a number, a power; null for anything else (`2i`, `1/3`). */
function operandEnding(node: SymNode, text: string): 'bracket' | 'unknown' | 'number' | 'power' | null {
	if (text.endsWith(')')) return 'bracket'
	if (node.type === 'symbol') return 'unknown'
	if (node.type === 'value') return typeof node.value === 'number' ? 'number' : null
	// A sign ends as its operand does: `-2.5` must join as the number `-2.5` it reads back as.
	if (node.type === 'unary') return operandEnding(node.operand, text)
	if (node.type === 'binary' && node.op === '*') return operandEnding(node.right, text)
	if (node.type === 'binary' && node.op === '^') return 'power'
	return null
}

/**
 * A constant's binding from its text: a plain number or name is an atom, a negative number binds as a
 * sign, a fraction (`1/3`) as a division, and anything else (`5 + 1i`, `5 km`) is always bracketed.
 */
function leafText(text: string): Printed {
	if (/^[\p{L}\p{N}_.$\\]+$/u.test(text)) return { text, binds: atomPrecedence }
	if (/^-[\p{N}.]+$/u.test(text)) return { text, binds: unaryPrecedence }
	if (/^-?\d+\/\d+$/.test(text)) return { text, binds: precedence['/'] }
	return { text, binds: 0 }
}

/*
	──────────────────────────────
	          Markdown
	──────────────────────────────
*/

/** The characters Markdown (and Obsidian's own syntax) may read as formatting, maths, links or tags. */
const markdownCharacters = /[\\`*_{}[\]<>#|$~=%]/g

/**
 * A tree as text that renders as its note maths when shown as Markdown (a cell holding Markdown): every
 * character Markdown could read (`$` inline maths, `_` emphasis…) is backslash-escaped, which Markdown
 * shows as the character itself.
 */
export function markdownSyntax(node: SymNode, style: TextStyle): string {
	return noteSyntax(node, style).replace(markdownCharacters, (char) => `\\${char}`)
}

/*
	──────────────────────────────
	           LaTeX
	──────────────────────────────
	A fraction is written at the size asked for (`\dfrac` or `\frac`: an answer's, as the settings choose),
	but always `\frac` in a power, where a full-size one would stand as tall as the line.
*/

/** A LaTeX part and how tightly it binds; `fraction` parts need brackets as a power's base. */
interface Latex {
	text: string
	binds: number
	fraction?: boolean
}

/** Sheets functions with a LaTeX operator of their own; the rest are `\operatorname{NAME}`. */
const latexFunctions: Record<string, string> = {
	SIN: '\\sin',
	COS: '\\cos',
	TAN: '\\tan',
	COT: '\\cot',
	SEC: '\\sec',
	CSC: '\\csc',
	ASIN: '\\arcsin',
	ACOS: '\\arccos',
	ATAN: '\\arctan',
	SINH: '\\sinh',
	COSH: '\\cosh',
	TANH: '\\tanh',
	LN: '\\ln',
	LOG: '\\log',
	LOG10: '\\log_{10}',
	EXP: '\\exp'
}

/**
 * A tree as LaTeX for rendered maths: `x^{3} + 6 \cdot x^{2}`, `\frac{1}{3}`, `\sqrt{x}`. A one-letter
 * unknown is its letter; a longer name is `\mathrm{rate}` (Math Q3).
 * @param style - writes the constants that aren't plain or exact numbers (`5 + 1i`), shown as `\text{…}`
 * @param fraction - the size its fractions are written at (`\frac` in a power whatever it is: see the section note)
 */
export function latexSyntax(node: SymNode, style: TextStyle, fraction: FractionSize): string {
	return latexOf(node, style, fraction).text
}

/** A part bracketed as `\left(…\right)` when it binds less tightly than its place. */
function latexPlaced(node: SymNode, style: TextStyle, fraction: FractionSize, context: number): string {
	const part = latexOf(node, style, fraction)
	return part.binds < context ? `\\left(${part.text}\\right)` : part.text
}

/** A node as LaTeX, its fractions at the size given. */
function latexOf(node: SymNode, style: TextStyle, fraction: FractionSize): Latex {
	switch (node.type) {
		case 'value':
			return latexValue(node.value, style, fraction)
		case 'symbol':
			return { text: latexName(node.name), binds: atomPrecedence }
		case 'unary':
			return { text: `-${latexPlaced(node.operand, style, fraction, unaryPrecedence)}`, binds: unaryPrecedence }
		case 'call':
			return latexCall(node, style, fraction)
		case 'binary':
			switch (node.op) {
				case '+':
				case '-':
					return { text: `${latexPlaced(node.left, style, fraction, 1)} ${node.op} ${latexPlaced(node.right, style, fraction, 1.5)}`, binds: 1 }
				case '*':
					return { text: `${latexPlaced(node.left, style, fraction, 2)} \\cdot ${latexPlaced(node.right, style, fraction, 2.5)}`, binds: 2 }
				case '/': {
					const [over, under] = [latexSyntax(node.left, style, fraction), latexSyntax(node.right, style, fraction)]
					return { text: `\\${fraction}{${over}}{${under}}`, binds: atomPrecedence, fraction: true }
				}
				case '^': {
					const base = latexOf(node.left, style, fraction)
					const bracketed = base.binds < atomPrecedence || base.fraction ? `\\left(${base.text}\\right)` : base.text
					// (The power's own fractions are the line's size: see the section note.)
					return { text: `${bracketed}^{${latexSyntax(node.right, style, 'frac')}}`, binds: precedence['^'] }
				}
			}
	}
}

/** A function call: its own operator (`\sin`), `\sqrt{…}`, `\left|…\right|`, or `\operatorname{…}`. */
function latexCall(node: Extract<SymNode, { type: 'call' }>, style: TextStyle, fraction: FractionSize): Latex {
	const args = node.args.map((arg) => latexSyntax(arg, style, fraction))
	if (node.name === 'SQRT' && args.length === 1) return { text: `\\sqrt{${args[0]}}`, binds: atomPrecedence }
	if (node.name === 'ABS' && args.length === 1) return { text: `\\left|${args[0]}\\right|`, binds: atomPrecedence }
	const operator = latexFunctions[node.name] ?? `\\operatorname{${node.name}}`
	return { text: `${operator}\\left(${args.join(', ')}\\right)`, binds: atomPrecedence }
}

/** A constant as LaTeX: a number (E notation as `\times 10^{n}`), an exact fraction at the size given, else its text. */
function latexValue(value: unknown, style: TextStyle, fraction: FractionSize): Latex {
	if (typeof value === 'number') {
		const [mantissa, exponent] = style.number(Math.abs(value)).split(/e/i)
		const digits = exponent === undefined ? mantissa : `${mantissa} \\times 10^{${Number(exponent)}}`
		if (value < 0) return { text: `-${digits}`, binds: unaryPrecedence }
		return { text: digits, binds: exponent === undefined ? atomPrecedence : precedence['*'] }
	}
	if (isExactShape(value)) {
		const negative = value.num < 0n
		const num = negative ? -value.num : value.num
		const text = value.den === 1n ? `${num}` : `\\${fraction}{${num}}{${value.den}}`
		return negative ? { text: `-${text}`, binds: unaryPrecedence } : { text, binds: atomPrecedence }
	}
	const text = style.scalar(value as Parameters<TextStyle['scalar']>[0])
	return { text: `\\text{${latexText(text)}}`, binds: atomPrecedence }
}

/** An unknown's name: a single letter as itself (`x`, `θ`), anything else upright (`\mathrm{rate}`, `\mathrm{\_}`). */
function latexName(name: string): string {
	return /^\p{L}$/u.test(name) ? name : `\\mathrm{${latexText(name)}}`
}

/**
 * Text that LaTeX shows as written inside `\text{…}` or `\mathrm{…}`. There `\^` and `\~` are accents and
 * `\\` a line break, so those three characters have their own commands; the rest take a backslash.
 */
export function latexText(text: string): string {
	return text.replace(/[\\{}$&#%_^~]/g, (char) => latexCharacters[char] ?? `\\${char}`)
}

/** The characters `latexText` can't escape with a backslash alone. */
const latexCharacters: Record<string, string> = { '\\': '\\textbackslash{}', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}' }

/** Whether a constant is an exact fraction, read by its fields so this file needs no value module. */
function isExactShape(value: unknown): value is { num: bigint; den: bigint } {
	return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'exact'
}
