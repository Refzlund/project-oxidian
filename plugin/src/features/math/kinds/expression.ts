/*
	──────────────────────────────
	     Symbolic expressions
	──────────────────────────────
	An expression's text in a style is its tree printed as note maths (`$x^3 + 6 * $x^2`), by
	`symbolic/print.ts` `noteSyntax`. The printed text parses back to the same tree (`symbolic/read.ts`),
	which is what makes it the expression's canonical text, used to save it and to tell two apart.
*/

import { noteSyntax } from '../symbolic/print'
import type { TextStyle } from '../text-style'
import type { Expression } from '../value'

/** The text of an expression in a style. */
export function expressionText(value: Expression, style: TextStyle): string {
	return noteSyntax(value.node, style)
}
