import { describe, expect, test } from 'bun:test'
import type { Status, UpdateInfo } from '#lib/native/contract.ts'
import { aboutSummary, calendarSummary, NOT_NOW_MS, remindersSummary, suggestionToShow, suggestionsOf, syncedText, vaultSummary, widgetsSummary } from './home'

/** A paired phone where Android allows everything; `patch` changes parts of it. */
function status(patch: { reminders?: Partial<Status['reminders']>; sleeping?: boolean; delayed?: boolean; flavor?: Status['flavor'] } = {}): Status {
	return {
		pairing: { deviceName: 'SM-A546B', personName: 'Arthur', server: 'https://oxidian.example' } as Status['pairing'],
		lastSync: null,
		syncing: false,
		syncError: null,
		push: { available: true, registered: true, delayed: patch.delayed ?? false, lastWake: null },
		reminders: { notifications: true, exactAlarms: true, fullScreen: true, askedNotifications: true, plannedUntil: null, scheduled: 0, ...patch.reminders },
		sleeping: patch.sleeping ?? false,
		queued: 0,
		vault: { state: 'none', vaultName: null, by: null, expires: null, installed: null, obsidian: false },
		flavor: patch.flavor ?? 'direct',
		version: '0.1.13'
	}
}

describe('the problem card', () => {
	test('shows nothing when Android allows everything', () => {
		expect(suggestionsOf(status())).toEqual([])
	})

	test('puts reminders that cannot show before anything else', () => {
		const all = status({ reminders: { notifications: false, exactAlarms: false, fullScreen: false }, sleeping: true, delayed: true })
		expect(suggestionsOf(all).map((s) => s.key)).toEqual(['notifications', 'sleeping', 'exactAlarms', 'fullScreen', 'pushDelayed'])
	})

	test('asks for the permission that fixes each problem', () => {
		const all = status({ reminders: { notifications: false, exactAlarms: false, fullScreen: false }, sleeping: true, delayed: true })
		expect(suggestionsOf(all).map((s) => s.fix)).toEqual(['notifications', 'unrestricted', 'exactAlarm', 'fullScreen', 'unrestricted'])
	})

	test('"Not now" hides a problem for a week, then it comes back, and the next one shows meanwhile', () => {
		const two = status({ reminders: { fullScreen: false }, delayed: true })
		const now = 1_000_000_000_000
		expect(suggestionToShow(two, {}, now)?.key).toBe('fullScreen')
		expect(suggestionToShow(two, { fullScreen: now - 1000 }, now)?.key).toBe('pushDelayed')
		expect(suggestionToShow(two, { fullScreen: now - 1000, pushDelayed: now }, now)).toBeNull()
		expect(suggestionToShow(two, { fullScreen: now - NOT_NOW_MS }, now)?.key).toBe('fullScreen')
	})
})

describe('the entries’ lines', () => {
	test('Reminders: the first thing in the way, and the snooze length', () => {
		expect(remindersSummary(status({ reminders: { fullScreen: false } }), 5)).toBe('Can’t wake a locked phone · snooze 5 min')
		expect(remindersSummary(status({ reminders: { notifications: false, fullScreen: false } }), 10)).toBe('Off: notifications aren’t allowed · snooze 10 min')
		expect(remindersSummary(status(), 15)).toBe('On · snooze 15 min')
	})

	test('Calendar: the week’s first day and the clock', () => {
		expect(calendarSummary({ weekStart: 1, clock: '24h' })).toBe('Week starts Monday · 24-hour clock')
		expect(calendarSummary({ weekStart: 7, clock: 'auto' })).toBe('Week starts Sunday · the phone’s clock')
	})

	test('Widgets: each kind on the home screen once, in a fixed order', () => {
		expect(widgetsSummary(['day', 'list', 'month', 'list'])).toBe('Schedule, Month, Day')
		expect(widgetsSummary([])).toBe('None on the home screen yet')
	})

	test('Vault and sync: who, and when', () => {
		const today = '2026-12-17'
		const synced = syncedText(new Date(2026, 11, 17, 12, 31).getTime(), today, '24h')
		expect(synced).toBe('synced today 12:31')
		expect(vaultSummary(status(), synced)).toBe('Arthur · synced today 12:31')
		expect(syncedText(null, today, '24h')).toBe('never synced')
	})

	test('Updates and about: the version, whether it is the latest, and donate only in the free APK', () => {
		const latest: UpdateInfo = { enabled: true, current: '0.1.13', latest: null, checkedAt: 1, error: null, canInstall: true } as UpdateInfo
		expect(aboutSummary(status(), latest)).toBe('Version 0.1.13 · up to date · donate')
		expect(aboutSummary(status(), { ...latest, latest: { version: '0.1.14', notes: '', page: '', size: 1 } })).toBe('Version 0.1.13 · 0.1.14 available · donate')
		// Google Play’s newer version without a name: never “null available”.
		expect(aboutSummary(status(), { ...latest, latest: { version: null, versionCode: 30, notes: '', page: '', size: 0 } })).toBe('Version 0.1.13 · update available · donate')
		expect(aboutSummary(status({ flavor: 'play' }), { ...latest, enabled: false })).toBe('Version 0.1.13')
	})
})
