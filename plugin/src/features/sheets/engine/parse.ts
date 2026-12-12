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
	→ NOTE: `==` directly in an argument of a function that reads its arguments as trees (`call:
	  'nodes'`, looked up by name as the formula is parsed) makes an `equation`: `SOLVE($x^2 == 4, $x)`
	  (Math Q9). Anywhere else it stays the parse error it is in Sheets, so `=IFERROR(IF(A1==5,1,2),0)`
	  is still `#ERROR!` and no formula changes meaning (decision 2). An array literal that is a whole such
	  argument may hold equations too, a system: `SOLVE({$a + $b == 10, $a - $b == 2}, {$a, $b})`.
	→ KEY: note maths (`variables/note-syntax/`) builds this same tree, so both dialects share one
	  evaluator for functions. The node types only note maths writes (`unit`, `prefix`, `postfix`,
	  `convert`, and op `mod`, the note `%`) are never produced here.
*/

import type { BraceTarget } from '../../variables/brace'
import type { CellError } from '../model'
import type { ReferenceText } from './reference-text'
import { parseSheetsExpression, parseSheetsFormula } from './sheets-formula'
import type { Operator } from './tokens'
import type { Scalar } from './values'

/**
 * The operators between two operands. `mod` is note maths' `%`, the remainder (`10 % 3` is 1); in
 * formulas `%` is percent and never comes between two operands.
 */
export type BinaryOperator = Exclude<Operator, '%' | ':'> | 'mod'

/** A position in the formula text: `start` inclusive, `end` exclusive. */
export interface Span {
	start: number
	end: number
}

/** A node of the syntax tree. */
export type Node = Span &
	(
		/**
		 * A number literal. `text` is the literal as written, kept only when it has more digits than a float
		 * holds (`literalText`), so EXACTLY can keep every one of them.
		 */
		| { type: 'number'; value: number; text?: string }
		| { type: 'string'; value: string }
		| { type: 'boolean'; value: boolean }
		| { type: 'error'; code: CellError['error'] }
		| { type: 'reference'; ref: ReferenceText }
		/** A named range (or an unknown word, which evaluates to `#NAME?`). */
		| { type: 'name'; name: string }
		/** `$name`: a named cell of this spreadsheet, else an outside variable. */
		| { type: 'variable'; name: string }
		/**
		 * `{{…}}`: passed as `raw` to the external resolver. Note maths also gives its `target`, read once
		 * when parsed, since a note works the brace out itself (`resolveBrace`).
		 */
		| { type: 'external'; raw: string; target?: BraceTarget }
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
		/**
		 * `left == right`, only directly inside a function's argument: an equation for a function that reads
		 * its arguments as trees (`call: 'nodes'`, such as SOLVE). Anywhere else it has no value.
		 */
		| { type: 'equation'; left: Node; right: Node }
		/** A value no other node can hold, written as itself in note maths (a complex `3i`, `π`). */
		| { type: 'value'; value: Scalar }
		/** A number with a unit, `5 km` (note maths). `unit` is as written; `math/units/unit.ts` reads it. */
		| { type: 'unit'; operand: Node; unit: string }
		/** An operator written before its operand other than a sign (`√16`; note maths). */
		| { type: 'prefix'; op: string; operand: Node }
		/** An operator written after its operand other than `%` (`5!`; note maths). */
		| { type: 'postfix'; op: string; operand: Node }
		/** A value converted to a unit, `5 km to mi` (note maths). `unit` is as written, as for `unit`. */
		| { type: 'convert'; operand: Node; unit: string }
	)

/**
 * A node's direct parts, in written order: what a walk over the whole tree visits. A walk that must see
 * every part (the variables a formula reads, an unknown function anywhere) goes through this, so a new
 * node type is added here once rather than in every walk.
 */
export function childNodes(node: Node): readonly Node[] {
	switch (node.type) {
		case 'call':
			return node.args
		case 'array':
			return node.rows.flat()
		case 'unary':
		case 'percent':
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert':
			return [node.operand]
		case 'range':
		case 'binary':
		case 'equation':
			return [node.left, node.right]
		default:
			return []
	}
}

/**
 * A node with each of its direct parts (those `childNodes` lists) replaced by `map`'s result, everything
 * else kept; a node without parts as it is. A rewrite of a whole tree recurses through this.
 */
export function mapChildNodes(node: Node, map: (child: Node) => Node): Node {
	switch (node.type) {
		case 'call':
			return { ...node, args: node.args.map(map) }
		case 'array':
			return { ...node, rows: node.rows.map((row) => row.map(map)) }
		case 'unary':
		case 'percent':
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert':
			return { ...node, operand: map(node.operand) }
		case 'range':
		case 'binary':
		case 'equation':
			return { ...node, left: map(node.left), right: map(node.right) }
		default:
			return node
	}
}

/** A parsed formula, or where and why it failed. */
export type ParseResult = { ok: true; node: Node } | { ok: false; error: CellError; at: number }

/** Parses formula text with or without its leading `=`. */
export function parseFormula(formula: string): ParseResult {
	return parseSheetsFormula(formula)
}

/**
 * Parses the expression in `text` from offset `from` (the character after a formula's `=`).
 * Positions in the tree are offsets into `text`.
 */
export function parseExpression(text: string, from = 0): ParseResult {
	return parseSheetsExpression(text, from)
}
