/*
	──────────────────────────────
	   Calendar views in a base
	──────────────────────────────
	Which views of a `.base` file are calendars, which layout each opens on, and the option keys their
	rules are saved under. Shared by the plugin (its view registration, catalog and migration) and the
	companion app, which reads the bases as JSON.

	→ KEY: until 2026-12-17 a base had three calendar view types (Month, Week and day, Schedule). They are
	  now one, Calendar, that switches between the layouts; the plugin rewrites each base still holding
	  an old type (its view-type-migration.ts). Until it has, a reader of the base sees the old type, so
	  every reader here treats an old type as a Calendar opening on the layout it was.
*/

import { readReminderRules } from './reminder-rules'
import { modeOf, OPTION, type CalendarMode } from './view-options'

/** The view type in a `.base` file, namespaced so it can't clash with Obsidian's or other plugins'. */
export const VIEW_ID = 'oxidian-calendar'

/** The old view types, and the layout each now opens on. */
export const LEGACY_VIEW_TYPES = {
	'oxidian-calendar-month': 'month',
	'oxidian-calendar-week': 'week',
	'oxidian-calendar-schedule': 'schedule'
} as const

/**
 * Every type a calendar view is saved as: Calendar, and the three it replaced, so a base not yet rewritten
 * by the plugin's view-type-migration.ts is still listed as holding calendars.
 */
export const CALENDAR_TYPES: readonly string[] = [VIEW_ID, ...Object.keys(LEGACY_VIEW_TYPES)]

/** The view option the Style rules are saved in (style-rules.ts). */
export const STYLE_KEY = 'entryStyles'

/** The view option the reminder rules are saved in (reminder-rules.ts). */
export const REMINDER_RULES_KEY = 'entryReminders'

/**
 * @description The layout an old calendar view type opens on as a Calendar: the one it was, except an
 * old week view showing one day (`days: 1`), which opens on the Day layout.
 * @param type - the view's saved `type`
 * @param days - its saved `days`, as YAML gave it (`1`) or as the file's text holds it (`"1"`, `'1'`)
 * @returns null for a type that isn't an old calendar type
 */
export function legacyMode(type: unknown, days: unknown): CalendarMode | null {
	const was = typeof type === 'string' && Object.hasOwn(LEGACY_VIEW_TYPES, type) ? LEGACY_VIEW_TYPES[type as keyof typeof LEGACY_VIEW_TYPES] : null
	if (!was) return null
	return was === 'week' && /^["']?1["']?$/.test(days === null || days === undefined ? '' : String(days)) ? 'day' : was
}

/**
 * @description The layout a view (as parsed from the `.base` file) opens on: its saved `mode`, else the
 * layout its old type was, else the month (as `readOptions` defaults).
 * @param view - one item of the base's `views:` list
 */
export function viewMode(view: Record<string, unknown>): CalendarMode {
	return modeOf(view[OPTION.mode]) ?? legacyMode(view.type, view[OPTION.days]) ?? 'month'
}

/** One calendar view of a base, as a list of calendars shows it. */
export interface CatalogView {
	name: string
	/** Whether the view has reminder rules (`entryReminders`) that give any reminder. */
	hasReminderRules: boolean
}

/**
 * @description A base's calendar views, in the base's order; views without a name are left out (they
 * can't be chosen or brought in by name).
 * @param parsed - the `.base` file as parsed from YAML (the server's JSON of it on the phone)
 * @param calendarTypes - the calendar views' type ids
 * @param reminderKey - the option the reminder rules are saved in
 * @returns empty for a base with none, or anything that isn't a base
 */
export function calendarViewsOf(parsed: unknown, calendarTypes: readonly string[] = CALENDAR_TYPES, reminderKey = REMINDER_RULES_KEY): CatalogView[] {
	const views = (parsed as { views?: unknown } | null)?.views
	if (!Array.isArray(views)) return []
	return views
		.filter((view): view is Record<string, unknown> => !!view && typeof view === 'object' && calendarTypes.includes((view as { type?: unknown }).type as string))
		.filter((view) => typeof view.name === 'string' && view.name)
		.map((view) => ({ name: view.name as string, hasReminderRules: readReminderRules(view[reminderKey]).some((rule) => rule.reminders.length > 0) }))
}

/**
 * @description A base's view by name, as parsed; the first view for an empty name (as a brought-in
 * calendar without `#View` means).
 * @param parsed - the `.base` file as parsed from YAML
 * @param name - the view's name; empty for the first
 * @returns null when the base has no such view
 */
export function viewIn(parsed: unknown, name: string): Record<string, unknown> | null {
	const views = (parsed as { views?: unknown } | null)?.views
	if (!Array.isArray(views)) return null
	const objects = views.filter((view): view is Record<string, unknown> => !!view && typeof view === 'object')
	return (name ? objects.find((view) => view.name === name) : objects[0]) ?? null
}
