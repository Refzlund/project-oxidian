/*
	──────────────────────────────
	        Formula parser
	──────────────────────────────
	Tokens → a syntax tree with source positions. Operator precedence is Google Sheets', from
	loosest to tightest:

	  comparisons  = <> < > <= >=
	  join         &
	  add          + -
	  multiply     * /
	  power        ^          (left to right: 2^3^2 is 64)
	  percent      %          (postfix)
	  sign         - +        (prefix: -2^2 is 4)
	  range        :          (written ranges are one token; `A1:INDEX(…)` is a range node)

	→ NOTE: a formula that doesn't parse gives `#ERROR!` "Formula parse error.", as in Sheets.
	  Unknown functions and names are not parse errors; they are `#NAME?` when evaluated.
*/

import type { CellError } from '../model'
import type { ReferenceText } from './reference-text'
import { tokenize, type Operator, type Token } from './tokens'
import { err } from './values'

/** The operators between two operands. */
export type BinaryOperator = Exclude<Operator, '%' | ':'>

/** A position in the formula text: `start` inclusive, `end` exclusive. */
export interface Span {
	start: number
	end: number
}

/** A node of the syntax tree. */
export type Node = Span &
	(
		| { type: 'number'; value: number }
		| { type: 'string'; value: string }
		| { type: 'boolean'; value: boolean }
		| { type: 'error'; code: CellError['error'] }
		| { type: 'reference'; ref: ReferenceText }
		/** A named range (or an unknown word, which evaluates to `#NAME?`). */
		| { type: 'name'; name: string }
		/** `$name`: a named cell of this spreadsheet, else an outside variable. */
		| { type: 'variable'; name: string }
		/** `{{…}}`: passed as `raw` to the external resolver. */
		| { type: 'external'; raw: string }
		/** A function call; `name` is upper case. */
		| { type: 'call'; name: string; args: Node[] }
		/** `{1,2;3,4}`: rows of elements. */
		| { type: 'array'; rows: Node[][] }
		| { type: 'unary'; op: '-' | '+'; operand: Node }
		| { type: 'percent'; operand: Node }
		/** `A1:INDEX(B:B, 5)`: the smallest range covering two references. */
		| { type: 'range'; left: Node; right: Node }
		| { type: 'binary'; op: BinaryOperator; left: Node; right: Node }
		/** An omitted argument, as in `IF(A1,,"no")`: reads as blank. */
		| { type: 'empty' }
	)

/** A parsed formula, or where and why it failed. */
export type ParseResult = { ok: true; node: Node } | { ok: false; error: CellError; at: number }

/** Thrown inside the parser to unwind to `parseExpression`. */
class ParseFailure {
	constructor(readonly at: number) {}
}

const comparisonOps = new Set<Operator>(['=', '<>', '<', '>', '<=', '>='])
const additiveOps = new Set<Operator>(['+', '-'])
const multiplicativeOps = new Set<Operator>(['*', '/'])

/** Parses formula text with or without its leading `=`. */
export function parseFormula(formula: string): ParseResult {
	return parseExpression(formula, formula.startsWith('=') ? 1 : 0)
}

/**
 * Parses the expression in `text` from offset `from` (the character after a formula's `=`).
 * Positions in the tree are offsets into `text`.
 */
export function parseExpression(text: string, from = 0): ParseResult {
	const tokens = tokenize(text, from)
	try {
		if (tokens.length === 0) throw new ParseFailure(text.length)
		const parser = new Parser(tokens, text.length)
		const node = parser.expression()
		if (!parser.done()) throw new ParseFailure(parser.position())
		return { ok: true, node }
	} catch (failure) {
		if (!(failure instanceof ParseFailure)) throw failure
		return { ok: false, error: err('#ERROR!', 'Formula parse error.'), at: failure.at }
	}
}

/** A recursive-descent parser over one formula's tokens. */
class Parser {
	private i = 0

	constructor(
		private readonly tokens: Token[],
		private readonly length: number
	) {}

	/** Whether every token has been read. */
	done(): boolean {
		return this.i >= this.tokens.length
	}

	/** Where the next token starts (the end of the text when there is none), for error positions. */
	position(): number {
		return this.tokens[this.i]?.start ?? this.length
	}

	/** A whole expression: the loosest level, comparisons. */
	expression(): Node {
		let left = this.join()
		for (let op = this.operatorIn(comparisonOps); op; op = this.operatorIn(comparisonOps)) {
			const right = this.join()
			left = { type: 'binary', op: op as BinaryOperator, left, right, start: left.start, end: right.end }
		}
		return left
	}

	/** `a & b`. */
	private join(): Node {
		let left = this.additive()
		while (this.takeOperator('&')) {
			const right = this.additive()
			left = { type: 'binary', op: '&', left, right, start: left.start, end: right.end }
		}
		return left
	}

	/** `a + b`, `a - b`. */
	private additive(): Node {
		let left = this.multiplicative()
		for (let op = this.operatorIn(additiveOps); op; op = this.operatorIn(additiveOps)) {
			const right = this.multiplicative()
			left = { type: 'binary', op: op as BinaryOperator, left, right, start: left.start, end: right.end }
		}
		return left
	}

	/** `a * b`, `a / b`. */
	private multiplicative(): Node {
		let left = this.power()
		for (let op = this.operatorIn(multiplicativeOps); op; op = this.operatorIn(multiplicativeOps)) {
			const right = this.power()
			left = { type: 'binary', op: op as BinaryOperator, left, right, start: left.start, end: right.end }
		}
		return left
	}

	/** `a ^ b`, left to right. */
	private power(): Node {
		let left = this.percent()
		while (this.takeOperator('^')) {
			const right = this.percent()
			left = { type: 'binary', op: '^', left, right, start: left.start, end: right.end }
		}
		return left
	}

	/** `a%`, any number of times. */
	private percent(): Node {
		let operand = this.unary()
		for (let token = this.peek(); token?.kind === 'operator' && token.op === '%'; token = this.peek()) {
			this.i++
			operand = { type: 'percent', operand, start: operand.start, end: token.end }
		}
		return operand
	}

	/** `-a`, `+a`. */
	private unary(): Node {
		const token = this.peek()
		if (token?.kind === 'operator' && (token.op === '-' || token.op === '+')) {
			this.i++
			const operand = this.unary()
			return { type: 'unary', op: token.op, operand, start: token.start, end: operand.end }
		}
		return this.range()
	}

	/** `a:b` between references that aren't written as one range (`B1:INDEX(B1:B9, 3)`). */
	private range(): Node {
		let left = this.primary()
		while (this.takeOperator(':')) {
			const right = this.primary()
			left = { type: 'range', left, right, start: left.start, end: right.end }
		}
		return left
	}

	/** A value, reference, call, array or bracketed expression. */
	private primary(): Node {
		const token = this.tokens[this.i++]
		if (!token) throw new ParseFailure(this.length)
		const span = { start: token.start, end: token.end }
		switch (token.kind) {
			case 'number':
				return { type: 'number', value: token.value, ...span }
			case 'string':
				if (!token.closed) throw new ParseFailure(token.start)
				return { type: 'string', value: token.value, ...span }
			case 'boolean':
				return { type: 'boolean', value: token.value, ...span }
			case 'error':
				return { type: 'error', code: token.code, ...span }
			case 'reference':
				return { type: 'reference', ref: token.ref, ...span }
			case 'name':
				return { type: 'name', name: token.name, ...span }
			case 'variable':
				return { type: 'variable', name: token.name, ...span }
			case 'external':
				return { type: 'external', raw: token.raw, ...span }
			case 'function':
				return this.call(token.name, token.start)
			case 'punctuation':
				if (token.char === '(') {
					const inner = this.expression()
					const close = this.expect(')')
					return { ...inner, start: token.start, end: close.end }
				}
				if (token.char === '{') return this.array(token.start)
				throw new ParseFailure(token.start)
			default:
				throw new ParseFailure(token.start)
		}
	}

	/** A function call's arguments, after its name. `;` separates arguments like `,`. */
	private call(name: string, start: number): Node {
		this.expect('(')
		const args: Node[] = []
		if (this.peekPunctuation(')')) return { type: 'call', name, args, start, end: this.expect(')').end }
		for (;;) {
			const token = this.peek()
			if (token?.kind === 'punctuation' && (token.char === ',' || token.char === ';' || token.char === ')')) {
				args.push({ type: 'empty', start: token.start, end: token.start })
			} else {
				args.push(this.expression())
			}
			const separator = this.tokens[this.i++]
			if (separator?.kind === 'punctuation' && separator.char === ')') return { type: 'call', name, args, start, end: separator.end }
			if (separator?.kind !== 'punctuation' || (separator.char !== ',' && separator.char !== ';')) {
				throw new ParseFailure(separator?.start ?? this.length)
			}
		}
	}

	/** An array literal after its `{`: `,` separates columns, `;` rows. */
	private array(start: number): Node {
		const rows: Node[][] = [[]]
		for (;;) {
			rows[rows.length - 1].push(this.expression())
			const separator = this.tokens[this.i++]
			if (separator?.kind !== 'punctuation') throw new ParseFailure(separator?.start ?? this.length)
			if (separator.char === '}') return { type: 'array', rows, start, end: separator.end }
			if (separator.char === ';') rows.push([])
			else if (separator.char !== ',') throw new ParseFailure(separator.start)
		}
	}

	/** The next token, without reading it. */
	private peek(): Token | undefined {
		return this.tokens[this.i]
	}

	/** Whether the next token is the given punctuation. */
	private peekPunctuation(char: string): boolean {
		const token = this.peek()
		return token?.kind === 'punctuation' && token.char === char
	}

	/** Reads the given punctuation, or fails. */
	private expect(char: string): Token {
		const token = this.tokens[this.i]
		if (token?.kind !== 'punctuation' || token.char !== char) throw new ParseFailure(token?.start ?? this.length)
		this.i++
		return token
	}

	/** Reads the next token when it is the given operator. */
	private takeOperator(op: Operator): boolean {
		const token = this.peek()
		if (token?.kind !== 'operator' || token.op !== op) return false
		this.i++
		return true
	}

	/** Reads and returns the next token's operator when it is one of `ops`. */
	private operatorIn(ops: Set<Operator>): Operator | null {
		const token = this.peek()
		if (token?.kind !== 'operator' || !ops.has(token.op)) return null
		this.i++
		return token.op
	}
}
