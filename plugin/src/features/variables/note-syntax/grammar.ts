/*
	──────────────────────────────
	     Note maths grammar
	──────────────────────────────
	A Pratt parser driven by tables. Each notation (`core.ts`, `arrays.ts`, `equations.ts`…) brings its
	token readers and its rules; `notations.ts` lists them, and `grammar` builds the tables once.

	- A prefix rule reads a token that starts an operand: a number, a variable, `(`, a sign, `{`.
	- An infix rule reads a token that follows an operand: a binary operator, and in time a postfix one
	  (`5!`). Its `power` is how tightly it binds to the operand on its left; it reads its right operand
	  with `parser.expression(power)` (left to right) or `power - 1` (right to left, as `^`).
	- A node evaluator works out a node type only note maths makes (`unit`, `prefix`, `postfix`,
	  `convert`), so a notation that makes one brings its meaning along (`expression.ts` asks for it).

	→ KEY: the tree is the spreadsheet engine's `Node` (`sheets/engine/parse.ts`), with source positions,
	  so one evaluator runs functions for both dialects and symbolic functions read one kind of tree.
	→ GOTCHA: two rules for one symbol throw when the tables are built: a notation that shadowed another's
	  operator would silently change what old notes calculate.
*/

import type { Node } from '../../sheets/engine/parse'
import type { Result } from '../expression'
import type { Token, TokenReader } from './tokens'

/** What the rules read the token stream through. */
export interface Parser {
	/**
	 * An expression whose operators bind tighter than `power`, from the next token on; null when the
	 * tokens there aren't one. `expression(0)` is a whole expression.
	 */
	expression(power: number): Node | null
	/**
	 * A function's argument: a whole expression.
	 * @param readsTrees - the function reads its arguments as trees (`readsTrees`), so an operator marked
	 *   `argumentOnly` (`==`) may stand here
	 */
	argument(readsTrees: boolean): Node | null
	/** Whether the function of this name reads its arguments as trees (`call: 'nodes'`), as the caller said. */
	readsTrees(name: string): boolean
	/**
	 * Whether `token` is the first token of an argument of a function that reads trees, so an array literal
	 * it opens may hold equations (`SOLVE({$a + $b == 10, $a - $b == 2}, {$a, $b})`).
	 */
	startsTreeArgument(token: Token): boolean
	/** The next token, not read yet. */
	peek(): Token | undefined
	/** Reads the next token when its symbol (see `symbolOf`) is `symbol`; null (and nothing read) otherwise. */
	take(symbol: string): Token | null
}

/** A rule for a token that starts an operand (Pratt's "nud"). */
export interface PrefixRule {
	/** The token it reads, by `symbolOf`. */
	readonly symbol: string
	/** The operand the token starts, the token already read; null when what follows doesn't fit. */
	parse(token: Token, parser: Parser): Node | null
}

/** A rule for a token that follows an operand (Pratt's "led"): a binary or postfix operator. */
export interface InfixRule {
	/** The token it reads, by `symbolOf`. */
	readonly symbol: string
	/** How tightly it binds to its left operand: 10 comparisons, 20 `+ -`, 30 `* / %`, 40 `^` (`core.ts`). */
	readonly power: number
	/**
	 * It may stand only directly in an argument of a function that reads trees (`SOLVE($x^2 == 4, $x)`), not
	 * inside brackets or another operator's operand there, and nowhere else: anywhere else the text is no
	 * maths, as before it existed.
	 */
	readonly argumentOnly?: boolean
	/** The node the operator makes with `left`, the token already read; null when what follows doesn't fit. */
	parse(left: Node, token: Token, parser: Parser): Node | null
}

/** The node types only note maths makes, each worked out by the notation that makes it. */
export type NotationNode = Extract<Node, { type: 'unit' | 'prefix' | 'postfix' | 'convert' }>

/** How note maths works out one note-only node: a unit, a convert, or one prefix or postfix operator. */
export interface NodeEvaluator {
	readonly type: NotationNode['type']
	/** For `prefix` and `postfix`: the operator it works out (`√`, `!`); a notation may make several. */
	readonly op?: string
	/**
	 * The node's value from its operand's value, worked out by note rules first (an operand's error never
	 * reaches it: it is the answer).
	 */
	value(operand: unknown, node: NotationNode): Result
}

/** One notation: what it reads, how it combines, and how its own node types are worked out. */
export interface Notation {
	/** For messages: which notation a clashing rule came from. */
	readonly name: string
	readonly readers?: readonly TokenReader[]
	readonly prefix?: readonly PrefixRule[]
	readonly infix?: readonly InfixRule[]
	readonly evaluators?: readonly NodeEvaluator[]
}

/** Every notation's readers and rules, as the parser looks them up. */
export interface Grammar {
	/** By `order`. */
	readonly readers: readonly TokenReader[]
	readonly prefix: ReadonlyMap<string, PrefixRule>
	readonly infix: ReadonlyMap<string, InfixRule>
	/** By `evaluatorKey`. */
	readonly evaluators: ReadonlyMap<string, NodeEvaluator>
}

/** Where a note-only node's evaluator is filed: its type, and its operator for `prefix` and `postfix`. */
export function evaluatorKey(type: NotationNode['type'], op?: string): string {
	return op === undefined ? type : `${type} ${op}`
}

/**
 * What a token is called in the rule tables: an operator's or a bracket's own text (`+`, `(`), else its
 * kind (`number`, `function`).
 */
export function symbolOf(token: Token): string {
	if (token.kind === 'operator') return token.op
	if (token.kind === 'punctuation') return token.char
	return token.kind
}

/**
 * The tables of a list of notations.
 * @throws Error when two notations have a rule (or an evaluator) for one symbol (see the GOTCHA above)
 */
export function grammar(notations: readonly Notation[]): Grammar {
	const prefix = new Map<string, PrefixRule>()
	const infix = new Map<string, InfixRule>()
	const evaluators = new Map<string, NodeEvaluator>()
	const owner = new Map<string, string>()
	const add = <R>(table: Map<string, R>, kind: string, key: string, rule: R, notation: string) => {
		const owned = `${kind} ${key}`
		if (table.has(key)) throw new Error(`Note maths: ${notation} and ${owner.get(owned)} both have a ${kind} rule for ${key}`)
		table.set(key, rule)
		owner.set(owned, notation)
	}
	for (const notation of notations) {
		for (const rule of notation.prefix ?? []) add(prefix, 'prefix', rule.symbol, rule, notation.name)
		for (const rule of notation.infix ?? []) add(infix, 'infix', rule.symbol, rule, notation.name)
		for (const rule of notation.evaluators ?? []) add(evaluators, 'evaluator', evaluatorKey(rule.type, rule.op), rule, notation.name)
	}
	const readers = notations.flatMap((notation) => notation.readers ?? []).sort((a, b) => a.order - b.order)
	return { readers, prefix, infix, evaluators }
}

/**
 * A whole expression from tokens, or null when they aren't exactly one.
 * @param readsTrees - whether a function of this name reads its arguments as trees (the registry knows;
 *   this module doesn't import it). Without it none does, so `==` is never an equation.
 */
export function parseTokens(tokens: readonly Token[], tables: Grammar, readsTrees: (name: string) => boolean = () => false): Node | null {
	const parser = new PrattParser(tokens, tables, readsTrees)
	const node = parser.expression(0)
	return node && parser.done() ? node : null
}

/** The parser the rules drive. */
class PrattParser implements Parser {
	private i = 0
	/** Where the tree argument being read starts (its first token), or -1 outside one. */
	private treeArgumentAt = -1

	constructor(
		private readonly tokens: readonly Token[],
		private readonly tables: Grammar,
		readonly readsTrees: (name: string) => boolean
	) {}

	/** Whether every token has been read. */
	done(): boolean {
		return this.i >= this.tokens.length
	}

	expression(power: number): Node | null {
		return this.climb(power, false)
	}

	argument(readsTrees: boolean): Node | null {
		return this.climb(0, readsTrees)
	}

	peek(): Token | undefined {
		return this.tokens[this.i]
	}

	startsTreeArgument(token: Token): boolean {
		return this.treeArgumentAt >= 0 && this.tokens[this.treeArgumentAt] === token
	}

	take(symbol: string): Token | null {
		const token = this.tokens[this.i]
		if (!token || symbolOf(token) !== symbol) return null
		this.i++
		return token
	}

	/**
	 * An operand, then each operator binding tighter than `power` with what follows it.
	 * @param inArgument - directly in an argument of a function that reads trees, where `argumentOnly`
	 *   operators may stand
	 */
	private climb(power: number, inArgument: boolean): Node | null {
		this.treeArgumentAt = inArgument ? this.i : -1
		const first = this.tokens[this.i++]
		const prefix = first && this.tables.prefix.get(symbolOf(first))
		let left = prefix ? prefix.parse(first, this) : null
		while (left) {
			const next = this.tokens[this.i]
			const rule = next && this.tables.infix.get(symbolOf(next))
			if (!rule || rule.power <= power || (rule.argumentOnly && !inArgument)) break
			this.i++
			left = rule.parse(left, next, this)
		}
		return left
	}
}
