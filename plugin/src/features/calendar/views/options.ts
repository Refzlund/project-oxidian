/*
	──────────────────────────────
	        View options
	──────────────────────────────
	The options each calendar view offers in the Bases view menu, saved in the `.base` file, and how
	they are read back. Defaults apply when the file doesn't say.

	→ KEY: the option KEYS are what the `.base` file stores; renaming one forgets every saved choice.
	→ Which events a view shows is its base's filter; nothing here hides events. "Colour by" picks a
	  property (Obsidian's own property picker: a note property, `file.folder`, a formula); each of its
	  values gets a steady colour. Unset, the vault's Settings → Calendar → Colour by applies.
	→ The Properties group overrides the vault's property lists (Settings → Calendar → Property names)
	  for this view: one list per field, empty = the vault's. The view reads its notes AND writes its
	  edits with the result. Calendar Bases' own `startDate`/`endDate` keys (`note.start date`) count as
	  the Start and End lists when those are empty, so a base set up for that plugin keeps working.
*/

import { PROP, propertyNames, type CalendarSettings, type Field, type PropertyNames } from '@oxidian/calendar'
import type { WeekStart } from './weeks'

/** Which of the three views. */
export type CalendarKind = 'month' | 'week' | 'schedule'

/** Option keys in the `.base` file. */
export const OPTION = {
	weekStart: 'weekStart',
	weekNumbers: 'weekNumbers',
	clock: 'clock',
	days: 'days',
	firstHour: 'firstHour',
	weekHeadings: 'weekHeadings',
	colorBy: 'colorBy',
	propertiesPrefix: 'properties:',
	/** Calendar Bases' keys, read only: a property id such as `note.start date`. */
	legacyStart: 'startDate',
	legacyEnd: 'endDate'
} as const

/**
 * The fields a view can override. The ones people name their own way, or that other calendar plugins
 * name differently. The rest (`Repeat Until`, `Repeat Pauses`, `Repeat Changes`, `Repeat Of`, `Time Zone`,
 * `Ink`) are Oxidian's own bookkeeping, written by Oxidian beside the fields above; they follow the
 * vault's lists (Settings), so a view never splits one event's repeat across two names.
 */
export const VIEW_FIELDS: readonly Field[] = ['start', 'end', 'title', 'repeat', 'location', 'reminders', 'color']

/** The options as a view uses them. */
export interface ViewOptions {
	weekStart: WeekStart
	weekNumbers: boolean
	/** True for a 12-hour clock. */
	hour12: boolean
	/** Week view: days across; null when the base doesn't say (then the width decides). */
	days: 1 | 3 | 5 | 7 | null
	/** Week view: the hour scrolled to the top when it opens. */
	firstHour: number
	/** Schedule: a heading for every week, including weeks with nothing in them. */
	weekHeadings: boolean
	/** The property this view colours its events by (a Bases property id, `note.Project`); null: the vault's choice. */
	colorBy: string | null
	/** The property lists this view reads its notes with and writes its edits with. */
	names: PropertyNames
}

/** One Bases option, as far as this file builds them (mirrors Obsidian's `BasesOptions`). */
export type LeafSpec =
	| { type: 'dropdown'; key: string; displayName: string; default: string; options: Record<string, string> }
	| { type: 'toggle'; key: string; displayName: string; default: boolean }
	| { type: 'slider'; key: string; displayName: string; default: number; min: number; max: number; step: number }
	| { type: 'multitext'; key: string; displayName: string; default: string[] }
	| { type: 'property'; key: string; displayName: string; placeholder: string }

/** An option or a collapsible group of them (mirrors Obsidian's `BasesAllOptions`). */
export type OptionSpec = LeafSpec | { type: 'group'; displayName: string; items: LeafSpec[] }

/**
 * @description The options a view offers.
 * @param kind - which view
 */
export function optionSpecs(kind: CalendarKind): OptionSpec[] {
	const out: OptionSpec[] = []
	if (kind === 'week') {
		out.push({ type: 'dropdown', key: OPTION.days, displayName: 'Days shown', default: 'auto', options: { auto: 'Fit the width', '1': '1 day', '3': '3 days', '5': 'Working week (5 days)', '7': 'Week (7 days)' } })
		out.push({ type: 'slider', key: OPTION.firstHour, displayName: 'First hour shown', default: 7, min: 0, max: 23, step: 1 })
	}
	out.push({ type: 'dropdown', key: OPTION.weekStart, displayName: 'Week starts on', default: 'monday', options: { monday: 'Monday', sunday: 'Sunday', saturday: 'Saturday' } })
	if (kind !== 'schedule') out.push({ type: 'toggle', key: OPTION.weekNumbers, displayName: 'Show week numbers', default: true })
	if (kind === 'schedule') out.push({ type: 'toggle', key: OPTION.weekHeadings, displayName: 'Week headings', default: false })
	out.push({ type: 'dropdown', key: OPTION.clock, displayName: 'Clock', default: 'auto', options: { auto: 'As in Settings → Calendar', '24': '24-hour', '12': '12-hour' } })
	out.push({ type: 'property', key: OPTION.colorBy, displayName: 'Colour by', placeholder: 'As in Settings → Calendar' })
	out.push({
		type: 'group',
		displayName: 'Properties',
		items: VIEW_FIELDS.map((field) => ({ type: 'multitext' as const, key: `${OPTION.propertiesPrefix}${field}`, displayName: PROP[field], default: [] }))
	})
	return out
}

/** A saved list of property names: a list, or text with commas from a hand-edited file. */
function namesIn(value: unknown): string[] {
	const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
	return items.map((item) => (typeof item === 'string' || typeof item === 'number' ? String(item).trim() : '')).filter(Boolean)
}

/**
 * @description The property a Calendar Bases `startDate`/`endDate` names: `note.start date` → `start date`.
 * A file or formula property (`file.ctime`, `formula.x`) isn't a note property, so it gives nothing.
 */
export function legacyProperty(value: unknown): string | null {
	if (typeof value !== 'string' || !value.trim()) return null
	const id = value.trim()
	if (/^(?:file|formula)\./i.test(id)) return null
	return id.replace(/^note\./i, '').trim() || null
}

/**
 * @description The lists a view uses: its own Properties options over the vault's (see the file header).
 * @param get - `BasesViewConfig.get`
 * @param settings - the Calendars note, for the vault's lists
 */
export function viewNames(get: (key: string) => unknown, settings: CalendarSettings): PropertyNames {
	const overrides: Partial<Record<Field, string[]>> = {}
	for (const field of VIEW_FIELDS) overrides[field] = namesIn(get(`${OPTION.propertiesPrefix}${field}`))
	const legacy = { start: legacyProperty(get(OPTION.legacyStart)), end: legacyProperty(get(OPTION.legacyEnd)) }
	for (const field of ['start', 'end'] as const) {
		const name = legacy[field]
		if (name && !overrides[field]?.length) overrides[field] = [name]
	}
	return propertyNames(overrides, propertyNames(settings.propertyNames))
}

/**
 * @description Reads the options back from the base.
 * @param get - `BasesViewConfig.get`: a saved value, or undefined/null when unset
 * @param settings - the Calendars note, for the vault's property lists
 * @param defaultHour12 - the 12-hour choice when the base says "auto": Settings → Calendar → Clock, which
 *   itself follows Obsidian's language when set to auto
 */
export function readOptions(get: (key: string) => unknown, settings: CalendarSettings, defaultHour12: boolean): ViewOptions {
	const weekStartText = String(get(OPTION.weekStart) ?? 'monday').toLowerCase()
	const weekStart: WeekStart = weekStartText === 'sunday' ? 7 : weekStartText === 'saturday' ? 6 : 1
	const clock = String(get(OPTION.clock) ?? 'auto')
	const daysValue = Number(get(OPTION.days))
	const days = daysValue === 1 || daysValue === 3 || daysValue === 5 || daysValue === 7 ? daysValue : null
	const hour = Number(get(OPTION.firstHour))
	const colorBy = get(OPTION.colorBy)
	return {
		weekStart,
		weekNumbers: !isOff(get(OPTION.weekNumbers)),
		hour12: clock === '12' ? true : clock === '24' ? false : defaultHour12,
		days,
		firstHour: Number.isFinite(hour) && get(OPTION.firstHour) !== null && get(OPTION.firstHour) !== undefined ? Math.min(23, Math.max(0, Math.round(hour))) : 7,
		weekHeadings: get(OPTION.weekHeadings) === true || get(OPTION.weekHeadings) === 'true',
		colorBy: typeof colorBy === 'string' && colorBy.trim() ? colorBy.trim() : null,
		names: viewNames(get, settings)
	}
}

/**
 * @description Whether two readings of the options are the same. A view re-reads its options on every
 * data update; keeping the old object when nothing changed keeps the occurrence cache, which is
 * rebuilt whenever the options object is replaced. The lists are compared
 * by value, in `FIELDS` order (which `propertyNames` always builds them in).
 */
export function sameOptions(a: ViewOptions, b: ViewOptions): boolean {
	return (
		a.weekStart === b.weekStart &&
		a.weekNumbers === b.weekNumbers &&
		a.hour12 === b.hour12 &&
		a.days === b.days &&
		a.firstHour === b.firstHour &&
		a.weekHeadings === b.weekHeadings &&
		a.colorBy === b.colorBy &&
		JSON.stringify(a.names) === JSON.stringify(b.names)
	)
}

/** A saved toggle that is off (`false`, or the text "false" from a hand-edited file). */
const isOff = (value: unknown): boolean => value === false || value === 'false'

/**
 * @description The days the week view shows when the base doesn't say: one on a phone held upright,
 * three on a narrow pane, otherwise the whole week.
 * @param width - the view's width in pixels
 */
export function daysForWidth(width: number): 1 | 3 | 7 {
	if (width > 0 && width < 380) return 1
	if (width > 0 && width < 700) return 3
	return 7
}
