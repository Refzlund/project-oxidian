/*
	──────────────────────────────
	     Note maths: dates
	──────────────────────────────
	A date written `2026-12-24` inside a calculation is a date ([[Unit conversions]], time and dates):
	`2026-12-24 - 2026-12-01 =` is 23 days, `2026-12-08 + 3 weeks =` is 2026-12-29. The arithmetic is
	the value core's (`math/kinds/date.ts`, `math/arithmetic.ts`).

	→ KEY: this changes answers that were wrong: before, `2026-12-24 - 2026-12-01` read as 2026 - 12 - 24
	  - 2026 + … (Math Q10). A date alone is still text (`2026-12-08 =` asks for nothing, and
	  `**$d = 2026-12-24**` saves the text, `expression.ts` `looksLikeText`).
	→ NOTE: only the ISO form: `10/12/2026` is day-first in Denmark and month-first in the US, and the
	  file must mean the same on every device (decision 7).
*/

import { readDate } from '../../math/kinds/date'
import { dateValue } from '../../math/value'
import type { Notation } from './grammar'

/** `2026-12-24`, a real day, not followed by more digits. */
const datePattern = /\d{4}-\d{2}-\d{2}(?![\d.])/y

/**
 * The ISO date written exactly at `at` (`2026-12-24`, a real day): its serial and where it ends; null for none. The
 * LaTeX reader reads dates through this too (`latex/tokens.ts`), so `$2026-12-24 + 1$` is a date there as well.
 */
export function dateAt(text: string, at: number): { serial: number; end: number } | null {
	datePattern.lastIndex = at
	const match = datePattern.exec(text)
	const date = match && readDate(match[0])
	return date ? { serial: date.serial, end: datePattern.lastIndex } : null
}

/** ISO dates inside note maths. */
export const dates: Notation = {
	name: 'dates',
	readers: [
		{
			order: 150,
			read({ text }, at) {
				const date = dateAt(text, at)
				return date ? { kind: 'date', serial: date.serial, start: at, end: date.end } : null
			}
		}
	],
	prefix: [
		{
			symbol: 'date',
			parse: (token) => (token.kind === 'date' ? { type: 'value', value: dateValue(token.serial, 'date'), start: token.start, end: token.end } : null)
		}
	]
}
