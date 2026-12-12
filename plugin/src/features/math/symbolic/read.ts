/*
	──────────────────────────────
	   Reading an expression back
	──────────────────────────────
	The saved form of an expression (`noteSyntax` in the exact style, `$x^2 + 1/3`) back as its tree, for
	`readExact`. It reads through the note parser but runs nothing: a `$name` is always an unknown, a
	call stays a call, and a `{{…}}`, a comparison, `%`, a list or an equation makes the text unreadable.

	→ KEY: it undoes the exact style's own shorthand, so printing what it reads gives the same text:
	  an integer over an integer is the exact fraction (`1/3`), a sign before a number is a negative
	  number (`-2.5`), and a whole number past 2^53 is an exact big integer.
*/

import type { Node } from '../../sheets/engine/parse'
import { parseNoteMaths } from '../../variables/note-syntax/notations'
import { exact, expression, isRich, type Expression, type Scalar } from '../value'
import type { SymBinaryOperator, SymNode } from './node'

/**
 * Saved expression text back as the expression, or null when the text isn't one this reader may read.
 * @param allows - which calls the text may hold (a symbolic answer without an unknown holds only the
 *   functions nerdamer answers with); any other makes it unreadable. Without it, any call may stand.
 * @example readExpression('$x^2 + 1') // the expression $x^2 + 1
 */
export function readExpression(text: string, allows: CallFilter = () => true): Expression | null {
	try {
		const node = parseNoteMaths(text)
		const tree = node && readNode(node, text, allows)
		return tree ? expression(tree) : null
	} catch (error) {
		// Saved text nested deeper than the stack (a garbled sync, a hand edit) is unreadable like any other
		// text this reader can't take: the plain `variables` value wins.
		if (error instanceof RangeError) return null
		throw error
	}
}

/** Which calls a text may hold, by name and argument count. */
type CallFilter = (name: string, argCount: number) => boolean

/** A parse tree as an expression tree, or null for anything an expression's saved form never holds. */
function readNode(node: Node, text: string, allows: CallFilter): SymNode | null {
	switch (node.type) {
		case 'number':
			return { type: 'value', value: wholeNumber(text.slice(node.start, node.end)) ?? node.value }
		case 'string':
		case 'boolean':
			return { type: 'value', value: node.value }
		case 'value':
			// `2i`: the note parser's imaginary number, as a symbolic answer writes one (`$x^2 + 6i * $x - 9`).
			return isRich(node.value) && node.value.kind === 'complex' ? { type: 'value', value: node.value } : null
		case 'variable':
			return { type: 'symbol', name: node.name }
		case 'unary': {
			const operand = readNode(node.operand, text, allows)
			if (!operand || node.op === '+') return operand
			return negativeNumber(node.operand, operand, text) ?? { type: 'unary', op: '-', operand }
		}
		case 'binary': {
			if (!['+', '-', '*', '/', '^'].includes(node.op)) return null
			const left = readNode(node.left, text, allows)
			const right = left && readNode(node.right, text, allows)
			if (!left || !right) return null
			return fraction(node, left, right, text) ?? { type: 'binary', op: node.op as SymBinaryOperator, left, right }
		}
		case 'call': {
			if (!allows(node.name, node.args.length)) return null
			const args = node.args.map((arg) => readNode(arg, text, allows))
			return args.every((arg) => arg !== null) ? { type: 'call', name: node.name, args: args as SymNode[] } : null
		}
		default:
			return null
	}
}

/** A whole number written as digits only, as an exact big integer when a float can't hold it. */
function wholeNumber(written: string): Scalar | undefined {
	if (!/^\d+$/.test(written) || Number.isSafeInteger(Number(written))) return undefined
	return exact(BigInt(written))
}

/**
 * `1/3` or `-1/3`: digits over digits with nothing between them but the `/`, the exact fraction the exact
 * style writes so. A division it printed itself has spaces (`1 / 3`), so it stays one.
 */
function fraction(node: Extract<Node, { type: 'binary' }>, left: SymNode, right: SymNode, text: string): SymNode | null {
	if (node.op !== '/' || left.type !== 'value' || right.type !== 'value' || node.right.start !== node.left.end + 1) return null
	const top = text.slice(node.left.start, node.left.end)
	const bottom = text.slice(node.right.start, node.right.end)
	if (!/^-?\d+$/.test(top) || !/^\d+$/.test(bottom) || BigInt(bottom) === 0n) return null
	return { type: 'value', value: exact(BigInt(top), BigInt(bottom)) }
}

/**
 * `-` straight before a number written as bare digits (`-2.5`, `-1267650600228229401496703205376`): the
 * negative constant the exact style writes so. `-0`, `-(3)`, `--3` and `-(1e+21)` stay a sign, as they
 * were printed from one.
 */
function negativeNumber(written: Node, operand: SymNode, text: string): SymNode | null {
	if (written.type !== 'number' || operand.type !== 'value' || written.value === 0) return null
	if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text.slice(written.start, written.end))) return null
	const { value } = operand
	if (typeof value === 'number') return { type: 'value', value: -value }
	return isRich(value) && value.kind === 'exact' ? { type: 'value', value: exact(-value.num, value.den) } : null
}
