/*
	──────────────────────────────
	   Note maths: array literals
	──────────────────────────────
	`{1, 2; 3, 4}`, as `=` formulas write it (Math Q8): `,` separates the elements of a row, `;` starts
	the next row. The array itself is stacked as a formula's is (`stackArray`), so `{1, 2; 3, 4}` is the
	same 2×2 in both dialects. What note maths then does with it follows note rules (`expression.ts`):
	arithmetic works element by element (`{1, 2} * 2` is `{2, 4}`; a text element joins in its place,
	`{1, "a"} + 1` is `2, a1`), but with text on either side `+` joins the whole list as before F4
	(`"Scores: " + $list`), and a comparison is an error, as for any list in a note ("a list has no order").

	→ GOTCHA: `{{` is never two array openings: it starts a `{{…}}` reference, and one that doesn't close
	  stays no maths, as before arrays (and as `=` formulas read `{{` too): an array starting with a
	  reference is written `{ {{$a}}, 2}`. Likewise a `}` is a token only while an array is open: a stray
	  `}}` (the end of a reference cut in two) stays no maths, which auto-escape relies on
	  (`readsAsNoteMaths`).
	→ NOTE: the `;` typing rule (`function-context.ts` `separatesArguments`) leaves `;` alone inside `{`,
	  so a row break isn't typed as `,`.
*/

import type { Node } from '../../sheets/engine/parse'
import type { Notation } from './grammar'
import type { Token } from './tokens'

/** Per token list being read, how far it has been counted and how many arrays were open there. */
const counted = new WeakMap<readonly Token[], { tokens: number; open: number }>()

/**
 * How many array literals are open after `tokens`. The list only grows while a text is read, so each call
 * counts only the tokens added since the last: rescanning them all at every `}` made a brace-heavy note
 * quadratic.
 */
function openArrays(tokens: readonly Token[]): number {
	const count = counted.get(tokens) ?? { tokens: 0, open: 0 }
	for (; count.tokens < tokens.length; count.tokens++) {
		const token = tokens[count.tokens]
		if (token.kind !== 'punctuation') continue
		if (token.char === '{') count.open++
		else if (token.char === '}') count.open--
	}
	counted.set(tokens, count)
	return count.open
}

/** `{1, 2; 3, 4}`. */
export const arrays: Notation = {
	name: 'arrays',
	readers: [
		{
			order: 750,
			read({ text }, at, before) {
				const char = text[at]
				if (char === '{' && text[at + 1] !== '{') return { kind: 'punctuation', char, start: at, end: at + 1 }
				if (char === '}' && openArrays(before) > 0) return { kind: 'punctuation', char, start: at, end: at + 1 }
				return null
			}
		}
	],
	prefix: [
		{
			symbol: '{',
			parse(open, parser) {
				// Starting an argument of a function that reads trees, its elements may be equations (a system).
				const equations = parser.startsTreeArgument(open)
				const rows: Node[][] = [[]]
				for (;;) {
					const element = equations ? parser.argument(true) : parser.expression(0)
					if (!element) return null
					rows[rows.length - 1].push(element)
					const close = parser.take('}')
					if (close) return { type: 'array', rows, start: open.start, end: close.end }
					if (parser.take(';')) rows.push([])
					else if (!parser.take(',')) return null
				}
			}
		}
	]
}
