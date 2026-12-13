import type { Thread } from '@oxidian/comments/fold'

/*
	Times on messages, and which threads have news: pure helpers for the cards and pins.
*/

const units: [Intl.RelativeTimeFormatUnit, number][] = [
	['year', 365 * 24 * 3600],
	['month', 30 * 24 * 3600],
	['week', 7 * 24 * 3600],
	['day', 24 * 3600],
	['hour', 3600],
	['minute', 60]
]

/**
 * @description A message's time as people say it: "just now" under a minute, then "20 minutes ago", "3 days ago"…
 * @param at - the line's UTC ISO 8601 time
 * @param now - the time now, in ms
 * @param locale - the language to say it in (Obsidian's)
 */
export function relativeTime(at: string, now: number, locale?: string): string {
	const seconds = Math.round((now - Date.parse(at)) / 1000)
	if (!Number.isFinite(seconds)) return ''
	const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
	for (const [unit, size] of units) {
		if (Math.abs(seconds) >= size) return format.format(-Math.trunc(seconds / size), unit)
	}
	return format.format(0, 'second')
}

/** A message's exact time, in local time, for its tooltip. */
export function exactTime(at: string, locale?: string): string {
	const date = new Date(at)
	return Number.isNaN(date.getTime()) ? at : date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
}

/**
 * @description Whether a thread has a message this device hasn't shown the user: one written by someone else
 *   after the last one seen here. Your own messages are never news.
 * @param seenAt - the `at` of the newest message seen on this device, or undefined if the thread was never opened
 * @param me - the user's author id
 */
export function isUnread(thread: Thread, seenAt: string | undefined, me: string): boolean {
	return thread.messages.some((message) => message.by !== me && (seenAt === undefined || message.at > seenAt))
}

/** The newest message time in a thread: what opening it marks as seen. */
export function newestAt(thread: Thread): string | undefined {
	return thread.messages.reduce<string | undefined>((newest, message) => (newest === undefined || message.at > newest ? message.at : newest), undefined)
}
