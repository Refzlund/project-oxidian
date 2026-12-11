/*
	──────────────────────────────
	    The reminder lists' model
	──────────────────────────────
	What the Reminders editors offer, and how a list of entries is checked and
	written. Pure, so it is tested on its own.

	→ The words come from the engine (`REMINDER_CHOICES`, `formatReminder`), so a
	  picked or typed reminder is always written in the form every device reads.
*/

import { formatReminder, parseReminder, REMINDER_CHOICES, type Reminder } from '@oxidian/calendar'

/** The design's limit: "Up to 5 per event". */
export const MAX_REMINDERS = 5

/**
 * @description The ready-made reminders for an event, leaving out the ones it already has.
 * @param allDay - all-day events offer "On the day at 09:00" and friends instead of "10 minutes before"
 * @param have - the entries the event has now, any spelling
 */
export function reminderChoices(allDay: boolean, have: readonly string[]): string[] {
	const taken = new Set(have.map(canonicalReminder).filter((x): x is string => !!x))
	return (allDay ? REMINDER_CHOICES.allDay : REMINDER_CHOICES.timed).filter((c) => !taken.has(c))
}

/** An entry written the canonical way, or null when it isn't a reminder (`None` is not one). */
export function canonicalReminder(text: string): string | null {
	const parsed = parseReminder(text)
	return parsed && parsed !== 'none' ? formatReminder(parsed) : null
}

/** Whether `text` is something a `Reminders` list may hold (a reminder, or `None`). */
export const isReminderText = (text: string): boolean => parseReminder(text) !== null

/**
 * @description Adds a typed or picked reminder to a list, written canonically.
 * @param list - the entries now
 * @param text - what was typed or picked
 * @returns the new list, or a reason it wasn't added
 */
export function addReminder(list: readonly string[], text: string): { list: string[] } | { error: string } {
	const parsed = parseReminder(text)
	if (parsed === null) return { error: 'Write it like "10 minutes before", "1 day before at 09:00" or "On the day at 08:00".' }
	// "None" replaces the list: no reminders at all.
	if (parsed === 'none') return { list: ['None'] }
	const kept = list.filter((x) => parseReminder(x) !== 'none')
	const entry = formatReminder(parsed)
	if (kept.some((x) => canonicalReminder(x) === entry)) return { list: kept }
	if (kept.length >= MAX_REMINDERS) return { error: `An event can have up to ${MAX_REMINDERS} reminders.` }
	return { list: [...kept, entry] }
}

/** The words for an event's reminders when it doesn't set any: its calendar's, else the built-in ones. */
export function describeDefaults(defaults: Reminder[]): string {
	return defaults.length ? defaults.map(formatReminder).join(', ') : 'None'
}
