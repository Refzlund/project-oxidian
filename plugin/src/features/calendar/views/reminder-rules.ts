/*
	──────────────────────────────
	    Reminder rules
	──────────────────────────────
	A calendar view's reminder rules (the cogwheel in its Reminders panel): conditions built like a
	Style's ("Nationality is Danish"; none for every entry) and the reminders the entries they match
	get, such as "1 day before at 09:00" for every birthday. Saved in the view (`entryReminders` in the
	`.base` file). Pure, so it is tested on its own.

	→ These reminders ring IN ADDITION to any a note rings by itself (its own `Reminders`, or the
	  defaults), and only while Obsidian runs: the phone reads notes, and these live in a view
	  (rule-reminders.ts runs the views that have them).
	→ Every matching rule adds its reminders; one reminder given by two rules rings once.
*/

import { formatReminder, parseReminder, type Reminder } from '@oxidian/calendar'
import { applies, readMatch, type Matching } from './style-rules'

/** One reminder rule, as saved in the view. */
export interface ReminderRule extends Matching {
	/** The reminders, in the words a note's `Reminders` uses ("1 day before at 09:00"). */
	reminders: string[]
}

/** A rule as a new one starts: every entry, no reminders yet. */
export const newReminderRule = (): ReminderRule => ({ match: 'all', conditions: [], reminders: [] })

/**
 * @description The reminder rules saved in a view, read leniently: anything not a rule is dropped, and a
 * reminder the engine can't read (or "None") is left out.
 * @param saved - the view's `entryReminders` option
 */
export function readReminderRules(saved: unknown): ReminderRule[] {
	if (!Array.isArray(saved)) return []
	const rules: ReminderRule[] = []
	for (const item of saved) {
		if (!item || typeof item !== 'object') continue
		const raw = item as Record<string, unknown>
		const reminders = (Array.isArray(raw.reminders) ? raw.reminders : [])
			.map((r) => (typeof r === 'string' ? parseReminder(r) : null))
			.filter((r): r is Reminder => !!r && r !== 'none')
			.map((r) => formatReminder(r))
		rules.push({ ...readMatch(raw), reminders })
	}
	return rules
}

/**
 * @description The reminders the rules give one entry, each once, in the rules' order; empty when none.
 * @param read - the entry's values of a property, as text (`valuesOf`)
 */
export function remindersFor(rules: readonly ReminderRule[], read: (property: string) => string[]): Reminder[] {
	const seen = new Set<string>()
	const out: Reminder[] = []
	for (const rule of rules) {
		if (!rule.reminders.length || !applies(rule, read)) continue
		for (const text of rule.reminders) {
			const reminder = parseReminder(text)
			if (!reminder || reminder === 'none' || seen.has(formatReminder(reminder))) continue
			seen.add(formatReminder(reminder))
			out.push(reminder)
		}
	}
	return out
}
