/*
	──────────────────────────────
	   Numbers with a decimal comma
	──────────────────────────────
	Reading `1.234,5`, `12,5 %` and `−2,5` the way Danish, German, French, Swedish and Norwegian write
	them, by rewriting them into what typing reads (`1,234.5`). Shared by the CSV import of a
	decimal-comma file and by paste, which asks whether pasted lines are values.
*/

import { parseLiteral } from './engine/literal'

/**
 * A number written with a decimal comma (group 4) and its thousands grouped by `.`, a space, a
 * no-break space or a narrow no-break space, the same one throughout (group 3), as Danish, German,
 * French, Swedish and Norwegian write them. Its sign may be the minus sign U+2212.
 */
const commaNumber = /^([-+\u2212]?)(\d{1,3}(?:([. \u00a0\u202f])\d{3})(?:\3\d{3})*|\d+)(?:,(\d+))?(\s*%)?$/

/** A time written with dots (`13.45.30`), maybe after a date and a comma (`10.12.2026, 13.45.00`), as Danish and Norwegian do. */
const dottedTime = /^(?:(.+?),?\s+)?(\d{1,2})[.:](\d{2})(?:[.:](\d{2}))?$/

/**
 * A field from a decimal-comma file as typing reads it (`1.234,5` → `1,234.5`, `−2,5` → `-2.5`,
 * `10.12.2026, 13.45.00` → `10.12.2026 13:45:00`), or the field unchanged when that wouldn't read as a
 * number, a percent or a date-time. A time on its own needs its seconds (`13.45.00`): `13.45` stays
 * as written.
 */
export function withDecimalPoint(field: string): string {
	const trimmed = field.trim()
	let candidate: string | null = null
	const number = commaNumber.exec(trimmed)
	if (number && (number[4] !== undefined || number[3] !== undefined)) {
		const sign = number[1] === '\u2212' ? '-' : number[1]
		const whole = number[3] === undefined ? number[2] : number[2].split(number[3]).join(',')
		candidate = `${sign}${whole}${number[4] === undefined ? '' : `.${number[4]}`}${number[5] ?? ''}`
	} else {
		const time = dottedTime.exec(trimmed)
		if (time && parseLiteral(trimmed).value === trimmed) candidate = `${time[1] ? `${time[1]} ` : ''}${time[2]}:${time[3]}${time[4] ? `:${time[4]}` : ''}`
	}
	return candidate !== null && typeof parseLiteral(candidate).value === 'number' ? candidate : field
}
