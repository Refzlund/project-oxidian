/*
	──────────────────────────────
	      Symbolic expression tree
	──────────────────────────────
	The tree an `expression` value holds (`$x^3 + 6 * $x^2`). It is plain data, so it survives a
	worker message, compares structurally and never holds a library object.

	→ NOTE: the value core needs only these node types. The parser task (F4) adds converters from the
	  parse tree and fuller printers; new node types it adds must also be handled in `revive`
	  (`math/value.ts`) and in the printer (`kinds/expression.ts`).
*/

import type { Scalar } from '../value'

/** The operators an expression tree joins two parts with. */
export type SymBinaryOperator = '+' | '-' | '*' | '/' | '^'

/** One node of a symbolic expression. */
export type SymNode =
	/** A constant: a number, or any other value (an exact fraction). */
	| { readonly type: 'value'; readonly value: Scalar }
	/** An unknown, by its variable name without the `$` (`x` for `$x`). */
	| { readonly type: 'symbol'; readonly name: string }
	/** A negation. */
	| { readonly type: 'unary'; readonly op: '-'; readonly operand: SymNode }
	/** Two parts joined by an operator. */
	| { readonly type: 'binary'; readonly op: SymBinaryOperator; readonly left: SymNode; readonly right: SymNode }
	/** A function applied to arguments; `name` is upper case (`SIN`). */
	| { readonly type: 'call'; readonly name: string; readonly args: readonly SymNode[] }
