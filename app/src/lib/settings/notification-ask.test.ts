import { describe, expect, test } from 'bun:test'
import type { ReminderHealth } from '#lib/native/contract.ts'
import { shouldAskNotifications } from './notification-ask'

/** Reminders planned, notifications off, never asked: the one state that asks. */
const asking: ReminderHealth = { notifications: false, exactAlarms: true, fullScreen: true, askedNotifications: false, plannedUntil: 1, scheduled: 3 }

describe('asking for notifications by itself', () => {
	test('asks when paired, with reminders planned, notifications off and never asked', () => {
		expect(shouldAskNotifications(true, asking)).toBe(true)
	})

	test('never before pairing or before the status has loaded', () => {
		expect(shouldAskNotifications(false, asking)).toBe(false)
		expect(shouldAskNotifications(true, null)).toBe(false)
	})

	test('not when notifications are already allowed', () => {
		expect(shouldAskNotifications(true, { ...asking, notifications: true })).toBe(false)
	})

	test('only once: not after it has asked before', () => {
		expect(shouldAskNotifications(true, { ...asking, askedNotifications: true })).toBe(false)
	})

	test('not while no reminder is planned', () => {
		expect(shouldAskNotifications(true, { ...asking, scheduled: 0 })).toBe(false)
	})
})
