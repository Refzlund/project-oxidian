/*
	──────────────────────────────
	   Formulas as Google Sheets reads them
	──────────────────────────────
	The recursive-descent parser Oxidian used for every formula before the one maths language (Tasks/One
	maths language). It reads with Google Sheets precedence, loosest to tightest:

	  comparisons  = <> < > <= >=
	  join         &
	  add          + -
	  multiply     * /
	  power        ^          (left to right: 2^3^2 is 64)
	  percent      %          (postfix)
	  sign         - +        (prefix: -2^2 is 4)
	  range        :          (written ranges are one token; `A1:INDEX(…)` is a range node)

	→ KEY: only Excel import reads formulas this way (`xlsx-input.ts`), so it can write each formula in the one
	  language with the meaning it had in Excel (`=-2^2` becomes `=(-2)^2`). Everything else reads formulas
	  with `parse.ts`.
	→ NOTE: `==` directly in an argument of a function that reads its arguments as trees makes an `equation`,
	  as the one language reads it, so a SOLVE in a file still reads.
*/

import type { CellError } from '../model'
import { functionDefinitions } from './functions/registry'
import type { BinaryOperator, Node, ParseResult } from './parse'
import { literalText, tokenize, type Operator, type Token } from './tokens'
import { err } from './values'

/** Thrown inside the parser to unwind to `parseSheetsExpression`. */
class ParseFailure {
	constructor(readonly at: number) {}
}

const comparisonOps = new Set<Operator>(['=', '<>', '<', '>', '<=', '>='])
const additiveOps = new Set<Operator>(['+', '-'])
const multiplicativeOps = new Set<Operator>(['*', '/'])

/** Parses formula text with or without its leading `=`, with Google Sheets precedence. */
export function parseSheetsFormula(formula: string): ParseResult {
	return parseSheetsExpression(formula, formula.startsWith('=') ? 1 : 0)
}

/**
 * Parses the expression in `text` from offset `from` (the character after a formula's `=`), with Google Sheets
 * precedence. Positions in the tree are offsets into `text`.
 */
export function parseSheetsExpression(text: string, from = 0): ParseResult {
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
	/**
	 * Each list of equations tried, by the index of its `{`: what it read and where it ended, or null where it
	 * failed (`equationArray`). Read again as an expression, a list's inner lists are then not tried again.
	 * → GOTCHA: without this, trying a list and reading its `{` again as an expression doubles the work at each
	 *   level of lists nested in tree arguments (`SOLVE({SOLVE({…} * 1, $x)} * 1, $x)`): a second at 20 levels,
	 *   on every keystroke.
	 */
	private readonly equationArrays = new Map<number, { node: Node; end: number } | null>()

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

	/**
	 * A whole expression: the loosest level, comparisons.
	 * @param beforeEquation - stop before an `==`, which joins two of them into an equation (see `treeArgument`)
	 */
	expression(beforeEquation = false): Node {
		let left = this.join()
		for (let op = this.comparison(beforeEquation); op; op = this.comparison(beforeEquation)) {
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
				return { type: 'number', value: token.value, ...literalText(token.text), ...span }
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
		const readsTrees = functionDefinitions.get(name)?.call === 'nodes'
		for (;;) {
			const token = this.peek()
			if (token?.kind === 'punctuation' && (token.char === ',' || token.char === ';' || token.char === ')')) {
				args.push({ type: 'empty', start: token.start, end: token.start })
			} else {
				args.push(readsTrees ? this.treeArgument() : this.expression())
			}
			const separator = this.tokens[this.i++]
			if (separator?.kind === 'punctuation' && separator.char === ')') return { type: 'call', name, args, start, end: separator.end }
			if (separator?.kind !== 'punctuation' || (separator.char !== ',' && separator.char !== ';')) {
				throw new ParseFailure(separator?.start ?? this.length)
			}
		}
	}

	/**
	 * One argument of a function that reads trees: an expression, two joined by `==` into an equation, or an
	 * array literal of those that is the whole argument (a system of equations).
	 */
	private treeArgument(): Node {
		const system = this.peekPunctuation('{') ? this.equationArray() : null
		if (system) return system
		const left = this.expression(true)
		if (!this.atEquationMark()) return left
		this.i += 2
		const right = this.expression(true)
		return { type: 'equation', left, right, start: left.start, end: right.end }
	}

	/**
	 * An array literal whose elements are tree arguments (`{$a + $b == 10, $a - $b == 2}`), when it is the whole
	 * argument; null, with nothing read, when it isn't one or something follows it (`{1, 2} * 2`), so the
	 * argument is read as an expression as before.
	 */
	private equationArray(): Node | null {
		const before = this.i
		let tried = this.equationArrays.get(before)
		if (tried === undefined) {
			tried = null
			try {
				const open = this.tokens[this.i++]
				tried = { node: this.array(open.start, () => this.treeArgument()), end: this.i }
			} catch (error) {
				// Not an array of tree arguments: read again from its `{` as an expression, which reports the real failure.
				if (!(error instanceof ParseFailure)) throw error
			}
			this.equationArrays.set(before, tried)
		}
		const next = tried && this.tokens[tried.end]
		const ends = next?.kind === 'punctuation' && (next.char === ',' || next.char === ';' || next.char === ')')
		if (tried && ends) {
			this.i = tried.end
			return tried.node
		}
		this.i = before
		return null
	}

	/** Whether the next two tokens are `=` written together (`==`). */
	private atEquationMark(): boolean {
		const first = this.peek()
		const second = this.tokens[this.i + 1]
		return first?.kind === 'operator' && first.op === '=' && second?.kind === 'operator' && second.op === '=' && second.start === first.end
	}

	/**
	 * Reads and returns a comparison operator.
	 * @param beforeEquation - not the first `=` of an `==`: in a tree argument that `==` makes an equation;
	 *   anywhere else it is read as `=` and the second `=` fails, as in Sheets
	 */
	private comparison(beforeEquation: boolean): Operator | null {
		return beforeEquation && this.atEquationMark() ? null : this.operatorIn(comparisonOps)
	}

	/**
	 * An array literal after its `{`: `,` separates columns, `;` rows.
	 * @param element - reads one element (an expression; a tree argument in a system of equations)
	 */
	private array(start: number, element: () => Node = () => this.expression()): Node {
		const rows: Node[][] = [[]]
		for (;;) {
			rows[rows.length - 1].push(element())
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
