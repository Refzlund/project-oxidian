/*
	──────────────────────────────
	   Note maths: physical constants by symbol
	──────────────────────────────
	The physical constants whose symbols no sentence writes are read bare in note maths, each as a call of
	CONST (`math/functions/constants.ts`): `c₀`, `ħ`, `ε₀`, `μ₀`, `a₀`, `N_A`, `k_B`, `m_e`, `m_p`, `m_n`, `m_u`,
	`g_n`, `R_∞`. So `m_e * c₀^2 =` is the electron's rest energy, in J (Port Tahoe Math extras).

	→ KEY: only symbols with a subscript, `_` or `ħ`: the bare letters `c`, `h`, `G`, `e`, `k`, `R`, `F` and
	  the Greek `σ` and `α` are words, units (`h` the hour) or a reader's own (`e` is Euler's number), so
	  those constants are written `CONST("G")`.
	→ NOTE: a symbol is read only as a whole token: not inside a `$variable` (`$m_e` stays the variable), and a
	  word before it makes the text no maths. A calculation may still start after `_` (Markdown's italics), so
	  the last words of `time_m_e =` ask for `m_e`, as `m_e/2 =` always asked for `e/2` before it. Nor is a
	  symbol read when a letter, decimal digit or `_` follows it (a superscript power may: `c₀²`).
	→ NOTE: the token is a `constant`, as `π` is, so a superscript power may follow (`c₀²`) and implicit ×
	  after it (`m_e $v^2`); `notation.ts` makes the node (`constantNode`). Not before it: write `2 * m_e`.
*/

import type { Node } from '../../sheets/engine/parse'
import { physicalConstant } from '../../math/functions/constants'
import type { Notation } from './grammar'
import type { Token } from './tokens'

/** The bare symbols, longest first so `m_e` isn't read as something shorter. */
export const bareConstantSymbols: readonly string[] = ['c₀', 'ħ', 'ε₀', 'μ₀', 'a₀', 'N_A', 'k_B', 'm_e', 'm_p', 'm_n', 'm_u', 'g_n', 'R_∞']

const symbolPattern = new RegExp(`(${[...bareConstantSymbols].sort((a, b) => b.length - a.length).join('|')})(?![\\p{L}\\p{Nd}_])`, 'uy')

/** `c₀`, `N_A`…: read before the function reader (500), as `π` is. */
export const constants: Notation = {
	name: 'constants',
	readers: [
		{
			order: 440,
			read({ text }, at) {
				symbolPattern.lastIndex = at
				const match = symbolPattern.exec(text)
				return match ? { kind: 'constant', name: match[1], start: at, end: symbolPattern.lastIndex } : null
			}
		}
	]
}

/** A bare constant's node: a call of CONST with its symbol, in the symbol's place; null for any other token. */
export function physicalConstantNode(token: Token): Node | null {
	if (token.kind !== 'constant' || !bareConstantSymbols.includes(token.name) || !physicalConstant(token.name)) return null
	const span = { start: token.start, end: token.end }
	return { type: 'call', name: 'CONST', args: [{ type: 'string', value: token.name, ...span }], ...span }
}
