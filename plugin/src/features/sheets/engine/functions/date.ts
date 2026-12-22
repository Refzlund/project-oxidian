/*
	──────────────────────────────
	   Date and time functions
	──────────────────────────────
	Dates are serial numbers (see `dates.ts`); text arguments that read as dates work too
	(`YEAR("2026-12-10")`). TODAY and NOW read the clock and recalculate with outside values.
*/

import { formatDate, formatProblem } from '../../../../shared/date-format'
import { isCellError } from '../../model'
import type { EvalContext } from '../evaluate'
import { dateParts, dateSerial, daysInMonth, parseDateTime, serialFromLocal, timeParts, weekdayIndex } from '../dates'
import { err, rangeNumber, toMatrix, toNumber, toText, type Scalar, type Value } from '../values'
import { failed, lifted, numberArg, numeric } from './arguments'
import { define, type FunctionDefinition } from './definition'

/** `#NUM!` for a serial before 1899-12-30. */
const beforeEpoch = (name: string, serial: number) => err('#NUM!', `Function ${name} parameter 1 value ${serial} is out of range.`)

/** A per-cell function of one date serial (negative serials are `#NUM!`). */
const ofDate = (name: string, fn: (serial: number) => Scalar) => numeric(name, (serial) => (serial < 0 ? beforeEpoch(name, serial) : fn(serial)))

/** The first day of the week for WEEKDAY/WEEKNUM types (0 = Sunday), by type number. */
const weekStarts: Record<number, number> = { 1: 0, 2: 1, 11: 1, 12: 2, 13: 3, 14: 4, 15: 5, 16: 6, 17: 0 }

/** DATE: a serial from year, month and day; months and days roll over; years 0–1899 mean 1900–3799. */
function date(year: number, month: number, day: number): Scalar {
	let y = Math.trunc(year)
	if (y < 0 || y >= 10_000) return err('#NUM!', `Function DATE parameter 1 value is ${y}. It should be between 0 and 9999.`)
	if (y < 1900) y += 1900
	const serial = dateSerial(y, Math.trunc(month), Math.trunc(day))
	return serial < 0 ? err('#NUM!', `DATE evaluates to an out of range value ${serial}. It should be greater than or equal to 0.`) : serial
}

/** A date moved by whole months, its day clamped to the target month's length (EDATE). */
function addMonths(serial: number, months: number, endOfMonth: boolean): number {
	const { year, month, day } = dateParts(serial)
	const total = year * 12 + (month - 1) + Math.trunc(months)
	const targetYear = Math.floor(total / 12)
	const targetMonth = total - targetYear * 12 + 1
	const length = daysInMonth(targetYear, targetMonth)
	return dateSerial(targetYear, targetMonth, endOfMonth ? length : Math.min(day, length))
}

/** WEEKNUM: the week of the year, weeks starting on the type's day, or ISO weeks for type 21. */
function weekNumber(serial: number, type: number): Scalar {
	const day = Math.floor(serial)
	if (type === 21) {
		const isoWeekday = ((weekdayIndex(day) + 6) % 7) + 1
		const thursday = day - isoWeekday + 4
		const { year } = dateParts(thursday)
		return Math.floor((thursday - dateSerial(year, 1, 1)) / 7) + 1
	}
	const start = weekStarts[type]
	if (start === undefined || type === 3) return err('#NUM!', `Function WEEKNUM parameter 2 value ${type} is not a valid type.`)
	const { year } = dateParts(day)
	const firstDay = dateSerial(year, 1, 1)
	const offset = (weekdayIndex(firstDay) - start + 7) % 7
	return Math.floor((day - firstDay + offset) / 7) + 1
}

/** DATEDIF: the whole days, months or years between two dates, in one of Sheets' units. */
function dateDifference([startValue, endValue, unitValue]: Scalar[]): Scalar {
	const startNumber = toNumber(startValue, 'DATEDIF', 1)
	if (isCellError(startNumber)) return startNumber
	const endNumber = toNumber(endValue, 'DATEDIF', 2)
	if (isCellError(endNumber)) return endNumber
	const unit = toText(unitValue)
	if (isCellError(unit)) return unit
	if (startNumber > endNumber) return err('#NUM!', 'Function DATEDIF parameter 1 should be on or before Function DATEDIF parameter 2.')

	const start = Math.floor(startNumber)
	const end = Math.floor(endNumber)
	const a = dateParts(start)
	const b = dateParts(end)
	let months = (b.year - a.year) * 12 + (b.month - a.month)
	if (b.day < a.day) months--
	switch (unit.toUpperCase()) {
		case 'D':
			return end - start
		case 'M':
			return months
		case 'Y':
			return Math.floor(months / 12)
		case 'YM':
			return months % 12
		case 'MD': {
			if (b.day >= a.day) return b.day - a.day
			const previous = b.month === 1 ? { year: b.year - 1, month: 12 } : { year: b.year, month: b.month - 1 }
			return daysInMonth(previous.year, previous.month) - a.day + b.day
		}
		case 'YD': {
			let anniversary = dateSerial(b.year, a.month, a.day)
			if (anniversary > end) anniversary = dateSerial(b.year - 1, a.month, a.day)
			return end - anniversary
		}
		default:
			return err('#NUM!', `Function DATEDIF parameter 3 value is ${unit}. It should be one of: Y, M, D, MD, YM, YD.`)
	}
}

/** NETWORKDAYS: the weekdays (Monday–Friday) from start to end inclusive, minus holidays; negative when end is first. */
function networkDays(args: Value[]): Value {
	const start = numberArg(args, 0, 0, 'NETWORKDAYS')
	const end = numberArg(args, 1, 0, 'NETWORKDAYS')
	if (failed(start)) return start
	if (failed(end)) return end
	const holidays = new Set<number>()
	if (args.length > 2) {
		for (const row of toMatrix(args[2])) {
			for (const value of row) {
				if (isCellError(value)) return value
				const day = rangeNumber(value)
				if (day !== null) holidays.add(Math.floor(day))
				else if (typeof value === 'string') {
					const parsed = parseDateTime(value)
					if (parsed) holidays.add(Math.floor(parsed.serial))
				}
			}
		}
	}
	const from = Math.floor(Math.min(start, end))
	const to = Math.floor(Math.max(start, end))
	let total = 0
	for (let day = from; day <= to; day++) {
		const weekday = weekdayIndex(day)
		if (weekday !== 0 && weekday !== 6 && !holidays.has(day)) total++
	}
	return start > end ? -total : total
}

/**
 * TODAY and NOW: the clock's serial, or with a format the moment written in it. (With one the two are the same:
 * `TODAY("HH:mm")` means the time now, not midnight.)
 * @param serial - the serial the function gives without a format, from the moment's own
 */
const clock =
	(name: string, serial: (moment: number) => number) =>
	(args: Value[], ctx: EvalContext): Value => {
		const now = ctx.now()
		if (!args.length) return serial(serialFromLocal(now))
		return lifted(([value]) => {
			const format = toText(value)
			if (isCellError(format)) return format
			// (An empty format, as while `TODAY("")` is being typed, is none.)
			if (!format.trim()) return serial(serialFromLocal(now))
			const problem = formatProblem(format)
			return problem ? err('#VALUE!', `${name} can’t read the format "${format}". ${problem}`) : formatDate(now, format)
		})(args, ctx)
	}

/** How a format is written, said in the help of the functions that take one. */
const formatHelp = 'or with a format, as text: "DD-MM-YYYY", "D MMMM YYYY". (TEXT takes "dd-mm-yyyy".)'

/** The date and time functions. */
export const dateFunctions: FunctionDefinition[] = [
	define('Date', 'DATE(year, month, day)', 'Returns the date of a year, month and day.', numeric('DATE', date)),
	define('Date', 'TIME(hour, minute, second)', 'Returns the time of day of an hour, minute and second, as a fraction of a day.', numeric('TIME', (hour, minute, second) => {
		const seconds = Math.trunc(hour) * 3600 + Math.trunc(minute) * 60 + Math.trunc(second)
		if (seconds < 0) return err('#NUM!', 'TIME evaluates to an out of range value. It should be positive or zero.')
		return (seconds % 86_400) / 86_400
	})),
	define('Date', 'TODAY([format])', `Returns today's date, ${formatHelp}`, clock('TODAY', Math.floor), { volatile: true }),
	define('Date', 'NOW([format])', `Returns the current date and time, ${formatHelp}`, clock('NOW', (moment) => moment), { volatile: true }),
	define('Date', 'YEAR(date)', 'Returns the year of a date.', ofDate('YEAR', (serial) => dateParts(serial).year)),
	define('Date', 'MONTH(date)', 'Returns the month of a date, 1 to 12.', ofDate('MONTH', (serial) => dateParts(serial).month)),
	define('Date', 'DAY(date)', 'Returns the day of the month of a date.', ofDate('DAY', (serial) => dateParts(serial).day)),
	define('Date', 'HOUR(time)', 'Returns the hour of a time, 0 to 23.', ofDate('HOUR', (serial) => timeParts(serial).hour)),
	define('Date', 'MINUTE(time)', 'Returns the minute of a time, 0 to 59.', ofDate('MINUTE', (serial) => timeParts(serial).minute)),
	define('Date', 'SECOND(time)', 'Returns the second of a time, 0 to 59.', ofDate('SECOND', (serial) => timeParts(serial).second)),
	define('Date', 'WEEKDAY(date, [type])', 'Returns the day of the week of a date as a number (type 1: Sunday is 1).', numeric('WEEKDAY', (serial, type = 1) => {
		if (serial < 0) return beforeEpoch('WEEKDAY', serial)
		const weekday = weekdayIndex(serial)
		if (type === 3) return (weekday + 6) % 7
		const start = weekStarts[type]
		if (start === undefined) return err('#NUM!', `Function WEEKDAY parameter 2 value ${type} is not a valid type.`)
		return ((weekday - start + 7) % 7) + 1
	})),
	define('Date', 'WEEKNUM(date, [type])', 'Returns the week number of a date in its year (type 21: ISO weeks).', numeric('WEEKNUM', (serial, type = 1) =>
		serial < 0 ? beforeEpoch('WEEKNUM', serial) : weekNumber(serial, type)
	)),
	define('Date', 'EDATE(start_date, months)', 'Returns the date a number of months before or after a date.', numeric('EDATE', (serial, months) =>
		serial < 0 ? beforeEpoch('EDATE', serial) : addMonths(serial, months, false)
	)),
	define('Date', 'EOMONTH(start_date, months)', 'Returns the last day of the month a number of months before or after a date.', numeric('EOMONTH', (serial, months) =>
		serial < 0 ? beforeEpoch('EOMONTH', serial) : addMonths(serial, months, true)
	)),
	define('Date', 'DATEDIF(start_date, end_date, unit)', 'Returns the whole days ("D"), months ("M") or years ("Y") between two dates; also "MD", "YM" and "YD".', lifted(dateDifference)),
	define('Date', 'DAYS(end_date, start_date)', 'Returns the number of days between two dates.', numeric('DAYS', (end, start) => Math.floor(end) - Math.floor(start))),
	define('Date', 'NETWORKDAYS(start_date, end_date, [holidays])', 'Returns the number of working days (Monday to Friday) between two dates, minus holidays.', networkDays),
	define('Date', 'DATEVALUE(date_string)', 'Converts text that reads as a date to its serial number.', lifted(([value]) => {
		if (isCellError(value)) return value
		const parsed = typeof value === 'string' ? parseDateTime(value) : null
		return parsed ? Math.floor(parsed.serial) : err('#VALUE!', `DATEVALUE parameter '${String(value)}' cannot be parsed to date/time.`)
	}))
]
