/*
	──────────────────────────────
	      Date steps for fills
	──────────────────────────────
	How a fill moves a date: by days, by weekdays (Saturday and Sunday skipped), by months or by years,
	and which of those a run of dates shows on its own. All of it works on serial numbers (see
	`engine/dates.ts`), so a date's time of day rides along untouched.

	→ KEY: a month step is EDATE's (the same day of the month, clamped to the month's end: Jan 31 → Feb 28
	  → Mar 31, counted from the FIRST date so the clamp never sticks), or EOMONTH's when the dates are all
	  month-ends on different days (Jan 31, Feb 28 → Mar 31, Apr 30).
	→ NOTE: a year step is a month step of 12, so Feb 29 → Feb 28 → … → Feb 29 in the next leap year.
*/

import { dateParts, dateSerial, daysInMonth, timeParts, weekdayIndex } from './engine/dates'

/** The units a date fill can step by: the Fill options menu's Days / Weekdays / Months / Years. */
export type DateUnit = 'day' | 'weekday' | 'month' | 'year'

/** A run of dates read as an exact progression in one unit. */
interface UnitProgression {
	/** Units between neighbouring dates (never 0). */
	step: number
	/** Months only: every date is the last of its month, so each step lands on a month's end (EOMONTH). */
	monthEnd: boolean
}

/**
 * The date a whole number of months away, EDATE-style: the same day of the month, clamped to the end of a
 * shorter month; or, with `monthEnd`, the last day of the month landed in (EOMONTH). The time of day stays.
 * @param months - may be negative
 */
export function addMonths(serial: number, months: number, monthEnd = false): number {
	const { year, month, day } = dateParts(serial)
	const total = year * 12 + (month - 1) + months
	const toYear = Math.floor(total / 12)
	const toMonth = total - toYear * 12 + 1
	const last = daysInMonth(toYear, toMonth)
	return dateSerial(toYear, toMonth, monthEnd ? last : Math.min(day, last)) + timeOf(serial)
}

/**
 * The date `count` working days away, WORKDAY-style: Saturdays and Sundays aren't counted, and a weekend
 * start counts from the Friday before (going forward) or the Monday after (going back), so Saturday + 1 is
 * Monday and Saturday − 1 is Friday. Constant time for any count. The time of day stays.
 */
export function addWorkdays(serial: number, count: number): number {
	if (count === 0) return serial
	const day = Math.floor(serial)
	const weekday = weekdayIndex(day)
	const forward = count > 0
	// From a weekend, count as if from the workday on the far side of it (Friday going forward, Monday going back).
	const from = weekday === 6 ? (forward ? day - 1 : day + 2) : weekday === 0 ? (forward ? day - 2 : day + 1) : day
	const fromWeekday = weekdayIndex(from)
	const size = Math.abs(count)
	const weeks = Math.floor(size / 5)
	const rest = size % 5
	const landed = forward
		? from + weeks * 7 + rest + (fromWeekday + rest > 5 ? 2 : 0)
		: from - weeks * 7 - rest - (fromWeekday - rest < 1 ? 2 : 0)
	return landed + timeOf(serial)
}

/**
 * A date moved by `count` units.
 * @param monthEnd - months and years: land on the month's last day (EOMONTH) rather than the same day
 */
export function shiftDate(serial: number, unit: DateUnit, count: number, monthEnd = false): number {
	if (unit === 'day') return serial + count
	if (unit === 'weekday') return addWorkdays(serial, count)
	return addMonths(serial, unit === 'year' ? count * 12 : count, monthEnd)
}

/**
 * The dates a fill writes, k steps from the first source date (0 to n − 1 being the sources): a series by
 * `unit` (the Fill options' Days / Weekdays / Months / Years), or, with no unit, what the dates show on their
 * own: one date goes on a day at a time; dates a whole number of months (or years) apart go on by months
 * (`monthStep`); three or more weekdays whose day steps only a weekend explains go on by weekdays
 * (`weekdaysShown`); anything else follows the best straight line through them, by day, as before.
 *
 * With a unit, sources forming an exact progression in it keep their step (Jan 1, Mar 1 by months → May 1);
 * otherwise the fill goes one unit at a time on from the last source (or back from the first, filling up).
 */
export function dateSeries(serials: readonly number[], unit: DateUnit | null): (k: number) => number {
	const first = serials[0]
	if (unit === null) {
		if (serials.length === 1) return (k) => first + k
		const months = unitProgression(serials, 'month')
		if (months) return (k) => addMonths(first, months.step * k, months.monthEnd)
		const weekdays = weekdaysShown(serials)
		if (weekdays) return (k) => shiftDate(first, 'weekday', weekdays.step * k)
		return straightLine(serials)
	}
	const progression = unitProgression(serials, unit)
	if (progression) return (k) => shiftDate(first, unit, progression.step * k, progression.monthEnd)
	const lastAt = serials.length - 1
	return (k) => (k >= lastAt ? shiftDate(serials[lastAt], unit, k - lastAt) : k <= 0 ? shiftDate(first, unit, k) : serials[k])
}

/**
 * The step of dates forming an exact progression in `unit`, or null (one date, a step of 0, uneven steps,
 * differing times of day). Months need the same day of the month throughout, or month-ends throughout;
 * years are months in twelves; weekdays need every date to be a weekday.
 */
export function unitProgression(serials: readonly number[], unit: DateUnit): UnitProgression | null {
	if (serials.length < 2) return null
	const time = timeOf(serials[0])
	if (serials.some((serial) => Math.abs(timeOf(serial) - time) > 1e-9)) return null

	if (unit === 'day') return evenStep(serials.map(Math.floor), 1, false)
	if (unit === 'weekday') return weekdayProgression(serials.map(Math.floor))

	const parts = serials.map((serial) => dateParts(serial))
	const sameDay = parts.every((p) => p.day === parts[0].day)
	const monthEnds = parts.every((p) => p.day === daysInMonth(p.year, p.month))
	// The same day wins over month-ends (Apr 30, Jun 30 → Aug 30): the day typed is kept where it can be.
	if (!sameDay && !monthEnds) return null
	const months = parts.map((p) => p.year * 12 + p.month - 1)
	return evenStep(months, unit === 'year' ? 12 : 1, !sameDay)
}

/**
 * The weekday progression dates show on their own: three or more weekdays, an even number of working days
 * apart, whose steps in days are uneven (Thu 10, Fri 11, Mon 14: one working day each, one day then three).
 * Null otherwise: dates an even number of days apart go on by days, so two dates always do (Fri 11, Mon 14
 * → Thu 17, Sun 20), as in Excel and Sheets.
 *
 * → NOTE: Excel and Sheets fill weekdays only when asked (Fill weekdays in the Fill options does it here
 *   too); inferring them from three uneven dates was decided in review on 2026-12-11, not by the owner, as no even day step
 *   explains such dates.
 */
function weekdaysShown(serials: readonly number[]): UnitProgression | null {
	const progression = unitProgression(serials, 'weekday')
	if (!progression) return null
	const days = serials.map(Math.floor)
	// (Two dates have one step, never uneven ones: they always go on by days.)
	const uneven = days.some((day, i) => i > 1 && day - days[i - 1] !== days[1] - days[0])
	return uneven ? progression : null
}

/** Whole numbers stepping evenly by a non-zero multiple of `per`, as a progression of `step / per` units. */
function evenStep(values: readonly number[], per: number, monthEnd: boolean): UnitProgression | null {
	const step = values[1] - values[0]
	if (step === 0 || step % per !== 0) return null
	for (let i = 2; i < values.length; i++) if (values[i] - values[i - 1] !== step) return null
	return { step: step / per, monthEnd }
}

/** Weekday dates the same number of working days apart, as a progression in weekdays. */
function weekdayProgression(days: readonly number[]): UnitProgression | null {
	if (days.some((day) => isWeekend(day))) return null
	const step = workdaysBetween(days[0], days[1])
	if (step === 0) return null
	for (let i = 1; i < days.length; i++) if (addWorkdays(days[i - 1], step) !== days[i]) return null
	return { step, monthEnd: false }
}

/** Working days from one weekday to another (negative going back): Friday → Monday is 1. */
function workdaysBetween(from: number, to: number): number {
	const sign = to >= from ? 1 : -1
	const span = Math.abs(to - from)
	let count = Math.floor(span / 7) * 5
	// The days past the whole weeks: at most six, so this stays constant time.
	for (let d = 1; d <= span % 7; d++) if (!isWeekend(from + sign * (Math.floor(span / 7) * 7 + d))) count++
	return sign * count
}

/** Saturday or Sunday. */
function isWeekend(day: number): boolean {
	const weekday = weekdayIndex(day)
	return weekday === 0 || weekday === 6
}

/** A serial's time of day, as a fraction of a day. */
function timeOf(serial: number): number {
	return serial - Math.floor(serial)
}

/** The best straight line through some dates, by day (least squares), for dates with no even unit step. */
function straightLine(values: readonly number[]): (k: number) => number {
	const n = values.length
	const meanK = (n - 1) / 2
	const meanV = values.reduce((a, b) => a + b, 0) / n
	let num = 0
	let den = 0
	values.forEach((v, k) => {
		num += (k - meanK) * (v - meanV)
		den += (k - meanK) ** 2
	})
	const slope = den === 0 ? 0 : num / den
	return (k) => meanV + slope * (k - meanK)
}

/** A date serial written as typed input: `2026-12-10`, or `2026-12-10 13:45` with a time. */
export function writeDate(serial: number, withTime: boolean): string {
	const { year, month, day } = dateParts(Math.floor(serial))
	const date = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
	return withTime ? `${date} ${writeTime(serial)}` : date
}

/** A time of day written as typed input: `13:45`, or `13:45:30` with seconds. */
export function writeTime(serial: number): string {
	const { hour, minute, second } = timeParts(serial - Math.floor(serial))
	const hm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
	return second ? `${hm}:${String(second).padStart(2, '0')}` : hm
}
