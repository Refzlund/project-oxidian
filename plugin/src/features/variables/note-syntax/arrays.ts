/*
	──────────────────────────────
	   Note maths: array literals
	──────────────────────────────
	`{1, 2; 3, 4}`, as Sheets writes it (Math Q8): `,` separates the elements of a row, `;` starts the
	next row. The array itself is stacked as Sheets stacks it (`stackArray`), and the one evaluator works
	on it as Sheets does: arithmetic and comparisons element by element (`{1, 2} * 2` is `{2, 4}`,
	`{1, 2} < 2` is `TRUE, FALSE`: rule 19), and `+` with text joins element by element, as `&` does
	(`"Scores: " + $list` is `Scores: 1, Scores: 2, …`: rule 6).

	→ GOTCHA: `{{` is never two array openings: it starts a `{{…}}` reference, and one that doesn't close
	  stays no maths, as before arrays: an array starting with a
	  reference is written `{ {{$a}}, 2}`. Likewise a `}` is a token only while an array is open: a stray
	  `}}` (the end of a reference cut in two) stays no maths, which auto-escape relies on
	  (`readsAsNoteMaths`).
	→ NOTE: the `;` typing rule (`function-context.ts` `separatesArguments`) leaves `;` alone inside `{`,
	  so a row break isn't typed as `,`.
*/

import type { Node } from '../../sheets/engine/parse'
import type { Notation } from './grammar'
import type { Token } from './tokens'

/**
 * Per token list being read, each token counted, and how many arrays were open after it. A reader looking ahead
 * (`formula-maths.ts`) reads onto the list and takes its tokens off again, so what was counted is checked
 * against the list before it is trusted.
 */
const counted = new WeakMap<readonly Token[], { seen: Token[]; open: number[] }>()

/**
 * How many array literals are open after `tokens`. The list grows while a text is read, so each call counts
 * only the tokens added since the last: rescanning them all at every `}` made a brace-heavy note quadratic.
 * After a look-ahead took tokens off and others came in their place, only those are counted again.
 */
function openArrays(tokens: readonly Token[]): number {
	let entry = counted.get(tokens)
	if (!entry) counted.set(tokens, (entry = { seen: [], open: [] }))
	const { seen, open } = entry
	// Back to the last token counted that is still in its place: the ones after it were taken off.
	let valid = Math.min(seen.length, tokens.length)
	while (valid > 0 && seen[valid - 1] !== tokens[valid - 1]) valid--
	seen.length = valid
	open.length = valid
	for (let i = valid; i < tokens.length; i++) {
		const token = tokens[i]
		const before = i === 0 ? 0 : open[i - 1]
		const change = token.kind !== 'punctuation' ? 0 : token.char === '{' ? 1 : token.char === '}' ? -1 : 0
		open.push(before + change)
		seen.push(token)
	}
	return tokens.length === 0 ? 0 : open[tokens.length - 1]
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
					const element = equations ? parser.argument(true) : parser.bracketed()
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
