/*
	──────────────────────────────
	   Note maths: imaginary numbers
	──────────────────────────────
	`3i`, `2.5i`, `1i`: a number directly followed by `i` is that many times the imaginary unit, so
	`(2 + 3i) * (1 - 1i) =` is `5 + 1i` (the Complex numbers task). It is a value node holding a complex
	number; arithmetic on it is the value core's (`math/arithmetic.ts`).

	→ KEY: `i` is the imaginary unit ONLY straight after a number. Never a letter on its own (`5 + i` is no
	  maths), never inside a word (`3in`, `2items`), and never a digit's neighbour on the other side (`3i2`).
	  So answers always write a number before the `i` (`5 + 1i`), and an answer written into a note
	  calculates again.
	→ NOTE: the number may be in E notation (`1e+21i`), because that is how a note writes a large imaginary
	  part; the `i` itself is never read as part of the E notation.
	→ NOTE: text that was a code (`**$car = 320i**`) is now a complex number, and saves as one: `variables`
	  keeps `320i`, and `variables exact` holds `320i` beside it (`2e3i` now saves as `2000i`). Accepted under
	  Math Q6 and Q10, as the task makes `3i` a number; quote it (`"320i"`) to keep it text.
	→ NOTE: `=` formulas and cells read `3i` too (rule 9 of "One maths language"), as Sheets gives it no
	  meaning; the IM functions still read Sheets' text (`"3+4i"`), so a workbook from Sheets works alike.
*/

import { complex } from '../../math/value'
import type { Notation } from './grammar'

/** A number (as `core.ts` reads one) straight after which comes `i` and no letter, digit or `_`. */
const imaginaryPattern = /((?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?)i(?![\p{L}\p{N}_])/uy

/** `3i`, read before the plain number so the number doesn't stop short of its `i`. */
export const imaginary: Notation = {
	name: 'imaginary',
	readers: [
		{
			order: 150,
			read({ text }, at) {
				imaginaryPattern.lastIndex = at
				const match = imaginaryPattern.exec(text)
				return match ? { kind: 'imaginary', value: Number(match[1]), start: at, end: imaginaryPattern.lastIndex } : null
			}
		}
	],
	prefix: [
		{
			symbol: 'imaginary',
			parse: (token) => (token.kind === 'imaginary' ? { type: 'value', value: complex(0, token.value), start: token.start, end: token.end } : null)
		}
	]
}
