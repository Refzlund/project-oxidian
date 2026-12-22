/*
	──────────────────────────────
	   Rich values in exported files
	──────────────────────────────
	How a rich value goes into an xlsx cell and a csv field (design §2, "Export"). Excel and other
	readers know numbers, text and number formats only, so each kind becomes the nearest of those:

	| kind                             | xlsx                                      | raw csv            |
	|----------------------------------|-------------------------------------------|--------------------|
	| exact                            | a number, shown `# ?/?`; text past 15 digits | its number, or text past 15 digits |
	| complex                          | text, `3+4i` (Excel's IM functions read it) | `3+4i`           |
	| quantity                         | its amount, shown `General" km"`          | its amount         |
	| date                             | its serial, in a date format              | its serial         |
	| expression, solutions, interval  | text                                      | its exact text     |

	→ NOTE: ∞, a plain number (±Infinity), goes out as the text "∞" in both (`withInfinityAsText`).
	→ NOTE: a cell's own number format wins over the kind's automatic one (an exact value in a
	  `0.00` cell goes out as a number in `0.00`).
*/

import type { CellValue, NumberFormat } from '../sheets/model'
import { formatCellValue } from '../sheets/number-format'
import { isInfinite } from './infinity'
import { exactToNumber } from './kinds/exact'
import { unitSuffix } from './kinds/quantity'
import { exactText } from './value-text'
import type { Exact, Rich } from './value'

/** How many digits a float keeps exactly; an exact value with more goes out as text, so no digit is lost. */
const floatDigits = 15

/** The largest fraction denominator Excel's `?/?` codes are given room for. */
const maxDenominatorDigits = 3

/** A rich value as an xlsx cell: a number with the format to show it in, or text. */
export type XlsxForm = { kind: 'number'; number: number; format: NumberFormat | undefined } | { kind: 'text'; text: string }

/** Whether a format is the cell's automatic one (none, or one with no `kind`, which means nothing), which a kind may replace with its own. */
const isAutomatic = (format: NumberFormat | undefined): boolean => !format?.kind || format.kind === 'automatic'

/** Whether an exact value has more digits than a float keeps. */
const tooLongForFloat = (value: Exact): boolean => value.num.toString().replace('-', '').length > floatDigits || value.den.toString().length > floatDigits

/**
 * A rich value as it goes into an xlsx cell.
 * @param format - the cell's own number format, if any
 */
export function xlsxForm(value: Rich, format: NumberFormat | undefined): XlsxForm {
	switch (value.kind) {
		case 'exact': {
			if (tooLongForFloat(value)) return { kind: 'text', text: exactText(value) }
			const fraction = value.den !== 1n && isAutomatic(format)
			return { kind: 'number', number: exactToNumber(value), format: fraction ? fractionFormat(value) : format }
		}
		case 'quantity': {
			const shown = value.unit !== '' && isAutomatic(format)
			// (`General`, not `0.###`, which shows 5 as "5.".)
			return { kind: 'number', number: value.value, format: shown ? { kind: 'custom', code: `General"${unitSuffix(value.unit).replace(/"/g, '')}"` } : format }
		}
		case 'date':
			return { kind: 'number', number: value.serial, format: isAutomatic(format) ? { kind: value.part } : format }
		default:
			return { kind: 'text', text: exactText(value) }
	}
}

/** Excel's fraction code with room for a fraction's denominator (`# ?/?`, `# ??/??`…), so `1/12` isn't shown as `1/9`. */
function fractionFormat(value: Exact): NumberFormat {
	const room = '?'.repeat(Math.min(value.den.toString().length, maxDenominatorDigits))
	return { kind: 'custom', code: `# ${room}/${room}` }
}

/**
 * A rich value in a raw csv (numbers written plainly, for another program to read): the plain number where
 * there is one (an exact value's float, a quantity's amount, a date's serial), else the exact text.
 */
export function csvRaw(value: Rich): string {
	const form = xlsxForm(value, undefined)
	return form.kind === 'number' ? formatCellValue(form.number, undefined, 'en-US') : form.text
}

/**
 * A cell's value with ∞ (a LIMIT's answer, rule 22) as the text Sheets answers, "∞" or "-∞": no file format has
 * a number for it (an xlsx `<v>Infinity</v>` doesn't open, and a number format writes `#NUM!`). Any other value
 * as it is.
 */
export function withInfinityAsText(value: CellValue): CellValue {
	if (!isInfinite(value)) return value
	return value > 0 ? '∞' : '-∞'
}
