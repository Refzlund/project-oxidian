/*
	──────────────────────────────
	          EXACTLY
	──────────────────────────────
	`EXACTLY(1/3 + 1/6)` is 1/2 and `EXACTLY(2 ^ 100)` keeps all 31 digits; without it every answer is a
	decimal, as before (Math Q5). It reads its argument as the tree written (`call: 'nodes'`) so it can make
	the literals exact BEFORE anything is worked out: `0.1 + 0.2` is exactly 3/10 there, not the float
	0.30000000000000004 made exact afterwards.

	→ KEY: EXACTLY is not a Google Sheets name (`EXACT` is Sheets' text comparison); the name check in
	  `registry-names.test.ts` keeps it that way.
	→ KEY: inside it, a function answers through its `exact` implementation where it has one (FACT, COMBIN,
	  SUM…, `exact-impls.ts`) and as usual otherwise, so `EXACTLY(FACT(25))` keeps every digit while
	  `EXACTLY(SQRT(2))` is still the float a square root is.
	→ GOTCHA: `exactLiterals` walks the node types by hand (it must rebuild each one), so a node type added
	  later with parts of its own must be added there too, or the literals inside it stay floats.
	→ NOTE: only the literals written inside it become exact. A variable keeps its own value: `$a` holding
	  0.1 stays the float 0.1, since a variable may hold the float of `SQRT(2)` just as well. Assign
	  `**$a = EXACTLY(0.1)**` to keep a variable exact.
*/

import { defineNodes, type FunctionDefinition } from '../../sheets/engine/functions/definition'
import type { Node } from '../../sheets/engine/parse'
import { exactFromDecimal, exactFromNumber } from '../kinds/exact'

/**
 * A tree with each number literal replaced by its exact value (a `value` node), positions kept; anything
 * else as it is. A literal too large for an exact value (`1e999999`) stays a float.
 * @example exactLiterals(parse('0.1 + 2')) // value 1/10 + value 2, both exact
 */
export function exactLiterals(node: Node): Node {
	switch (node.type) {
		case 'number': {
			const value = node.text !== undefined ? exactFromDecimal(node.text) : exactFromNumber(node.value)
			return value ? { type: 'value', value, start: node.start, end: node.end } : node
		}
		case 'call':
			return { ...node, args: node.args.map(exactLiterals) }
		case 'array':
			return { ...node, rows: node.rows.map((row) => row.map(exactLiterals)) }
		case 'unary':
		case 'percent':
		case 'unit':
		case 'prefix':
		case 'postfix':
		case 'convert':
			return { ...node, operand: exactLiterals(node.operand) }
		case 'range':
		case 'binary':
		case 'equation':
			return { ...node, left: exactLiterals(node.left), right: exactLiterals(node.right) }
		default:
			return node
	}
}

/** EXACTLY: its argument worked out exactly, in the caller's dialect. */
export const exactlyFunctions: FunctionDefinition[] = [
	defineNodes('Math', 'EXACTLY(value)', 'Works a calculation out exactly: fractions stay fractions and whole numbers keep every digit.', ([arg], bind) =>
		bind.exactly(exactLiterals(arg))
	)
]
