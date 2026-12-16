/*
	──────────────────────────────
	       Formulas in a spreadsheet
	──────────────────────────────
	The syntax tree every place that reads maths shares, and the spreadsheet's way in to the one grammar
	(`variables/note-syntax/`, Tasks/One maths language): a cell's formula is read exactly as a note's maths is,
	with a spreadsheet's cells, ranges and named ranges besides (`note-syntax/cells.ts`).

	→ NOTE: a formula that doesn't parse gives `#ERROR!`, with the grammar's reason when it has one (`10 % 3`:
	  write MOD(10, 3)), else "Formula parse error.", as in Sheets. Unknown functions and names are not parse
	  errors; they are `#NAME?` when evaluated.
	→ NOTE: a formula's own `=` lets a top-level `=` compare (`=A1=B1`, rule 7); a cell asking as a note does
	  (`A1 + 1 =`) has no leading `=`, so its expression is read without (`comparesAtTop`).
	→ KEY: Excel files are read with Sheets' own precedence and written in this one language
	  (`sheets-formula.ts`, `sheets/excel-formula.ts`); nothing else reads a formula any other way.
*/

import type { BraceTarget } from '../../variables/brace'
import { readMaths } from '../../variables/note-syntax/notations'
import type { CellError } from '../model'
import { functionDefinitions } from './functions/registry'
import type { ReferenceText } from './reference-text'
import type { Operator } from './tokens'
import { err, type Scalar } from './values'

/** The operators between two operands. `%` is a percentage (a `percent` node), never between two operands. */
export type BinaryOperator = Exclude<Operator, '%' | ':'>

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
		 * `{{…}}` (or `Budget:A4:A6` written without braces): `raw` is what the external resolver reads, and
		 * `target` the brace read once when parsed.
		 */
		| { type: 'external'; raw: string; target?: BraceTarget }
		/**
		 * A function call; `name` is upper case. `symbol` is the constant it was written as (`π` is PI(), `e` is
		 * EXP(1)), so a spreadsheet's named range of that name wins over it (rule 8).
		 */
		| { type: 'call'; name: string; args: Node[]; symbol?: string }
		/** `{1,2;3,4}`: rows of elements. */
		| { type: 'array'; rows: Node[][] }
		| { type: 'unary'; op: '-' | '+'; operand: Node }
		/** `50%`: the operand divided by 100. */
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
		/** A number with a unit, `5 km`. `unit` is as written; `math/units/unit.ts` reads it. */
		| { type: 'unit'; operand: Node; unit: string }
		/** An operator written before its operand other than a sign (`√16`). */
		| { type: 'prefix'; op: string; operand: Node }
		/** An operator written after its operand other than `%` (`5!`). */
		| { type: 'postfix'; op: string; operand: Node }
		/** A value converted to a unit, `5 km to mi`. `unit` is as written, as for `unit`. */
		| { type: 'convert'; operand: Node; unit: string }
		/**
		 * A `$…$` or `$$…$$` formula inside a spreadsheet's formula (`=$\frac12$*2`, `note-syntax/formula-maths.ts`):
		 * the value its LaTeX works out to, as typed maths works it out. `latex` is what is between the dollar signs.
		 */
		| { type: 'maths'; latex: string }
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

/** Whether the function of this upper-case name reads its arguments as trees (`call: 'nodes'`), so `==` may stand in them. */
const readsTrees = (name: string) => functionDefinitions.get(name)?.call === 'nodes'

/** Parses a spreadsheet's formula text with or without its leading `=` (with one, a top-level `=` compares). */
export function parseFormula(formula: string): ParseResult {
	const leading = formula.startsWith('=')
	return parseExpression(formula, leading ? 1 : 0, { comparesAtTop: leading })
}

/**
 * Parses the expression in `text` from offset `from` (the character after a formula's `=`) as a spreadsheet
 * reads it. Positions in the tree are offsets into `text`.
 * @param options.comparesAtTop - the expression is a formula's, after its `=`, so a top-level `=` compares
 *   (the default); false for a cell that asks as a note does (`A1 + 1 =`)
 */
export function parseExpression(text: string, from = 0, options: { comparesAtTop?: boolean } = {}): ParseResult {
	const reading = readMaths(text, { place: 'sheet', from, readsTrees, comparesAtTop: options.comparesAtTop ?? true })
	if (reading.node) return { ok: true, node: reading.node }
	return { ok: false, error: err('#ERROR!', reading.why ?? 'Formula parse error.'), at: reading.at }
}
