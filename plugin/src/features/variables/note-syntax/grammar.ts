/*
	──────────────────────────────
	       The maths grammar
	──────────────────────────────
	A Pratt parser driven by tables: the one grammar every place that reads maths uses (a calculation, a
	formula, an assignment, `{{…}}`, a spreadsheet cell, a drawing, a plot, a chart; Tasks/One maths
	language). Each notation (`core.ts`, `arrays.ts`, `cells.ts`…) brings its token readers and its rules;
	`notations.ts` lists them, and `grammar` builds the tables once.

	- A prefix rule reads a token that starts an operand: a number, a variable, `(`, a sign, `{`.
	- An infix rule reads a token that follows an operand: a binary or postfix operator. Its `power` is how
	  tightly it binds to the operand on its left; it reads its right operand with `parser.expression(power)`
	  (left to right) or `power - 1` (right to left, as `^`).
	- A whole rule rewrites the tree of the whole text once it is read (`150 + 20%`, `percentages.ts`).
	- A node evaluator works out a node type only the notations make (`unit`, `prefix`, `postfix`, `convert`),
	  so a notation that makes one brings its meaning along (`sheets/engine/evaluate.ts` asks for it).

	→ KEY: the tree is the spreadsheet engine's `Node` (`sheets/engine/parse.ts`), with source positions, so
	  the one evaluator reads one kind of tree everywhere.
	→ KEY: the comparison `=` stands only inside brackets, an array or a function's argument, unless the text
	  started with `=` (`comparesAtTop`): in a note a top-level ` = ` asks for the answer, assigns, or makes an
	  equation to solve, so it must stay unreadable there (rule 7).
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
	/** A whole expression inside a bracket or an array's braces, where the comparison `=` may stand (rule 7). */
	bracketed(): Node | null
	/**
	 * A function's argument: a whole expression, where the comparison `=` may stand.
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
	/** Whether a token starts an operand (has a prefix rule) and is no operator that could follow one. */
	startsOperand(token: Token | undefined): boolean
	/** The text from `start` to `end`, as written. */
	source(start: number, end: number): string
	/**
	 * Gives up on the text, saying why it is no maths, in words that tell the writer what to write instead
	 * (`10 % 3`: write MOD(10, 3)). Returns null, for the rule to return.
	 * @param at - where in the text the cause is (the `%`)
	 */
	refuse(reason: string, at: number): null
	/**
	 * `%` between two operands (`10 % 3`): refused (`refuse`), or with `setsMistakesAside` read on as
	 * `left * right`, the first such reason set aside on the reading (`Reading`'s `remainder`).
	 * @param right - the operand after the `%`, null when none could be read (then it is always refused)
	 * @param at - where the `%` is
	 */
	remainder(left: Node, right: Node | null, reason: string, at: number): Node | null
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
	/**
	 * How tightly it binds to its left operand: 5 `==` (`equations.ts`), 10 comparisons, 15 `&`, 20 `+ -`,
	 * 30 `* /`, 40 `^`, 45 `%` (`core.ts`), 50 `!` (`notation.ts`), 60 `:` (a spreadsheet's range, `cells.ts`).
	 */
	readonly power: number
	/**
	 * It may stand only directly in an argument of a function that reads trees (`SOLVE($x^2 == 4, $x)`), not
	 * inside brackets or another operator's operand there, and nowhere else: anywhere else the text is no
	 * maths, as before it existed.
	 */
	readonly argumentOnly?: boolean
	/**
	 * For an `argumentOnly` operator written where it may not stand, the operator the writer most likely meant
	 * (`readAs`, `=` for `==` in `IF($a == 3, 1, 2)`) and what to write instead (`why`). Read with
	 * `setsMistakesAside`, it is read as that operator and `why` is set aside, so the text is refused with a
	 * reason rather than read as nothing; without it, the text is no maths as before.
	 */
	readonly misplaced?: { readonly readAs: string; readonly why: string }
	/**
	 * It may stand only inside brackets, an array or a function's argument, or anywhere in text that started
	 * with `=` (the comparison `=`; see the KEY above). Elsewhere the text is no maths.
	 */
	readonly nestedOnly?: boolean
	/** The node the operator makes with `left`, the token already read; null when what follows doesn't fit. */
	parse(left: Node, token: Token, parser: Parser): Node | null
}

/** The node types only the notations make, each worked out by the notation that makes it. */
export type NotationNode = Extract<Node, { type: 'unit' | 'prefix' | 'postfix' | 'convert' }>

/** How one notation-only node is worked out: a unit, a convert, or one prefix or postfix operator. */
export interface NodeEvaluator {
	readonly type: NotationNode['type']
	/** For `prefix` and `postfix`: the operator it works out (`√`, `!`); a notation may make several. */
	readonly op?: string
	/** The node's value from its operand's value (an operand's error never reaches it: it is the answer). */
	value(operand: unknown, node: NotationNode): Result
}

/**
 * A rewrite of the tree of a whole text, once it has been read (`150 + 20%` adds a share of what is before
 * it only where it ends the text).
 * @param node - the whole text's tree
 * @param tokens - the text's tokens, the last one ending the text
 * @returns the tree to use: `node` itself when the rule doesn't apply
 */
export type WholeRule = (node: Node, tokens: readonly Token[]) => Node

/** One notation: what it reads, how it combines, and how its own node types are worked out. */
export interface Notation {
	/** For messages: which notation a clashing rule came from. */
	readonly name: string
	readonly readers?: readonly TokenReader[]
	readonly prefix?: readonly PrefixRule[]
	readonly infix?: readonly InfixRule[]
	readonly whole?: readonly WholeRule[]
	readonly evaluators?: readonly NodeEvaluator[]
}

/** Every notation's readers and rules, as the parser looks them up. */
export interface Grammar {
	/** By `order`. */
	readonly readers: readonly TokenReader[]
	readonly prefix: ReadonlyMap<string, PrefixRule>
	readonly infix: ReadonlyMap<string, InfixRule>
	readonly whole: readonly WholeRule[]
	/** By `evaluatorKey`. */
	readonly evaluators: ReadonlyMap<string, NodeEvaluator>
}

/** Where a notation-only node's evaluator is filed: its type, and its operator for `prefix` and `postfix`. */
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
		if (table.has(key)) throw new Error(`Maths grammar: ${notation} and ${owner.get(owned)} both have a ${kind} rule for ${key}`)
		table.set(key, rule)
		owner.set(owned, notation)
	}
	for (const notation of notations) {
		for (const rule of notation.prefix ?? []) add(prefix, 'prefix', rule.symbol, rule, notation.name)
		for (const rule of notation.infix ?? []) add(infix, 'infix', rule.symbol, rule, notation.name)
		for (const rule of notation.evaluators ?? []) add(evaluators, 'evaluator', evaluatorKey(rule.type, rule.op), rule, notation.name)
	}
	const readers = notations.flatMap((notation) => notation.readers ?? []).sort((a, b) => a.order - b.order)
	const whole = notations.flatMap((notation) => notation.whole ?? [])
	return { readers, prefix, infix, whole, evaluators }
}

/** How a text is read. */
export interface ParseOptions {
	/**
	 * Whether a function of this name reads its arguments as trees (the registry knows; this module doesn't
	 * import it). Without it none does, so `==` is never an equation.
	 */
	readonly readsTrees?: (name: string) => boolean
	/** The text started with `=` (a formula, a cell's formula): a top-level `=` compares (rule 7). */
	readonly comparesAtTop?: boolean
	/**
	 * Whether a mistake the grammar can name is read on instead of refused, its reason set aside: `%` between
	 * two operands as `*`, and a misplaced operator as the one meant (`InfixRule.misplaced`, `==` as `=`). One
	 * reading tells whether a text is maths but for its mistakes (`query.ts` `mistakeRefusal`), where refusing
	 * them one at a time would read the text again for each `%`.
	 */
	readonly setsMistakesAside?: boolean
}

/**
 * A text read as maths: its tree, or null with where the reading stopped (`at`) and, where a rule knows, why it
 * is no maths (`why`, with `at` then the cause: the `%` of `10 % 3`). Read with `setsMistakesAside`, a tree may
 * carry the first mistake read on and why it is refused otherwise (`mistake`).
 */
export type Reading = { node: Node; mistake?: { why: string; at: number } } | { node: null; why?: string; at: number }

/**
 * A whole expression from tokens, or null (with why, where a rule knows) when they aren't exactly one.
 * @param text - the text the tokens were read from (their positions index it)
 */
export function parseTokens(text: string, tokens: readonly Token[], tables: Grammar, options: ParseOptions = {}): Reading {
	const parser = new PrattParser(text, tokens, tables, options)
	const node = parser.expression(0)
	if (!node || !parser.done()) return parser.refusal ? { node: null, ...parser.refusal } : { node: null, at: parser.position() }
	const tree = tables.whole.reduce((whole, rule) => rule(whole, tokens), node)
	return parser.setAside ? { node: tree, mistake: parser.setAside } : { node: tree }
}

/** The parser the rules drive. */
class PrattParser implements Parser {
	private i = 0
	/** Where the tree argument being read starts (its first token), or -1 outside one. */
	private treeArgumentAt = -1
	/** How many brackets, arrays and function calls the token being read is inside. */
	private depth = 0
	/** The first reason a rule gave for refusing the text, and where its cause is. */
	refusal: { why: string; at: number } | undefined
	/** With `setsMistakesAside`, the first mistake read on, and why it is refused otherwise. */
	setAside: { why: string; at: number } | undefined

	constructor(
		private readonly text: string,
		private readonly tokens: readonly Token[],
		private readonly tables: Grammar,
		private readonly options: ParseOptions
	) {}

	/** Whether every token has been read. */
	done(): boolean {
		return this.i >= this.tokens.length
	}

	/** Where the next token starts (the end of the text when there is none): where a failed reading stopped. */
	position(): number {
		return this.tokens[this.i]?.start ?? this.text.length
	}

	readsTrees(name: string): boolean {
		return this.options.readsTrees?.(name) ?? false
	}

	expression(power: number): Node | null {
		return this.climb(power, false)
	}

	bracketed(): Node | null {
		return this.inside(() => this.climb(0, false))
	}

	argument(readsTrees: boolean): Node | null {
		return this.inside(() => this.climb(0, readsTrees))
	}

	peek(): Token | undefined {
		return this.tokens[this.i]
	}

	startsTreeArgument(token: Token): boolean {
		return this.treeArgumentAt >= 0 && this.tokens[this.treeArgumentAt] === token
	}

	startsOperand(token: Token | undefined): boolean {
		if (!token) return false
		const symbol = symbolOf(token)
		return this.tables.prefix.has(symbol) && !this.tables.infix.has(symbol)
	}

	source(start: number, end: number): string {
		return this.text.slice(start, end)
	}

	refuse(why: string, at: number): null {
		this.refusal ??= { why, at }
		return null
	}

	remainder(left: Node, right: Node | null, why: string, at: number): Node | null {
		if (!right || !this.options.setsMistakesAside) return this.refuse(why, at)
		this.setAside ??= { why, at }
		return { type: 'binary', op: '*', left, right, start: left.start, end: right.end }
	}

	take(symbol: string): Token | null {
		const token = this.tokens[this.i]
		if (!token || symbolOf(token) !== symbol) return null
		this.i++
		return token
	}

	/** `read`, one level deeper inside brackets. */
	private inside(read: () => Node | null): Node | null {
		this.depth++
		try {
			return read()
		} finally {
			this.depth--
		}
	}

	/**
	 * The rule an operator token is read by here, or null when it may not stand here. An `argumentOnly` one
	 * outside a tree argument has the rule it was most likely meant as instead, with why it is a mistake
	 * (`InfixRule.misplaced`).
	 * @param inArgument - directly in an argument of a function that reads trees
	 */
	private infixRule(token: Token, inArgument: boolean): { rule: InfixRule; misplaced?: string } | null {
		const rule = this.tables.infix.get(symbolOf(token))
		if (!rule || !rule.argumentOnly || inArgument) return rule ? { rule } : null
		const meant = rule.misplaced && this.tables.infix.get(rule.misplaced.readAs)
		return meant && rule.misplaced ? { rule: meant, misplaced: rule.misplaced.why } : null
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
			const read = next && this.infixRule(next, inArgument)
			if (!read || read.rule.power <= power) break
			if (read.rule.nestedOnly && this.depth === 0 && !this.options.comparesAtTop) break
			// A misplaced operator is refused with why, or read on as the one meant when mistakes are set aside.
			if (read.misplaced !== undefined && !this.options.setsMistakesAside) {
				this.refuse(read.misplaced, next.start)
				break
			}
			this.i++
			if (read.misplaced !== undefined) this.setAside ??= { why: read.misplaced, at: next.start }
			left = read.rule.parse(left, next, this)
		}
		return left
	}
}
