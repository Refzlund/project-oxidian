/*
	──────────────────────────────
	        View options
	──────────────────────────────
	The options a calendar view saves in its `.base` file, and how they are read back. Defaults apply
	when the file doesn't say. Shared by the plugin (which reads them through Bases' `config.get`) and
	the companion app (which reads the view's object as parsed from the `.base` YAML); the plugin keeps
	the option MENU (its options.ts), which only Obsidian shows.

	→ KEY: the option KEYS are what the `.base` file stores; renaming one forgets every saved choice.
	→ Which events a view shows is its base's filter; nothing here hides events. "Colour by" picks a
	  property (Obsidian's own property picker: a note property, `file.folder`, a formula); each of its
	  values gets a steady colour. Unset, the vault's Settings → Calendar → Colour by applies.
	→ The Properties group overrides the vault's property lists (Settings → Calendar → Property names)
	  for this view: one list per field, empty = the vault's. The view reads its notes AND writes its
	  edits with the result. Calendar Bases' own `startDate`/`endDate` keys (`note.start date`) count as
	  the Start and End lists when those are empty, so a base set up for that plugin keeps working.
	→ "Repeat every entry" and "Stop at" repeat every entry of the view (pattern.ts); "Bring in
	  calendars" shows other bases' calendar views' entries beside this view's own (includes.ts), one
	  list item per calendar, written `path/to/Base.base#View`.
*/

import type { CalendarSettings } from '../calendars'
import { propertyNames, type Field, type PropertyNames } from '../property-names'
import { readIncludes, type Include } from './includes'
import { notePropertyOf, readPattern, type Pattern } from './pattern'

/** Which layout a calendar shows; switched in its toolbar. */
export type CalendarMode = 'day' | 'week' | 'month' | 'schedule'

/** The first day of the week as an ISO weekday: Monday 1, Saturday 6, Sunday 7. */
export type WeekStart = 1 | 6 | 7

/** Every layout, in the switcher's order, with its name there. */
export const MODES: readonly { mode: CalendarMode; name: string }[] = [
	{ mode: 'day', name: 'Day' },
	{ mode: 'week', name: 'Week' },
	{ mode: 'month', name: 'Month' },
	{ mode: 'schedule', name: 'Schedule' }
]

/** A saved layout name, or null for anything else. */
export function modeOf(value: unknown): CalendarMode | null {
	return MODES.find((m) => m.mode === value)?.mode ?? null
}

/** Option keys in the `.base` file. */
export const OPTION = {
	/** The layout the calendar opens on in a new tab. */
	mode: 'mode',
	weekStart: 'weekStart',
	weekNumbers: 'weekNumbers',
	clock: 'clock',
	days: 'days',
	firstHour: 'firstHour',
	weekHeadings: 'weekHeadings',
	colorBy: 'colorBy',
	repeatAll: 'repeatAll',
	repeatUntil: 'repeatUntil',
	bringIn: 'bringIn',
	/** The first version's single choice (2026-12-16), read and moved into `bringIn` by the view. */
	legacyIncludeBase: 'includeBase',
	legacyIncludeView: 'includeView',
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
	/** The layout a new tab opens on ("Opens on"); a tab then keeps its own (the plugin's mode-memory.ts). */
	mode: CalendarMode
	weekStart: WeekStart
	weekNumbers: boolean
	/** True for a 12-hour clock. */
	hour12: boolean
	/** Week layout: days across; null when the base doesn't say (then the width decides). The Day layout shows one. */
	days: 3 | 5 | 7 | null
	/** Day and Week layouts: the hour scrolled to the top when it opens. */
	firstHour: number
	/** Schedule layout: a heading for every week, including weeks with nothing in them. */
	weekHeadings: boolean
	/** The property this view colours its events by (a Bases property id, `note.Project`); null: the vault's choice. */
	colorBy: string | null
	/** The property lists this view reads its notes with and writes its edits with. */
	names: PropertyNames
	/** How this view repeats every entry that doesn't repeat by itself; null for not at all. */
	pattern: Pattern | null
	/** Other calendars whose entries this view shows too, in the list's order. */
	includes: Include[]
}

/**
 * @description A reader of a view's saved options, from either shape a caller has: Bases' `config.get`
 * (the plugin), or the view's object as parsed from the `.base` file's `views:` list (the app).
 * @param view - the reader itself, or the view's object (its keys as saved: `properties:start`, `repeatAll`, …)
 */
export function optionReader(view: Record<string, unknown> | ((key: string) => unknown)): (key: string) => unknown {
	if (typeof view === 'function') return view
	return (key) => (Object.hasOwn(view, key) ? view[key] : undefined)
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
	return notePropertyOf(value.trim())
}

/**
 * @description The lists a view uses: its own Properties options over the vault's (see the file header).
 * @param get - the view's saved options (`optionReader`)
 * @param settings - the Calendars note, for the vault's lists
 */
export function viewNames(get: (key: string) => unknown, settings: Pick<CalendarSettings, 'propertyNames'>): PropertyNames {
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
 * @param get - the view's saved options (`optionReader`): a saved value, or undefined/null when unset
 * @param settings - the Calendars note, for the vault's property lists
 * @param defaultHour12 - the 12-hour choice when the base says "auto": Settings → Calendar → Clock, which
 *   itself follows Obsidian's language when set to auto
 */
export function readOptions(get: (key: string) => unknown, settings: Pick<CalendarSettings, 'propertyNames'>, defaultHour12: boolean): ViewOptions {
	const weekStartText = String(get(OPTION.weekStart) ?? 'monday').toLowerCase()
	const weekStart: WeekStart = weekStartText === 'sunday' ? 7 : weekStartText === 'saturday' ? 6 : 1
	const clock = String(get(OPTION.clock) ?? 'auto')
	const daysValue = Number(get(OPTION.days))
	// → 1 is the old week view's "1 day", now the Day layout (view-types.ts): Week then fits the width.
	const days = daysValue === 3 || daysValue === 5 || daysValue === 7 ? daysValue : null
	const hour = Number(get(OPTION.firstHour))
	const colorBy = get(OPTION.colorBy)
	return {
		mode: modeOf(get(OPTION.mode)) ?? 'month',
		weekStart,
		weekNumbers: !isOff(get(OPTION.weekNumbers)),
		hour12: clock === '12' ? true : clock === '24' ? false : defaultHour12,
		days,
		firstHour: Number.isFinite(hour) && get(OPTION.firstHour) !== null && get(OPTION.firstHour) !== undefined ? Math.min(23, Math.max(0, Math.round(hour))) : 7,
		weekHeadings: get(OPTION.weekHeadings) === true || get(OPTION.weekHeadings) === 'true',
		colorBy: typeof colorBy === 'string' && colorBy.trim() ? colorBy.trim() : null,
		names: viewNames(get, settings),
		pattern: readPattern(get(OPTION.repeatAll), get(OPTION.repeatUntil)),
		includes: readIncludes(get(OPTION.bringIn), get(OPTION.legacyIncludeBase), get(OPTION.legacyIncludeView))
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
		a.mode === b.mode &&
		a.weekStart === b.weekStart &&
		a.weekNumbers === b.weekNumbers &&
		a.hour12 === b.hour12 &&
		a.days === b.days &&
		a.firstHour === b.firstHour &&
		a.weekHeadings === b.weekHeadings &&
		a.colorBy === b.colorBy &&
		JSON.stringify(a.names) === JSON.stringify(b.names) &&
		JSON.stringify(a.pattern) === JSON.stringify(b.pattern) &&
		JSON.stringify(a.includes) === JSON.stringify(b.includes)
	)
}

/** A saved toggle that is off (`false`, or the text "false" from a hand-edited file). */
const isOff = (value: unknown): boolean => value === false || value === 'false'
