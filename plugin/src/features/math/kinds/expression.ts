/*
	──────────────────────────────
	     Symbolic expressions
	──────────────────────────────
	Prints an expression tree (`symbolic/node.ts`) as note maths: `$x^3 + 6 * $x^2`. The printed text
	parses back to the same tree, which is what makes it the expression's canonical text, used to save
	it and to tell two expressions apart.

	→ NOTE: multiplication is written with an explicit `*` until the Maths notation task makes
	  `6 $x^2` read as a product, so an inserted answer always calculates again.
	→ GOTCHA: a part is bracketed exactly when the parser would otherwise read a different tree. Both
	  sides of `-` and `/` matter (`a - (b - c)`), and `-$x^2` is `-($x^2)`, so `(-$x)^2` keeps its brackets.
*/

import type { SymNode } from '../symbolic/node'
import type { TextStyle } from '../text-style'
import type { Expression } from '../value'

/** How tightly each binary operator binds; unary minus sits between `*` and `^`, as in the note parser. */
const precedence: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '^': 4 }

/** The binding of a unary minus. */
const unaryPrecedence = 3

/** The binding of something that never needs brackets: a number, an unknown, a function call. */
const atomPrecedence = 10

/** The text of an expression in a style. */
export function expressionText(value: Expression, style: TextStyle): string {
	return nodeText(value.node, style).text
}

/** A part's text and how tightly it binds, so its parent knows whether to bracket it. */
interface Printed {
	/** The text, without brackets of its own. */
	text: string
	/** The precedence of the part's outermost operator. */
	binds: number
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
			return { text: `${placed(node.left, style, binds)} ${node.op} ${placed(node.right, style, binds + 0.5)}`, binds }
		}
	}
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
