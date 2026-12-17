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
	→ "Repeat every entry" and "Stop at" repeat every entry of the view (pattern.ts); "Bring in
	  calendars" shows other bases' calendar views' entries beside this view's own (include.ts), one
	  list item per calendar, written `path/to/Base.base#View`.
*/

import { PROP, propertyNames, type CalendarSettings, type Field, type PropertyNames } from '@oxidian/calendar'
import { readPattern, type Pattern } from './pattern'
import type { WeekStart } from './weeks'

/** Which layout a calendar shows; switched in its toolbar (mode-menu.ts). */
export type CalendarMode = 'day' | 'week' | 'month' | 'schedule'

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
	/** The layout a new tab opens on ("Opens on"); a tab then keeps its own (mode-memory.ts). */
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

/** A calendar view in another base, brought into this one. */
export interface Include {
	/** The `.base` file, as the list item holds it: a path or a link (`People/Family.base`, `[[Family]]`). */
	base: string
	/** Its view's name; empty for the base's first view. */
	view: string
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
 * @description The options a calendar view offers: every layout's, as one view switches between them.
 */
export function optionSpecs(): OptionSpec[] {
	const out: OptionSpec[] = []
	out.push({ type: 'dropdown', key: OPTION.mode, displayName: 'Opens on', default: 'month', options: Object.fromEntries(MODES.map((m) => [m.mode, m.name])) })
	out.push({ type: 'dropdown', key: OPTION.weekStart, displayName: 'Week starts on', default: 'monday', options: { monday: 'Monday', sunday: 'Sunday', saturday: 'Saturday' } })
	out.push({ type: 'toggle', key: OPTION.weekNumbers, displayName: 'Show week numbers', default: true })
	out.push({ type: 'dropdown', key: OPTION.days, displayName: 'Days in the week layout', default: 'auto', options: { auto: 'Fit the width', '3': '3 days', '5': 'Working week (5 days)', '7': 'Week (7 days)' } })
	out.push({ type: 'slider', key: OPTION.firstHour, displayName: 'First hour shown', default: 7, min: 0, max: 23, step: 1 })
	out.push({ type: 'toggle', key: OPTION.weekHeadings, displayName: 'Week headings in the schedule', default: false })
	out.push({ type: 'dropdown', key: OPTION.clock, displayName: 'Clock', default: 'auto', options: { auto: 'As in Settings → Calendar', '24': '24-hour', '12': '12-hour' } })
	out.push({ type: 'property', key: OPTION.colorBy, displayName: 'Colour by', placeholder: 'As in Settings → Calendar' })
	out.push({
		type: 'group',
		displayName: 'Properties',
		items: VIEW_FIELDS.map((field) => ({ type: 'multitext' as const, key: `${OPTION.propertiesPrefix}${field}`, displayName: PROP[field], default: [] }))
	})
	out.push({
		type: 'group',
		displayName: 'Repeat every entry',
		items: [
			{ type: 'dropdown', key: OPTION.repeatAll, displayName: 'Repeat', default: '', options: REPEAT_ALL },
			{ type: 'property', key: OPTION.repeatUntil, displayName: 'Stop at', placeholder: 'Never' }
		]
	})
	out.push({
		type: 'group',
		displayName: BRING_IN_GROUP,
		items: [{ type: 'multitext', key: OPTION.bringIn, displayName: BRING_IN_LABEL, default: [] }]
	})
	return out
}

/**
 * The "Repeat every entry" choices. The saved value IS the rule in words, so a hand-edited base can hold
 * any rule `Repeat` understands ("Every 2 years").
 */
const REPEAT_ALL: Record<string, string> = { '': "Don't", 'Every year': 'Every year', 'Every month': 'Every month', 'Every week': 'Every week', 'Every day': 'Every day' }

/** The "Bring in calendars" group's title and its list's label, which option-suggest.ts finds it by. */
export const BRING_IN_GROUP = 'Bring in calendars'
export const BRING_IN_LABEL = 'Calendars'

/**
 * @description One "Bring in calendars" item as text: `path/to/Base.base#View`, or the path alone for
 * the base's first view.
 */
export const includeText = (include: Include): string => (include.view ? `${include.base}#${include.view}` : include.base)

/** One list item read back: everything after the LAST `#` is the view (a path may hold `#` in a folder name). */
export function readIncludeText(text: string): Include | null {
	const trimmed = text.trim().replace(/^!?\[\[|\]\]$/g, '')
	if (!trimmed) return null
	const hash = trimmed.lastIndexOf('#')
	if (hash < 0) return { base: trimmed, view: '' }
	const base = trimmed.slice(0, hash).trim()
	return base ? { base, view: trimmed.slice(hash + 1).trim() } : null
}

/**
 * @description The calendars a view brings in: its list, then the first version's single choice if it
 * still has one, each once.
 * @param list - the saved `bringIn` list
 * @param legacyBase - the first version's `includeBase`
 * @param legacyView - the first version's `includeView`
 */
export function readIncludes(list: unknown, legacyBase: unknown, legacyView: unknown): Include[] {
	const items = (Array.isArray(list) ? list : typeof list === 'string' ? [list] : []).map((item) => (typeof item === 'string' ? readIncludeText(item) : null))
	const legacy = typeof legacyBase === 'string' && legacyBase.trim() ? { base: legacyBase.trim(), view: typeof legacyView === 'string' ? legacyView.trim() : '' } : null
	const out: Include[] = []
	for (const include of [...items, legacy]) if (include && !out.some((o) => includeText(o) === includeText(include))) out.push(include)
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
	// → 1 is the old week view's "1 day", now the Day layout (view-type-migration.ts): Week then fits the width.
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
