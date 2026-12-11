/*
	──────────────────────────────
	   Dates, times and date-times
	──────────────────────────────
	A Sheets serial number (`engine/dates.ts`) plus which parts it means, so a note shows `2026-12-24`,
	`13:30` or `2026-12-24 13:30` as it was meant, while every number-reading place (a Sheets function,
	a chart, sort) reads the serial, as a dated cell already does.

	→ KEY: a date plus or minus days stays a date; a date minus a date is a plain number of days. Any
	  other arithmetic reads the dates as their serials, as Sheets does.
	→ NOTE: the written form is ISO (decision 7: the file means the same on every device). Cells show
	  dates in the device's own short form through their number format (`value-text.ts`).
*/

import { dateParts, parseDateTime } from '../../sheets/engine/dates'
import { dateValue, type DateValue } from '../value'

/** Two digits, zero-padded. */
const pad = (value: number): string => String(value).padStart(2, '0')

/** Milliseconds in a day, an hour and a minute. */
const msPerDay = 86_400_000
const msPerHour = 3_600_000
const msPerMinute = 60_000

/** A moment split into its day and its time of day. */
interface Moment {
	/** The whole-day serial. */
	day: number
	hour: number
	minute: number
	second: number
	/** Milliseconds past the second; always 0 when rounded to whole seconds. */
	ms: number
}

/**
 * A serial split into day and time from ONE rounded count of milliseconds, so a time that rounds up past a
 * second, or past midnight, carries into the second, or the day, instead of being written apart from it.
 * @param precise - round to the millisecond (the saved form); otherwise to the whole second
 */
function moment(serial: number, precise: boolean): Moment {
	const step = precise ? 1 : 1000
	const total = Math.round((serial * msPerDay) / step) * step
	const day = Math.floor(total / msPerDay)
	const time = total - day * msPerDay
	return {
		day,
		hour: Math.floor(time / msPerHour),
		minute: Math.floor((time % msPerHour) / msPerMinute),
		second: Math.floor((time % msPerMinute) / 1000),
		ms: time % 1000
	}
}

/** The date part of a whole-day serial as `2026-12-24`. */
function isoDate(day: number): string {
	const { year, month, day: date } = dateParts(day)
	return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(date)}`
}

/** The time part as `13:30`, with seconds when there are any (`13:30:15`) and milliseconds when there are any (`13:30:15.250`). */
function isoTime(at: Moment): string {
	const base = `${pad(at.hour)}:${pad(at.minute)}`
	if (at.ms !== 0) return `${base}:${pad(at.second)}.${String(at.ms).padStart(3, '0')}`
	return at.second === 0 ? base : `${base}:${pad(at.second)}`
}

/**
 * The text of a date value: `2026-12-24`, `13:30` or `2026-12-24 13:30`.
 * @param precise - keep milliseconds (the exact, saved form, which reads back to within a millisecond; a
 *   value from NOW may differ in the float's last bits); shown forms are rounded to the second
 */
export function dateText(value: DateValue, precise = false): string {
	const at = moment(value.serial, precise)
	if (value.part === 'date') return isoDate(Math.floor(value.serial))
	if (value.part === 'time') return isoTime(at)
	return `${isoDate(at.day)} ${isoTime(at)}`
}

/** The shapes `dateText` writes, and only those, so `10/12/2026` or `Dec 10` never read back as a saved date. */
const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/
const isoTimePattern = /^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/
const isoDateTimePattern = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/

/** `2026-12-24`, `13:30` or `2026-12-24 13:30` back as a date value; null for anything else (a duration, `25:00`, included). */
export function readDate(text: string): DateValue | null {
	const trimmed = text.trim()
	const part = isoDatePattern.test(trimmed) ? 'date' : isoTimePattern.test(trimmed) ? 'time' : isoDateTimePattern.test(trimmed) ? 'datetime' : null
	if (!part) return null
	const parsed = parseDateTime(trimmed)
	return parsed && parsed.kind === part ? dateValue(parsed.serial, part) : null
}

/** Whether two date values are the same moment, meant the same way. */
export function dateEquals(a: DateValue, b: DateValue): boolean {
	return a.serial === b.serial && a.part === b.part
}

/** The operators date arithmetic does. */
export type DateOperator = '+' | '-' | '*' | '/' | '^' | '%'

/**
 * One operator on a date and a number (or two dates): date ± days is a date, date − date is days,
 * anything else is worked out on the serials and is a plain number.
 * @returns the answer, or null when it is plain arithmetic on the serials (the caller does it, with its
 *   own division-by-zero and overflow rules)
 */
export function dateOperate(op: DateOperator, a: DateValue | number, b: DateValue | number): DateValue | number | null {
	if (typeof a !== 'number' && typeof b !== 'number') return op === '-' ? a.serial - b.serial : null
	if (op === '+' && typeof a === 'number' && typeof b !== 'number') return shifted(b, a)
	if ((op === '+' || op === '-') && typeof a !== 'number' && typeof b === 'number') return shifted(a, op === '+' ? b : -b)
	return null
}

/**
 * A date moved by some days. A whole date moved by part of a day becomes a date-time, and a time moved past
 * its own day becomes one too, so the days it gained are shown and saved rather than lost.
 */
function shifted(date: DateValue, days: number): DateValue {
	const serial = date.serial + days
	const leavesDay = date.part === 'time' && (serial < 0 || serial >= 1)
	const part = (date.part === 'date' && !Number.isInteger(serial)) || leavesDay ? 'datetime' : date.part
	return dateValue(serial, part)
}
