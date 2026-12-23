/*
	──────────────────────────────
	       Showing cell values
	──────────────────────────────
	Turns a calculated value into the text a cell shows, following its number format and the
	device's language for separators, as Google Sheets does. Dates and times are Sheets serials:
	days since 1899-12-30, the time of day as the fraction.

	→ KEY: serials are wall-clock time with no time zone. `serialToDate` returns a Date whose UTC
	  fields are that wall clock, and `dateToSerial` reads a Date's UTC fields; every date shown
	  here is formatted in UTC, so a device's zone never shifts a date by a day.
	→ NOTE: `Intl` formatters are cached by locale and options; building one per visible cell on
	  every scroll would be the grid's most expensive step.
	→ NOTE: a `custom` format is an Excel code (`format-code.ts`). Its `.` and `,` mean decimal point
	  and grouping, as in Excel's codes, but what shows is the locale's marks and month names, as for
	  the other kinds, unless the code names its own language (`[$kr.-414]`, `format-code-locale.ts`); only TEXT, whose result is data, always writes English (`formatWithCode`).
*/

import { isRich } from '../math/value'
import { cellDisplay } from '../math/value-text'
import { applyFormatCode, formatCodeShows, parseFormatCode, type FormatMarks } from './format-code'
import { codeLanguage } from './format-code-locale'
import { isCellError, type CellError, type CellValue, type ColorName, type NumberFormat } from './model'
import { oneCell, plainText } from './one-cell'

/** Midnight of 1899-12-30 (UTC), Sheets' day 0. */
const sheetsEpoch = Date.UTC(1899, 11, 30)
const msPerDay = 86_400_000
const secondsPerDay = 86_400

/** How many significant digits "automatic" shows, as Sheets does. */
const automaticDigits = 10

/** At or beyond this size, and below `tinyLimit`, "automatic" switches to scientific notation. */
const hugeLimit = 1e15
const tinyLimit = 1e-9

/** The language used when none is given and the device doesn't say: `navigator.language`, else `en-US`. */
export function deviceLocale(): string {
	const language = typeof navigator === 'undefined' ? undefined : navigator.language
	return typeof language === 'string' && language ? language : 'en-US'
}

/**
 * The text a cell shows for a value.
 *
 * - `null` → `''`; an error → its code (`#DIV/0!`); booleans → `TRUE`/`FALSE`; text → itself.
 * - Numbers follow `format` (automatic when absent): automatic shows up to 10 significant digits with
 *   no float noise (`0.1 + 0.2` → `0.3`), whole numbers in full below 10^15, and scientific beyond;
 *   number and percent default to 2 decimals with thousands grouped; currency uses the ISO code's own
 *   decimals; dates and times use the locale's short forms; a duration is `26:15:00`. A number beyond what
 *   can be a date, a time or a duration shows as automatic.
 *
 * @param locale - A BCP 47 tag for separators and date order (`da-DK` gives `1.234,50`). Default: the
 *   device's language. An invalid tag falls back to `en-US`.
 * @example formatCellValue(1234.5, { kind: 'number' }, 'da-DK') // '1.234,50'
 */
export function formatCellValue(value: CellValue, format: NumberFormat | undefined, locale: string = deviceLocale()): string {
	return formatCellDisplay(value, format, locale).text
}

/** What a cell shows: its text, and the colour a custom format's `[Red]`-style tag gives it (a theme name or `#rrggbb`). */
export interface CellDisplay {
	text: string
	color?: ColorName
}

/**
 * The text a cell shows for a value, as `formatCellValue` describes, and its colour: a `custom` format
 * shows numbers and text by its Excel code (with the colour its section names); a code that doesn't
 * parse shows the value as automatic, so a cell never fails to show. Nor does an error in the formatting stop
 * whatever shows the cell (the grid, the note's values, a chart, an export): it shows the plain value (`one-cell.ts`).
 *
 * @param locale - As for `formatCellValue`.
 * @example formatCellDisplay(-5, { kind: 'custom', code: '0.0;[Red]-0.0' }, 'en-US') // { text: '-5.0', color: 'red' }
 */
export function formatCellDisplay(value: CellValue, format: NumberFormat | undefined, locale: string = deviceLocale()): CellDisplay {
	if (isRich(value)) return cellDisplay(value, format, locale)
	if (value === null) return { text: '' }
	if (isCellError(value)) return { text: value.error }
	if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE' }
	// ∞ is a value everywhere (rule 22 of "One maths language"): a cell shows it as a note does, whatever its
	// format. Only a number that is no number at all (NaN) shows #NUM!.
	if (value === Number.POSITIVE_INFINITY || value === Number.NEGATIVE_INFINITY) return { text: value > 0 ? '∞' : '-∞' }
	if (typeof value === 'number' && Number.isNaN(value)) return { text: '#NUM!' }
	return oneCell('a value in its format', () => formatted(value, format, locale), () => ({ text: plainText(value) }))
}

/** A finite number or a text in a format (`formatCellDisplay`). */
function formatted(value: number | string, format: NumberFormat | undefined, locale: string): CellDisplay {
	if (format?.kind === 'custom' && typeof format.code === 'string') {
		const code = parseFormatCode(format.code)
		// A language tag in the code (`[$kr.-414]`) sets its marks and names, whatever Obsidian's language is.
		if (code.ok) return applyFormatCode(code.code, value, localeMarks(validLocale(codeLanguage(format.code) ?? locale), 'typographic'))
	}
	if (typeof value === 'string') return { text: value }
	return { text: formatNumber(value, format, locale) }
}

/**
 * Whether a format shows numbers as dates or times of day: the date, date-time and time kinds, and a
 * custom code whose first section is one (`yyyy-mm-dd`, `h:mm`; Excel files bring their dates in as
 * such codes). Elapsed time (`[h]:mm`) and durations are amounts, not dates.
 */
export function showsDateOrTime(format: NumberFormat | undefined): boolean {
	if (format?.kind === 'custom') {
		const shows = typeof format.code === 'string' ? formatCodeShows(format.code) : null
		return shows === 'date' || shows === 'time'
	}
	return format?.kind === 'date' || format?.kind === 'datetime' || format?.kind === 'time'
}

/**
 * A value formatted with an Excel code as TEXT returns it: English marks and names, plain spaces, and
 * letters that aren't codes shown as typed (`0 kg`). An error for a code that can't be read.
 *
 * @example formatWithCode(1234.5, '#,##0.00') // '1,234.50'
 */
export function formatWithCode(value: number | string, code: string): string | CellError {
	const parsed = parseFormatCode(code, true)
	if (!parsed.ok) return { error: '#VALUE!', message: `TEXT can't read the format "${code}": ${parsed.error}` }
	return applyFormatCode(parsed.code, value, localeMarks('en-US', 'plain')).text
}

/** A finite number in one of the fixed kinds. */
function formatNumber(value: number, format: NumberFormat | undefined, locale: string): string {
	const tag = validLocale(locale)
	// -0 shows as 0, as in Sheets.
	const n = value === 0 ? 0 : value
	switch (format?.kind) {
		case 'number':
			return numberFormatter(tag, fixedDigits(format.decimals, 2, format.grouping)).format(n)
		case 'percent':
			return numberFormatter(tag, { style: 'percent', ...fixedDigits(format.decimals, 2, format.grouping) }).format(n)
		case 'currency':
			return currency(n, format, tag)
		case 'scientific':
			return scientific(n, clampDecimals(format.decimals ?? 2), false, tag)
		case 'date':
			return calendar(n, { year: 'numeric', month: 'numeric', day: 'numeric' }, tag)
		case 'time':
			return calendar(n, { hour: 'numeric', minute: '2-digit', second: '2-digit' }, tag)
		case 'datetime':
			return calendar(n, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }, tag)
		case 'duration':
			return duration(n) ?? automatic(n, tag)
		default:
			// `automatic`, `text` (a number typed before the cell was set to text) and kinds from newer versions.
			return automatic(n, tag)
	}
}

/**
 * A serial as a date, a time or both.
 * → GOTCHA: a date calculated with (`=A1*86400`) can lie beyond the last one there is (100 million days from 1970, either
 *   way). `Intl` throws for it, and that one cell kept the whole note from being written (0.9.6): it shows as automatic.
 */
function calendar(serial: number, parts: Intl.DateTimeFormatOptions, locale: string): string {
	const date = serialToDate(roundToSecond(serial))
	return Number.isNaN(date.getTime()) ? automatic(serial, locale) : dateFormatter(locale, parts).format(date)
}

/**
 * A Sheets serial (days since 1899-12-30, fraction = time of day) as a Date whose UTC fields are that
 * wall-clock time. Rounded to the millisecond. An invalid Date beyond what a Date can hold.
 */
export function serialToDate(serial: number): Date {
	return new Date(sheetsEpoch + Math.round(serial * msPerDay))
}

/** A Date's UTC fields as a Sheets serial: the inverse of `serialToDate`. Use `new Date(Date.UTC(…))` for a wall-clock date. */
export function dateToSerial(date: Date): number {
	return (date.getTime() - sheetsEpoch) / msPerDay
}

/**
 * What the edit box (and the formula bar) shows for a cell: what was typed, formulas and named cells
 * included, exactly as typed. A cell with no input (a value spilled from another cell's formula) shows
 * its value, written so it can be typed back: automatic, with `.` as the decimal mark and no grouping.
 *
 * @param input - The cell's stored `input`, if any.
 */
export function editText(value: CellValue, input: string | undefined): string {
	if (input !== undefined && input !== '') return input
	return formatCellValue(value, undefined, 'en-US')
}

/** Whether a value lines up to the right in a cell by default: numbers (dates and times included) do, as in Sheets; text, booleans and errors don't. */
export function isNumericLike(value: CellValue): boolean {
	return typeof value === 'number'
}

/** Automatic: whole numbers in full, others to 10 significant digits, very large or small ones scientific. Never grouped. */
function automatic(value: number, locale: string): string {
	const size = Math.abs(value)
	if (size !== 0 && (size >= hugeLimit || size < tinyLimit)) return scientific(value, 5, true, locale)
	if (Number.isInteger(value)) return numberFormatter(locale, { maximumFractionDigits: 0, useGrouping: false }).format(value)
	return numberFormatter(locale, { maximumSignificantDigits: automaticDigits, useGrouping: false }).format(value)
}

/**
 * Scientific notation as Sheets writes it: `1.23E+04`, with the locale's decimal mark.
 *
 * @param trim - Drop trailing zeros of the mantissa (automatic's `1E+15`), instead of always showing `decimals`.
 */
function scientific(value: number, decimals: number, trim: boolean, locale: string): string {
	const [mantissa, exponent] = value.toExponential(decimals).split('e')
	const digits = trim ? mantissa.replace(/\.?0+$/, '') : mantissa
	const power = Number(exponent)
	const sign = power < 0 ? '-' : '+'
	return `${digits.replace('.', decimalMark(locale))}E${sign}${String(Math.abs(power)).padStart(2, '0')}`
}

/**
 * Currency in the format's ISO code (USD when absent). A code `Intl` doesn't take is written after the
 * number instead. `symbol: 'narrow'` (a currency typed as `kr` or `¥`) shows the narrow symbol, where the
 * locale puts it: `kr 100.00` in en-US, `100,00 kr.` in da-DK.
 */
function currency(value: number, format: NumberFormat, locale: string): string {
	// (A note may hold any JSON here, written by hand or by another program: what isn't text is no code.)
	const code = typeof format.currency === 'string' ? format.currency.toUpperCase() : 'USD'
	const digits = format.decimals === undefined ? {} : fixedDigits(format.decimals, 2, format.grouping)
	const grouping = format.grouping === undefined ? {} : { useGrouping: grouped(format.grouping) }
	const display: Intl.NumberFormatOptions = format.symbol === 'narrow' ? { currencyDisplay: 'narrowSymbol' } : {}
	if (!/^[A-Z]{3}$/.test(code)) return `${numberFormatter(locale, fixedDigits(format.decimals, 2, format.grouping)).format(value)} ${code}`
	return numberFormatter(locale, { style: 'currency', currency: code, ...display, ...grouping, ...digits }).format(value)
}

/**
 * A duration as hours (not wrapped at 24), minutes and seconds: `26:15:00`, `-0:30:00`. Null past 2^53 seconds, where
 * no exact second is left to show.
 */
function duration(days: number): string | null {
	const total = Math.round(Math.abs(days) * secondsPerDay)
	if (!Number.isSafeInteger(total)) return null
	const hours = Math.floor(total / 3600)
	const minutes = Math.floor((total % 3600) / 60)
	const seconds = total % 60
	const sign = days < 0 && total > 0 ? '-' : ''
	return `${sign}${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

/** A serial rounded to the whole second, so 14:59:59.9997 shows as 15:00:00 rather than 14:59:59. */
function roundToSecond(serial: number): number {
	return Math.round(serial * secondsPerDay) / secondsPerDay
}

/** Fixed decimals for `Intl.NumberFormat`. */
function fixedDigits(decimals: number | undefined, fallback: number, grouping: boolean | undefined): Intl.NumberFormatOptions {
	const digits = clampDecimals(decimals ?? fallback)
	return { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: grouped(grouping) }
}

/** Whether thousands are grouped: unless a format says `false` (a note may hold any JSON there, and `Intl` throws for most of it). */
const grouped = (grouping: unknown): boolean => grouping !== false

/** Decimals kept to what `Intl` and `toExponential` both take. */
function clampDecimals(decimals: number): number {
	return Number.isFinite(decimals) ? Math.min(20, Math.max(0, Math.round(decimals))) : 2
}

const marksByLocale = new Map<string, FormatMarks>()

/** The marks a locale writes in a custom format, cached: its decimal and group marks, month and day names, and General. */
function localeMarks(locale: string, spaces: FormatMarks['spaces']): FormatMarks {
	const key = `${locale}|${spaces}`
	let marks = marksByLocale.get(key)
	if (marks) return marks
	const parts = numberFormatter(locale, { useGrouping: true }).formatToParts(12345.5)
	const names = (options: Intl.DateTimeFormatOptions, dates: number[]) => dates.map((ms) => dateFormatter(locale, options).format(new Date(ms)))
	marks = {
		decimal: parts.find((part) => part.type === 'decimal')?.value ?? '.',
		group: parts.find((part) => part.type === 'group')?.value ?? ',',
		months: names({ month: 'long' }, Array.from({ length: 12 }, (_, i) => Date.UTC(2023, i, 1))),
		// 2023-01-01 was a Sunday.
		days: names({ weekday: 'long' }, Array.from({ length: 7 }, (_, i) => Date.UTC(2023, 0, 1 + i))),
		general: (n) => automatic(n, locale),
		spaces
	}
	marksByLocale.set(key, marks)
	return marks
}

/** The locale's decimal mark (`.` or `,`). */
function decimalMark(locale: string): string {
	return numberFormatter(locale, {}).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.'
}

/**
 * Whether a language writes decimals with a comma (`1,5`): Danish, German, French … An invalid tag
 * writes like en-US.
 */
export function writesDecimalComma(locale: string = deviceLocale()): boolean {
	return decimalMark(validLocale(locale)) === ','
}

/** A locale tag `Intl` accepts: the given one when valid, else `en-US`. */
function validLocale(locale: string): string {
	try {
		return Intl.getCanonicalLocales(locale)[0] ?? 'en-US'
	} catch (error) {
		// An invalid tag (`en_US`, a typo in a setting) is a RangeError; showing numbers beats failing.
		if (error instanceof RangeError) return 'en-US'
		throw error
	}
}

const numberFormatters = new Map<string, Intl.NumberFormat>()
const dateFormatters = new Map<string, Intl.DateTimeFormat>()

/** A cached `Intl.NumberFormat`. */
function numberFormatter(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
	const key = `${locale}|${JSON.stringify(options)}`
	let formatter = numberFormatters.get(key)
	if (!formatter) numberFormatters.set(key, (formatter = new Intl.NumberFormat(locale, options)))
	return formatter
}

/** A cached `Intl.DateTimeFormat`, always in UTC (see the module note). */
function dateFormatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
	const key = `${locale}|${JSON.stringify(options)}`
	let formatter = dateFormatters.get(key)
	if (!formatter) dateFormatters.set(key, (formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' })))
	return formatter
}
