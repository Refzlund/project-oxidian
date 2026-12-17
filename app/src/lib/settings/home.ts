/*
	──────────────────────────────
	   Settings' main menu, in words
	──────────────────────────────
	The one-line summary under each entry of the main menu, and the problem card above them (the most
	important thing Android is refusing, with the one button that fixes it). Pure, so the wording is
	tested without a phone; the page (routes/settings) only lays it out.
*/

import { relativeDayText, timeText, type ClockStyle } from '#lib/calendar/format.ts'
import { dayOfDate } from '#lib/calendar/now.ts'
import type { NativeMethods, Prefs, Status, UpdateInfo, WidgetKind } from '#lib/native/contract.ts'
import type { Day } from '@oxidian/calendar'

/** An Android permission the app can ask for, as `requestPermission` names it. */
export type Permission = NativeMethods['requestPermission']['args']['kind']

/** A problem the main menu puts above its entries, with the one button that fixes it. */
export interface Suggestion {
	/** Names the problem, so "Not now" hides this one and not the next. */
	key: string
	title: string
	text: string
	/** The fixing button's label. */
	action: string
	/** The permission the button asks for. */
	fix: Permission
}

/** How long "Not now" hides a problem before the menu shows it again. */
export const NOT_NOW_MS = 7 * 24 * 60 * 60 * 1000

/**
 * @description What is wrong, most important first: reminders that can't show at all, then an app put to
 * sleep, reminders that come late, reminders that can't wake a locked phone, then late pushes.
 */
export function suggestionsOf(status: Status): Suggestion[] {
	const health = status.reminders
	const out: Suggestion[] = []
	if (!health.notifications) out.push({ key: 'notifications', title: 'Turn reminders on', text: 'Notifications aren’t allowed, so reminders can’t show.', action: 'Allow', fix: 'notifications' })
	if (status.sleeping) out.push({ key: 'sleeping', title: 'Keep the app awake', text: 'Android has put the app to sleep, so reminders and widgets can go stale.', action: 'Fix', fix: 'unrestricted' })
	if (!health.exactAlarms) out.push({ key: 'exactAlarms', title: 'Let reminders ring on time', text: 'Exact alarms aren’t allowed, so reminders can be minutes late.', action: 'Allow', fix: 'exactAlarm' })
	if (!health.fullScreen) out.push({ key: 'fullScreen', title: 'Let reminders wake the phone', text: 'Full-screen reminders aren’t allowed, so a locked phone only gets a notification.', action: 'Allow', fix: 'fullScreen' })
	if (status.push.delayed) out.push({ key: 'pushDelayed', title: 'Google is delaying updates', text: 'Changes from your computer can reach this phone late. Letting the app run unrestricted helps.', action: 'Fix', fix: 'unrestricted' })
	return out
}

/**
 * @description The problem to show: the most important one not put off with "Not now" in the last NOT_NOW_MS.
 * @param notNow - when each problem (by key) was last put off, ms since epoch
 */
export function suggestionToShow(status: Status, notNow: Record<string, number>, now: number): Suggestion | null {
	return suggestionsOf(status).find((s) => !(now - (notNow[s.key] ?? -Infinity) < NOT_NOW_MS)) ?? null
}

/**
 * @description When the phone last synced, as the end of a line ("synced today 12:31", "synced Mon 15 Dec 09:02").
 * @param lastSync - `Status.lastSync`
 */
export function syncedText(lastSync: number | null, today: Day, clock: ClockStyle): string {
	if (lastSync === null) return 'never synced'
	const at = new Date(lastSync)
	const day = relativeDayText(dayOfDate(at), today)
	const relative = day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day
	return `synced ${relative} ${timeText(at.getHours() * 60 + at.getMinutes(), clock)}`
}

/** @description The Reminders entry's line: the first thing in the way (or that they're on), and the snooze length. */
export function remindersSummary(status: Status, snoozeMinutes: number): string {
	const health = status.reminders
	const state = !health.notifications
		? 'Off: notifications aren’t allowed'
		: status.sleeping
			? 'The app is asleep'
			: !health.exactAlarms
				? 'Can come late'
				: !health.fullScreen
					? 'Can’t wake a locked phone'
					: 'On'
	return `${state} · snooze ${snoozeMinutes} min`
}

/** @description The Calendar entry's line: the week's first day and the clock. */
export function calendarSummary(prefs: Pick<Prefs, 'weekStart' | 'clock'>): string {
	const week = prefs.weekStart === 7 ? 'Sunday' : 'Monday'
	const clock = prefs.clock === 'auto' ? 'the phone’s clock' : prefs.clock === '24h' ? '24-hour clock' : '12-hour clock'
	return `Week starts ${week} · ${clock}`
}

/** The widget kinds' short names, as the Widgets entry and page list them. */
export const WIDGET_NAMES: Record<WidgetKind, string> = {
	list: 'Schedule',
	month: 'Month',
	strip: 'Deadline strip',
	note: 'Note',
	day: 'Day'
}

/** The order the Widgets page offers the kinds in. */
export const WIDGET_ORDER: WidgetKind[] = ['list', 'month', 'strip', 'note', 'day']

/** @description The Widgets entry's line: the kinds on the home screen, each once, in the page's order. */
export function widgetsSummary(placed: WidgetKind[]): string {
	const kinds = WIDGET_ORDER.filter((kind) => placed.includes(kind))
	return kinds.length ? kinds.map((kind) => WIDGET_NAMES[kind]).join(', ') : 'None on the home screen yet'
}

/** @description The Vault and sync entry's line: who, which folders, and when it last synced. */
export function vaultSummary(status: Status, synced: string): string {
	const pairing = status.pairing
	if (!pairing) return 'Not paired'
	const folders = pairing.folders.length === 1 ? `${pairing.folders[0]} folder` : `${pairing.folders.length} folders`
	return `${pairing.personName} · ${folders} · ${synced}`
}

/** @description The Updates and about entry's line: the version, whether it is the latest, and "donate" in the free APK. */
export function aboutSummary(status: Status, update: UpdateInfo | null): string {
	const parts: (string | null)[] = [`Version ${status.version}`]
	if (update?.enabled) parts.push(update.latest ? `${update.latest.version} available` : update.checkedAt !== null && !update.error ? 'up to date' : null)
	if (status.flavor === 'direct') parts.push('donate')
	return parts.filter((part) => part !== null).join(' · ')
}
