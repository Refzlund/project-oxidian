/*
	──────────────────────────────
	   Typed input that isn't a formula
	──────────────────────────────
	What a cell holds when the input doesn't start with `=`: read like Google Sheets reads typing.
	`12` is a number, `12%` is 0.12 shown as a percent, `2026-12-10` is a date, `'12` is the text
	"12", and anything that reads as nothing else is text.

	→ KEY: the same reader turns text into numbers in arithmetic (`="50%" * 2` is 1), so typed
	  input and coerced text agree.
	→ NOTE: decimals are always `.` and grouping `,`, whatever the device's locale (see "One
	  formula language", point 7). Dates follow the rules in `dates.ts`.
	→ GOTCHA: this reader runs again on every load, so a reading added here changes cells saved long
	  ago. Fractions (`1 1/2`) and dates without a year (`10/12`) are therefore NOT read here: they stay
	  text, as they always were, and only what is typed from now on becomes a number or a date
	  (`typed-entry.ts`, when the typing is saved).
	→ NOTE: the currencies added with them (`25 kr`, `¥500`, `R$ 10`) ARE read here, so an old text
	  cell holding `25 kr` loads as the amount 25 kr. That is deliberate: such text almost always
	  meant that amount, and now sums and sorts as one (a label like `KR 250` is the rare exception).
	→ NOTE: `kr` and `kr.` read as Danish kroner (DKK), the owner's currency; Swedish and Norwegian
	  kroner are written with their codes (`SEK 100`, `NOK 100`) only once someone needs them.
*/

import type { CellValue, NumberFormat } from '../model'
import { parseDateTime } from './dates'

/** A typed input's value, plus the number format it implies (`12%` → percent), if any. */
export interface Literal {
	value: CellValue
	/** How the value should be shown when the cell has no format of its own. */
	format?: NumberFormat
}

const numberSource = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d*)?|\\.\\d+'
const numberPattern = new RegExp(`^([-+])?(${numberSource})(?:[eE]([-+]?\\d+))?$`)
const percentPattern = new RegExp(`^([-+])?(${numberSource})\\s*%$`)
/** Currency symbols and codes read in typed input (lower case for the letters), and the ISO code each one means. */
const currencies: Record<string, string> = {
	$: 'USD',
	'€': 'EUR',
	'£': 'GBP',
	'¥': 'JPY',
	'₹': 'INR',
	'₩': 'KRW',
	r$: 'BRL',
	kr: 'DKK',
	'kr.': 'DKK',
	dkk: 'DKK',
	chf: 'CHF'
}

/**
 * The currency symbols and codes typing reads, as a regular-expression alternation (match it without
 * regard to case). Paste uses it too, to see an amount past its currency (`1.250,50 kr`).
 */
// Longest first, so `R$` is tried before `$` and `kr.` before `kr`.
export const currencySource = Object.keys(currencies)
	.sort((a, b) => b.length - a.length)
	.map((key) => key.replace(/[$.]/g, '\\$&'))
	.join('|')
// (A symbol may touch the number, `$5`; a word needs no space either, `kr100`, as people type both.)
const currencyPattern = new RegExp(`^([-+])?(${currencySource})\\s*([-+])?(${numberSource})$`, 'i')
const currencyAfterPattern = new RegExp(`^([-+])?(${numberSource})\\s*(${currencySource})$`, 'i')

/** Symbols shown as typed (`kr 100.00`, not `DKK 100.00`): `Intl`'s narrow symbol for their currency. */
const narrowSymbols = new Set(['kr', 'kr.', '¥', '₹', '₩', 'r$'])

/**
 * Reads typed input like Google Sheets: blank, a leading `'` (forces text), TRUE/FALSE, numbers
 * (`1234.5`, `-3`, `1,234.5`, `1e3`), percents (`12%`), currency (`$5`, `€1,200`, `R$ 10`, `DKK 100`,
 * `100 kr`, `CHF 5`, `¥500`), dates (`2026-12-10`, `10/12/2026` day first), times (`13:45`) and date-times.
 * Everything else is text, fractions and dates without a year included (see the module note).
 */
export function parseLiteral(input: string | undefined): Literal {
	if (input === undefined || input === '') return { value: null }
	if (input.startsWith("'")) return { value: input.slice(1), format: { kind: 'text' } }
	const text = input.trim()
	if (text === '') return { value: input }

	const upper = text.toUpperCase()
	if (upper === 'TRUE' || upper === 'FALSE') return { value: upper === 'TRUE' }

	const number = numberPattern.exec(text)
	if (number) {
		const value = signed(number[1], readNumber(number[2])) * (number[3] === undefined ? 1 : 10 ** Number(number[3]))
		if (number[3] !== undefined) return { value, format: { kind: 'scientific' } }
		if (number[2].includes(',')) return { value, format: { kind: 'number', grouping: true, decimals: decimalsOf(number[2]) } }
		return { value }
	}

	const percent = percentPattern.exec(text)
	if (percent) {
		const value = signed(percent[1], readNumber(percent[2])) / 100
		return { value: roundNoise(value), format: { kind: 'percent', decimals: decimalsOf(percent[2]) } }
	}

	const currency = currencyPattern.exec(text)
	if (currency && !(currency[1] && currency[3])) return currencyLiteral(currency[1] ?? currency[3], currency[4], currency[2])
	const after = currencyAfterPattern.exec(text)
	if (after) return currencyLiteral(after[1], after[2], after[3])

	const date = parseDateTime(text)
	if (date) return { value: date.serial, format: { kind: date.kind } }

	return { value: input }
}

/**
 * A currency amount with the format of its currency: the ISO code the symbol or word means, that
 * currency's own decimals (2 for kroner, 0 for yen and won), and for a symbol (`kr`, `¥`) the narrow
 * symbol, so `100 kr` shows `kr 100.00` rather than `DKK 100.00` (`number-format.ts`).
 */
function currencyLiteral(sign: string | undefined, amount: string, symbol: string): Literal {
	const key = symbol.toLowerCase()
	const code = currencies[key]
	const format: NumberFormat = { kind: 'currency', currency: code, decimals: currencyDecimals(code) }
	if (narrowSymbols.has(key)) format.symbol = 'narrow'
	return { value: signed(sign, readNumber(amount)), format }
}

/** A currency's usual decimals (`Intl`'s minor units): 2 for most, 0 for JPY and KRW. */
function currencyDecimals(code: string): number {
	return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2
}

/** A number written with optional `,` grouping. */
const readNumber = (text: string) => Number(text.replace(/,/g, ''))

/** Applies a written sign; `-0` becomes 0. */
const signed = (sign: string | undefined, value: number) => (sign === '-' ? (value === 0 ? 0 : -value) : value)

/** How many digits follow the decimal point in a written number. */
function decimalsOf(text: string): number {
	const dot = text.indexOf('.')
	return dot === -1 ? 0 : text.length - dot - 1
}

/** Removes binary noise from a division by 100 (`7%` is 0.07, not 0.07000000000000001). */
const roundNoise = (value: number) => Number(value.toPrecision(15))
