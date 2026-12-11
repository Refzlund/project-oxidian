/*
	The phone's own clock, as the calendar engine wants it: a wall-clock day, minutes after
	midnight, and the IANA zone (only events with a `Time Zone` are converted with it).
*/

import { dayOf, type Day } from '@oxidian/calendar'

/** The device's IANA time zone, such as `Europe/Copenhagen`. */
export const viewerZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/** The wall-clock day of a `Date` (local time). */
export const dayOfDate = (date: Date): Day => dayOf(date.getFullYear(), date.getMonth() + 1, date.getDate())

/** Today and the minutes past midnight now, on the phone's clock. */
export function nowParts(date = new Date()): { today: Day; minutes: number } {
	return { today: dayOfDate(date), minutes: date.getHours() * 60 + date.getMinutes() }
}
