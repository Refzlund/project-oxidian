/*
	How days and times read on screen. Words are English, like the engine's; the clock follows the
	phone's 24-hour setting unless the person picked one (`Prefs.clock`).
*/

import { addDays, clock, daysBetween, parts, weekday, type Day } from '@oxidian/calendar'
import type { Occurrence } from '@oxidian/calendar'

export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
export const WEEKDAY_LETTER = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const
export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
export const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const

/** Which clock to show: the person's choice, or the phone's locale. */
export type ClockStyle = '24h' | '12h'

/** The phone locale's clock (24-hour unless the locale writes AM/PM). */
export function localeClock(): ClockStyle {
	const options = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions()
	return options.hour12 ? '12h' : '24h'
}

/** Minutes after midnight as `19:24` or `7:24 PM`. */
export function timeText(minutes: number, style: ClockStyle): string {
	if (style === '24h') return clock(minutes % 1440)
	const h = Math.floor(minutes / 60) % 24
	const m = minutes % 60
	const hour = h % 12 || 12
	return `${hour}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`
}

/** An hour label for the time grid: `08` or `8 AM`. */
export const hourText = (hour: number, style: ClockStyle) => (style === '24h' ? String(hour).padStart(2, '0') : `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`)

/** `Wed, Dec 9` (with the year when it isn't `thisYear`). */
export function dayText(day: Day, thisYear?: number): string {
	const p = parts(day)
	const base = `${WEEKDAY_SHORT[weekday(day) - 1]}, ${MONTH_SHORT[p.m - 1]} ${p.d}`
	return thisYear !== undefined && p.y !== thisYear ? `${base}, ${p.y}` : base
}

/** `Today`, `Tomorrow`, `Yesterday`, or `Wed, Dec 9`. */
export function relativeDayText(day: Day, today: Day): string {
	const diff = daysBetween(today, day)
	if (diff === 0) return 'Today'
	if (diff === 1) return 'Tomorrow'
	if (diff === -1) return 'Yesterday'
	return dayText(day, parts(today).y)
}

/** When an occurrence happens, on one line: `All day`, `12:00 – 13:00`, or across days. */
export function occurrenceTimes(occ: Occurrence, style: ClockStyle, thisYear: number): string {
	if (occ.allDay) return occ.start === occ.end ? 'All day' : `${dayText(occ.start, thisYear)} – ${dayText(occ.end, thisYear)}`
	const start = timeText(occ.startMinutes ?? 0, style)
	const end = timeText(occ.endMinutes ?? 0, style)
	if (occ.start === occ.end) return `${start} – ${end}`
	return `${dayText(occ.start, thisYear)} ${start} – ${dayText(occ.end, thisYear)} ${end}`
}

/** "in 10 mins", "in 2 hours", "now", for a moment `minutes` from now. */
export function startsIn(minutes: number): string {
	if (minutes <= 0) return 'now'
	if (minutes < 60) return `in ${minutes} min${minutes === 1 ? '' : 's'}`
	const hours = Math.round(minutes / 60)
	if (hours < 48) return `in ${hours} hour${hours === 1 ? '' : 's'}`
	return `in ${Math.round(hours / 24)} days`
}

/** The days of a week starting at `start`. */
export const weekDays = (start: Day): Day[] => Array.from({ length: 7 }, (_, i) => addDays(start, i))
