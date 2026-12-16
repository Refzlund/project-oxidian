import type { ReminderHealth } from '#lib/native/contract.ts'

/**
 * @description Whether the app should ask for Android's notification permission by itself, now. It asks once,
 * and only when it matters: paired, with reminders planned, notifications off, and never asked before.
 * After that only Settings' Allow button asks.
 * @param paired - the phone is paired with a vault
 * @param health - the reminders' part of the native status; null before the first answer
 * @example shouldAskNotifications(true, { ...health, notifications: false, askedNotifications: false, scheduled: 3 }) // true
 */
export function shouldAskNotifications(paired: boolean, health: ReminderHealth | null | undefined): boolean {
	if (!paired || !health) return false
	return !health.notifications && !health.askedNotifications && health.scheduled > 0
}
