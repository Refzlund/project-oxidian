/*
	──────────────────────────────
	        Showing a time
	──────────────────────────────
	The calendar's clock: 24-hour or 12-hour, from Settings → Calendar → Clock, or
	from Obsidian's language when that is "auto". Pure apart from reading the
	runtime's locale in `uses12Hour`.
*/

import { clock, MONTHS, parts, weekday, type Day } from '@oxidian/calendar'

/** The Clock setting. */
export type ClockSetting = 'auto' | '24h' | '12h'

/**
 * @description Whether times are shown with AM/PM.
 * @param setting - the Clock setting
 * @param locale - the app's language ("en", "en-US", "da"); the runtime's when absent
 */
export function uses12Hour(setting: ClockSetting, locale?: string): boolean {
	if (setting !== 'auto') return setting === '12h'
	try {
		const cycle = new Intl.DateTimeFormat(locale || undefined, { hour: 'numeric' }).resolvedOptions().hourCycle
		return cycle === 'h11' || cycle === 'h12'
	} catch {
		// RECOVER: an unknown language tag falls back to the 24-hour clock the files are written in.
		return false
	}
}

/** Minutes after midnight as "14:30" or "2:30 PM". */
export function formatClock(minutes: number, twelveHour: boolean): string {
	if (!twelveHour) return clock(minutes)
	const h = Math.floor(minutes / 60) % 24
	const m = minutes % 60
	return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

const SHORT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/**
 * @description A day as people say it near today: "Today", "Tomorrow", else "Fri 12 Dec" (with the year
 * when it isn't this year's).
 * @param day - the day to name
 * @param today - the device's today
 */
export function formatDay(day: Day, today: Day): string {
	const p = parts(day)
	const t = parts(today)
	if (day === today) return 'Today'
	const tomorrow = new Date(Date.UTC(t.y, t.m - 1, t.d + 1)).toISOString().slice(0, 10)
	if (day === tomorrow) return 'Tomorrow'
	const name = `${SHORT_DAYS[weekday(day) - 1]} ${p.d} ${MONTHS[p.m - 1].slice(0, 3)}`
	return p.y === t.y ? name : `${name} ${p.y}`
}
