/*
	──────────────────────────────
	   Note maths: array literals
	──────────────────────────────
	`{1, 2; 3, 4}`, as `=` formulas write it (Math Q8): `,` separates the elements of a row, `;` starts
	the next row. Its value is worked out as a formula's is (`stackArray`), so both dialects agree.

	→ GOTCHA: `{{` is never two array openings: it starts a `{{…}}` reference, and one that doesn't close
	  stays no maths, as before arrays (and as `=` formulas read `{{` too): an array starting with a
	  reference is written `{ {{$a}}, 2}`. Likewise a `}` is a token only
	  while an array is open: a stray `}}` (the end of a reference cut in two) stays no maths, which
	  auto-escape relies on (`readsAsNoteMaths`).
	→ NOTE: the `;` typing rule (`function-context.ts` `separatesArguments`) leaves `;` alone inside `{`,
	  so a row break isn't typed as `,`.
*/

import type { Node } from '../../sheets/engine/parse'
import type { Notation } from './grammar'
import type { Token } from './tokens'

/** How many array literals are open after `tokens`. */
function openArrays(tokens: readonly Token[]): number {
	let open = 0
	for (const token of tokens) {
		if (token.kind !== 'punctuation') continue
		if (token.char === '{') open++
		else if (token.char === '}') open--
	}
	return open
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
				const rows: Node[][] = [[]]
				for (;;) {
					const element = parser.expression(0)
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
