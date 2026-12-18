/*
	──────────────────────────────
	   A calendar's own pattern
	──────────────────────────────
	A calendar view can repeat every one of its entries the same way ("Repeat every entry": every year)
	and stop each at a date property ("Stop at": `Date of Passing`). With Start read from `Date of
	Birth` (the view's Properties), a base of people becomes a birthday calendar without any note
	saying `Repeat`.

	→ KEY: an entry the pattern repeats is READ-ONLY in the calendar (`CalendarEntry.pattern`). Its
	  repetitions exist only in this view: dragging one would write `Repeat Pauses` or move the person's
	  `Date of Birth`, so the views offer no drag, Edit or Delete for it, only Open note.
	→ A note with its own `Repeat` keeps it: the pattern is for entries that don't repeat by themselves.
	→ Shared by the plugin and the companion app (and mirrored by the app's Kotlin port), so it knows
	  entries only as far as `{ event, pattern? }`: the plugin's `CalendarEntry` and the shared
	  `ViewEntry` (view-entries.ts) both fit.
*/

import { parseWhen, type Day } from '../dates'
import { prop, type CalEvent } from '../event'
import { parseRule, type Rule } from '../repeat'

/** A view's pattern, as its options give it. */
export interface Pattern {
	rule: Rule
	/** The rule as the option says it ("Every year"), shown in the preview. */
	text: string
	/** The note property each entry's repeating stops at (a property id such as `note.Date of Passing`); null for never. */
	until: string | null
}

/**
 * @description Reads a view's pattern from its options.
 * @param rule - the saved "Repeat every entry" (a rule in words); empty or unreadable for none
 * @param until - the saved "Stop at" property id, or nothing
 * @returns null when the view repeats nothing
 */
export function readPattern(rule: unknown, until: unknown): Pattern | null {
	const text = typeof rule === 'string' ? rule.trim() : ''
	const parsed = text ? parseRule(text) : null
	if (!parsed) return null
	const stop = typeof until === 'string' && until.trim() ? until.trim() : null
	return { rule: parsed, text, until: stop }
}

/**
 * @description The note property a property id names: `note.Date of Passing` → `Date of Passing`; a file
 * property or formula (`file.mtime`) names no note property, so null.
 */
export function notePropertyOf(id: string): string | null {
	if (/^(?:file|formula)\./i.test(id)) return null
	return id.replace(/^note\./i, '').trim() || null
}

/**
 * @description An entry as the view's pattern repeats it: given the rule, stopped at the note's "Stop at"
 * date, and marked read-only. An entry that repeats by itself, or no pattern, gives the entry back.
 * @param entry - the entry as read from its note
 * @param pattern - the view's pattern, or null
 * @param frontmatter - the note's properties as written, for the "Stop at" date
 */
export function withPattern<E extends { event: CalEvent; pattern?: string }>(entry: E, pattern: Pattern | null, frontmatter: Record<string, unknown>): E {
	if (!pattern || entry.event.rule || entry.event.ink) return entry
	const name = pattern.until ? notePropertyOf(pattern.until) : null
	const stop: Day | null = name ? (parseWhen(prop(frontmatter, name))?.day ?? null) : null
	return { ...entry, event: { ...entry.event, rule: pattern.rule, until: stop }, pattern: pattern.text }
}
