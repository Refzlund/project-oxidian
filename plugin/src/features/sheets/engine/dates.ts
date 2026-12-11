/*
	──────────────────────────────
	       Dates as numbers
	──────────────────────────────
	Dates are serial numbers, as in Google Sheets: whole days since 1899-12-30 (so 1 is
	1899-12-31 and 46000 is 2025-12-09), and the fraction is the time of day.

	→ KEY: all calendar maths runs in UTC on purpose, so a serial never shifts with the device's
	  time zone or daylight saving. Only TODAY/NOW read the local clock (`serialFromLocal`).
	→ GOTCHA: `Date.UTC(5, 0, 1)` is 1905, not year 5. `utcDays` sets the year with
	  `setUTCFullYear` to avoid that.
*/

/** Milliseconds in a day. */
const dayMs = 86_400_000

/** Days from 1970-01-01 back to the serial epoch 1899-12-30 (a negative number). */
const epochOffset = Date.UTC(1899, 11, 30) / dayMs

/** English month names, January first, for TEXT and for reading "10 Dec 2026". */
export const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** English day names, Sunday first, for TEXT. */
export const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Days since 1970-01-01 for a calendar date; months and days outside their range roll over like DATE does. */
function utcDays(year: number, month: number, day: number): number {
	const date = new Date(0)
	date.setUTCFullYear(year, month - 1, day)
	return Math.round(date.getTime() / dayMs)
}

/**
 * The serial number of a calendar date. Months and days outside their range roll over
 * (month 13 is January of the next year, day 0 the last day of the month before), as DATE does.
 * @param month - 1 = January
 */
export function dateSerial(year: number, month: number, day: number): number {
	return utcDays(year, month, day) - epochOffset
}

/** The calendar date of a serial number (its time of day is ignored). Month 1 = January. */
export function dateParts(serial: number): { year: number; month: number; day: number } {
	const date = new Date((Math.floor(serial) + epochOffset) * dayMs)
	return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}

/** The time of day of a serial number, rounded to the nearest second (as HOUR/MINUTE/SECOND read it). */
export function timeParts(serial: number): { hour: number; minute: number; second: number } {
	const fraction = serial - Math.floor(serial)
	const seconds = Math.round(fraction * 86_400) % 86_400
	return { hour: Math.floor(seconds / 3600), minute: Math.floor((seconds % 3600) / 60), second: seconds % 60 }
}

/** The day of the week of a serial number: 0 = Sunday … 6 = Saturday. */
export function weekdayIndex(serial: number): number {
	return (((Math.floor(serial) + 6) % 7) + 7) % 7
}

/** The number of days in a month (1 = January). */
export function daysInMonth(year: number, month: number): number {
	return utcDays(year, month + 1, 1) - utcDays(year, month, 1)
}

/** A moment as a serial number, read in the device's local time (for TODAY and NOW). */
export function serialFromLocal(date: Date): number {
	const day = dateSerial(date.getFullYear(), date.getMonth() + 1, date.getDate())
	const seconds = date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds() + date.getMilliseconds() / 1000
	return day + seconds / 86_400
}

/*
	──────────────────────────────
	     Reading dates as text
	──────────────────────────────
	Accepted, independent of the device's locale:
	- ISO: `2026-12-10`, `2026/12/10`, with an optional time (`2026-12-10 13:45`, `2026-12-10T13:45:00`)
	- day first: `10/12/2026`, `10.12.2026`, `10-12-2026`, `10/12/26`; when the first number can't
	  be a day-first date but works month first (`12/25/2026`), it is read month first
	- month names: `10 Dec 2026`, `Dec 10, 2026`, `10 December 2026`
	- times: `13:45`, `13:45:30`, `1:45 PM`, `1:45pm`; more than 23 hours reads as a duration
	Two-digit years 00–29 are 2000–2029 and 30–99 are 1930–1999, as in Sheets.
*/

/** A date or time read from text, with what kind of value it is. */
export interface ParsedDateTime {
	/** The serial number (days, with the time as the fraction). */
	serial: number
	/** How it was written, so it can be shown the same way. */
	kind: 'date' | 'time' | 'datetime' | 'duration'
}

const timeSource = '(\\d{1,4}):(\\d{2})(?::(\\d{2}(?:\\.\\d+)?))?\\s*([ap]\\.?m?\\.?)?'
const timePattern = new RegExp(`^${timeSource}$`, 'i')
const isoPattern = new RegExp(`^(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})(?:(?:T|\\s+)${timeSource})?$`, 'i')
const dayFirstPattern = new RegExp(`^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4}|\\d{2})(?:\\s+${timeSource})?$`, 'i')
const dayMonthNamePattern = /^(\d{1,2})[\s-]+([a-z]{3,9})\.?[\s-]+(\d{4})$/i
const monthNameDayPattern = /^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/i

/** Text → a date, time or date-time, or null when it isn't one. */
export function parseDateTime(text: string): ParsedDateTime | null {
	const trimmed = text.trim()

	const time = timePattern.exec(trimmed)
	if (time) {
		const fraction = timeFraction(time[1], time[2], time[3], time[4])
		if (fraction === null) return null
		return { serial: fraction, kind: fraction >= 1 ? 'duration' : 'time' }
	}

	const iso = isoPattern.exec(trimmed)
	if (iso) return withTime(validDate(Number(iso[1]), Number(iso[2]), Number(iso[3])), iso.slice(4, 8))

	const dayFirst = dayFirstPattern.exec(trimmed)
	if (dayFirst) {
		const year = fullYear(dayFirst[4])
		const a = Number(dayFirst[1])
		const b = Number(dayFirst[3])
		const date = validDate(year, b, a) ?? validDate(year, a, b)
		return withTime(date, dayFirst.slice(5, 9))
	}

	const dayName = dayMonthNamePattern.exec(trimmed)
	if (dayName) {
		const month = monthFromName(dayName[2])
		return month === null ? null : withTime(validDate(Number(dayName[3]), month, Number(dayName[1])), [])
	}

	const nameDay = monthNameDayPattern.exec(trimmed)
	if (nameDay) {
		const month = monthFromName(nameDay[1])
		return month === null ? null : withTime(validDate(Number(nameDay[3]), month, Number(nameDay[2])), [])
	}

	return null
}

/*
	──────────────────────────────
	        Date words
	──────────────────────────────
	`@today`, `@tomorrow` and `@yesterday` (and Danish `@i dag`, `@i morgen`, `@i går`), typed as a
	whole cell, as Google Sheets' `@today` chips. The `@` is required: a bare `Today` or `I dag` is a
	label, and stays text. They are NOT read by `parseDateTime`: the literal reader runs again on every
	load and in arithmetic, where "@today" would drift a day each midnight. The cell editor swaps the
	word for the date it meant when the typing is saved (`typed-entry.ts`).
*/

/** Each date word (lower case, single spaces, with its `@`) and how many days from today it means. */
const dateWords: ReadonlyMap<string, number> = new Map([
	['@today', 0],
	['@tomorrow', 1],
	['@yesterday', -1],
	['@i dag', 0],
	['@i morgen', 1],
	['@i går', -1]
])

/**
 * How many days from today a whole-input date word means (`@today` 0, `@tomorrow` 1, `@i går` -1), in
 * any case and spacing; null for anything else: a word without its `@` (`today`, a label), or inside
 * longer text (`@today's`).
 */
export function dateWordOffset(text: string): number | null {
	return dateWords.get(text.trim().toLowerCase().replace(/\s+/g, ' ')) ?? null
}

/** A date's serial plus an optional written time; null when the date or the time is invalid. */
function withTime(date: number | null, time: (string | undefined)[]): ParsedDateTime | null {
	if (date === null) return null
	if (time[0] === undefined) return { serial: date, kind: 'date' }
	const fraction = timeFraction(time[0], time[1] as string, time[2], time[3])
	if (fraction === null || fraction >= 1) return null
	return { serial: date + fraction, kind: 'datetime' }
}

/** The serial of a real calendar date (no rolling over), or null for `2026-02-30` and the like. */
function validDate(year: number, month: number, day: number): number | null {
	if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null
	return dateSerial(year, month, day)
}

/** A time's fraction of a day from its written parts; null when a part is out of range. */
function timeFraction(hours: string, minutes: string, seconds: string | undefined, meridiem: string | undefined): number | null {
	let h = Number(hours)
	const m = Number(minutes)
	const s = seconds === undefined ? 0 : Number(seconds)
	if (m > 59 || s >= 60) return null
	if (meridiem) {
		if (h < 1 || h > 12) return null
		const pm = meridiem.toLowerCase().startsWith('p')
		h = (h % 12) + (pm ? 12 : 0)
	}
	return (h * 3600 + m * 60 + s) / 86_400
}

/** A written year: four digits as is, two digits 00–29 → 20xx and 30–99 → 19xx. */
function fullYear(text: string): number {
	const year = Number(text)
	if (text.length > 2) return year
	return year < 30 ? 2000 + year : 1900 + year
}

/** A month from its English name or three-letter abbreviation (1 = January), or null. */
function monthFromName(name: string): number | null {
	const lower = name.toLowerCase()
	const index = monthNames.findIndex((month) => month.toLowerCase() === lower || month.slice(0, 3).toLowerCase() === lower || (lower === 'sept' && month === 'September'))
	return index === -1 ? null : index + 1
}
