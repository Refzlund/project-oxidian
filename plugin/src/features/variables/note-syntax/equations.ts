/*
	──────────────────────────────
	     Note maths: equations
	──────────────────────────────
	`==` directly in an argument of a function that reads its arguments as trees (`call: 'nodes'`) makes
	an equation: `SOLVE($x^2 + 1 == 0, $x)` (Math Q9). A single ` = ` can't, since in a note it asks for
	the answer. Anywhere else (`IF($a == 1, …)`, `$a == 1 =`, `($x == 1)`) `==` is no maths, as before;
	the one grammar reads `=` formulas and cells alike, so the same holds there, as Sheets has no `==`.

	→ NOTE: `==` binds loosest (power 5, below the comparisons), and two in one argument (`a == b == c`)
	  are no maths.
	→ NOTE: an array literal that starts such an argument may hold equations too, a system:
	  `SOLVE({$a + $b == 10, $a - $b == 2}, {$a, $b})` (`arrays.ts`).
*/

import type { Notation } from './grammar'

/** `left == right` in an argument of a function that reads trees. */
export const equations: Notation = {
	name: 'equations',
	readers: [
		{
			// Before the core reader (700), which reads one `=` as the comparison: `==` is read whole first.
			order: 695,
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
