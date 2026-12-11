/*
	──────────────────────────────
	     Note maths: equations
	──────────────────────────────
	`==` directly in a function's argument makes an equation: `SOLVE($x^2 + 1 == 0, $x)` (Math Q9). A
	single ` = ` can't, since in a note it asks for the answer. Only a function that reads its arguments
	as trees (`call: 'nodes'`) gives an equation a meaning; anywhere else its value is an error.

	→ NOTE: `==` binds loosest (power 5, below the comparisons), and two in one argument (`a == b == c`)
	  are no maths. Outside an argument (`$a == 1 =`, `($x == 1)`) it is none either, as before.
*/

import type { Notation } from './grammar'

/** `left == right` in a function's argument. */
export const equations: Notation = {
	name: 'equations',
	readers: [
		{
			order: 760,
			read({ text }, at) {
				return text.startsWith('==', at) ? { kind: 'operator', op: '==', start: at, end: at + 2 } : null
			}
		}
	],
	infix: [
		{
			symbol: '==',
			power: 5,
			argumentOnly: true,
			parse(left, _token, parser) {
				if (left.type === 'equation') return null
				const right = parser.expression(5)
				return right && { type: 'equation', left, right, start: left.start, end: right.end }
			}
		}
	]
}
