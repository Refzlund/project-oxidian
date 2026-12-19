/*
	──────────────────────────────
	    The entries a view shows
	──────────────────────────────
	Turns the notes a calendar view's base lets through into the entries it draws: each read with the
	view's property lists, dressed by its Style rules, given its reminder rules' reminders and its
	"Colour by" value, and repeated by its pattern. One pipeline for the plugin (which gets the notes
	from Bases and their properties from Obsidian's cache) and the companion app (which gets both from
	the server as JSON); the app's Kotlin port mirrors it and is tested on examples.json's `views`.

	→ KEY: what only Obsidian can answer (Bases' value of `file.*` or a formula) arrives as a callback
	  on each note; without one (the phone), a formula the server worked out is read from the note's
	  properties, where the server puts `formula.X` (`answeredValue`), the six file properties a path says
	  from the path (`fileValue`), and anything else has no value.
	→ Which notes reach here is the base's filter (Bases' job, or the server's); nothing here filters.
*/

import { colorOf as engineColorOf, colorValue, type CalendarSettings } from '../calendars'
import { prop, type CalEvent } from '../event'
import { readEventIn, type Field, type PropertyNames } from '../property-names'
import type { Reminder } from '../reminders'
import { withPattern, type Pattern } from './pattern'
import { readReminderRules, remindersFor, type ReminderRule } from './reminder-rules'
import { readRules, styleFor, valuesOf, type EntryStyle, type StyleRule } from './style-rules'
import { optionReader, readOptions } from './view-options'
import { propertyRows, readChosenProperties, type ChosenProperty, type PropertyRow } from './view-properties'
import { limitResults, readLimit, readSort, sortValuesOf, type EntrySort, type SortKey } from './view-sort'
import { REMINDER_RULES_KEY, STYLE_KEY } from './view-types'

/** One note a view's base lets through, as a caller hands it over. */
export interface ViewNote<F> {
	/** The caller's own handle on the note, carried onto its entry unchanged (the plugin's `TFile`; the app's path). */
	file: F
	/** The note's path in the vault (`Info/People/Ada.md`); only `.md` notes can be entries. */
	path: string
	/** The note's properties as written (its frontmatter, as JSON); null or absent for a note without any. */
	properties: Record<string, unknown> | null | undefined
	/** The title used when the note's properties give none: Obsidian's `basename`. Absent: the path's file name without its extension. */
	title?: string
	/**
	 * Bases' value of a file property or formula as text (`file.name`, `formula.age`), or null for none.
	 * Absent: `answeredValue` (a formula from the properties as the server answered them, the path's file properties).
	 */
	throughBases?: (id: string) => string | null
	/**
	 * Bases' value of a file property or formula for the Sort, as a plain value of its kind: a number as a number, a
	 * true/false as one, a date as its local ISO text, anything else as its text; null for none. So 2.25 sorts before
	 * 2.5, as Obsidian sorts it. Absent: `throughBases`'s text, else `answeredSortValue` (the phone).
	 */
	sortThroughBases?: (id: string) => unknown
}

/**
 * An entry a view shows: the note's event, read with the view's lists, and what the view adds to it.
 * The plugin's `CalendarEntry` is this with `F` its `TFile` (and `from` for a brought-in calendar's).
 */
export interface ViewEntry<F> {
	file: F
	event: CalEvent
	/** The note's properties with every calendar field under its STANDARD name (`canonical`). */
	properties: Record<string, unknown>
	/** The property the note uses for each calendar field it has, as written in it. */
	keys: Partial<Record<Field, string>>
	/** The view's property lists the entry was read with; writes for it use the same. */
	names: PropertyNames
	/** The note's value of the property it is coloured by (`viewColorValue`); null for none. */
	colorValue: string | null
	/** What the view's Style rules do to it; null when nothing. */
	style: EntryStyle | null
	/** The reminders the view's reminder rules give it, in addition to the note's own; empty for none. */
	ruleReminders: Reminder[]
	/** Set when it repeats only because the view repeats every entry: the rule in words. Read-only then. */
	pattern?: string
	/** Its place in the view's Sort, which orders it among entries starting at the same moment; absent when the view has no Sort. */
	sort?: EntrySort
	/** The view's chosen Properties it has a value for, as its pop-up shows them; absent when there are none. */
	propertyRows?: PropertyRow[]
}

/** What a view's options say about reading its entries (the parts of `ViewOptions` and its rules that matter here). */
export interface ViewSetup {
	/** The view's property lists (`ViewOptions.names`). */
	names: PropertyNames
	/** "Repeat every entry" and "Stop at"; null for none. */
	pattern: Pattern | null
	/** The view's Colour by (a Bases property id); null for the vault's. */
	colorBy: string | null
	/** Its Style rules, in order. */
	styles: readonly StyleRule[]
	/** Its reminder rules, in order. */
	reminderRules: readonly ReminderRule[]
	/** Its Sort (`view-sort.ts`); absent or empty for none. */
	sort?: readonly SortKey[]
	/**
	 * Its Limit, applied here (after its Sort, as Obsidian does); absent or null for none. The plugin leaves it
	 * out: Bases has applied it before the view sees its notes.
	 */
	limit?: number | null
	/** The properties its Properties menu picked, shown on each entry's pop-up (`view-properties.ts`); absent for none. */
	chosenProperties?: readonly ChosenProperty[]
}

/**
 * @description A view's setup from its saved options.
 * @param view - the view's object as parsed from the `.base` file (`viewIn`), or a reader of its options (Bases' `config.get`)
 * @param settings - the Calendars note, for the vault's property lists
 * @param displayNames - the base's own names for its properties (`displayNamesOf`), for the chosen Properties' names
 */
export function readViewSetup(view: Record<string, unknown> | ((key: string) => unknown), settings: Pick<CalendarSettings, 'propertyNames'>, displayNames: Readonly<Record<string, string>> = {}): ViewSetup {
	const get = optionReader(view)
	// The 12-hour choice says nothing about entries; any value does.
	const options = readOptions(get, settings, false)
	return {
		names: options.names,
		pattern: options.pattern,
		colorBy: options.colorBy,
		styles: readRules(get(STYLE_KEY)),
		reminderRules: readReminderRules(get(REMINDER_RULES_KEY)),
		sort: readSort(get('sort')),
		limit: readLimit(get('limit')),
		chosenProperties: readChosenProperties(get('order'), displayNames)
	}
}

/** A path's file name (`a/Ada.md` → `Ada.md`). */
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** A file name's extension, without the dot; empty for none (a leading dot starts no extension). */
const extensionOf = (name: string): string => (name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1) : '')

/** A file name without its extension. */
const withoutExtension = (name: string): string => (name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name)

/**
 * @description The value of a file property that the note's path says, as Obsidian 1.15's Bases gives it as
 * text: `file.name` (a note's name without `.md`, `Ada`; any other file keeps its extension, `cat.png`),
 * `file.fullname` (`Ada.md`), `file.basename` (`Ada`), `file.path`, `file.folder` (`People`; `/` at the
 * vault's root), `file.ext` (`md`). The property's name is read in any letter case (`file.Name`).
 * → NOTE: the same reading as the server's lenient subscriptions (packages/filters evaluate.ts `fileField`
 *   with `obsidian`), so the phone's conditions and its view subscriptions agree.
 * @param path - the note's path
 * @param id - the property, as Bases names it
 * @returns null for any other property (another file property, a formula, a note property)
 */
export function fileValue(path: string, id: string): string | null {
	const name = nameOf(path)
	switch (id.toLowerCase()) {
		case 'file.name':
			// Obsidian's TFile.getShortName(): the basename for a Markdown file, the whole name for any other.
			return extensionOf(name) === 'md' ? withoutExtension(name) : name
		case 'file.fullname':
			return name
		case 'file.basename':
			return withoutExtension(name)
		case 'file.path':
			return path
		case 'file.folder':
			return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/'
		case 'file.ext':
			return extensionOf(name)
	}
	return null
}

/** The file properties `fileValue` reads from a path, which a caller without Bases can still answer. */
export const PATH_FILE_PROPERTIES: readonly string[] = ['file.name', 'file.fullname', 'file.basename', 'file.path', 'file.folder', 'file.ext']

/**
 * A base's formula as a Bases property id (`formula.age`): what the server works out when a subscription names it. In
 * lower case only, as the server reads it (`formulaProps` in server/src/core/subscriptions.ts): it takes `Formula.x`
 * for a note property, so the phone mustn't count on an answer for it.
 */
export const isFormulaId = (id: string): boolean => id.startsWith('formula.') && id.length > 'formula.'.length

/**
 * @description A formula's value, as the server answers it (plain JSON: text, a number, yes/no, a list of those, or
 * null; a date as its text, a link as its `[[…]]` text), as text the way Bases prints it: a list as its items joined
 * with `, `. Null for none (null, an empty list, anything else).
 * @example formulaText(36) === '36'
 * @example formulaText(['a', 2, true]) === 'a, 2, true'
 */
export function formulaText(value: unknown): string | null {
	if (typeof value === 'string') return value
	if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null
	if (typeof value === 'boolean') return String(value)
	if (Array.isArray(value)) {
		const items = value.filter((item) => item !== null && item !== undefined && typeof item !== 'object').map((item) => formulaText(item) ?? '')
		return items.length ? items.join(', ') : null
	}
	return null
}

/**
 * @description Bases' value of a file property or formula as the phone has it, without Obsidian: a formula the view's
 * subscription asked the server for (server 0.1.36+ answers `formula.X` in the note's properties, `formulaText`),
 * else a file property the path says (`fileValue`). An older server answers no formula, which then has no value.
 * @param properties - the note's properties as the server sent them
 * @param path - the note's path
 * @param id - the property, as Bases names it
 */
export function answeredValue(properties: Record<string, unknown>, path: string, id: string): string | null {
	if (isFormulaId(id)) return Object.hasOwn(properties, id) ? formulaText(properties[id]) : null
	return fileValue(path, id)
}

/**
 * @description As `answeredValue`, for a Sort: a formula keeps the kind the server sent it as (a number stays a number,
 * so 2.25 sorts before 2.5 as Obsidian sorts it; a date is the local text the server sends), where `answeredValue`
 * gives the text Bases prints.
 */
export function answeredSortValue(properties: Record<string, unknown>, path: string, id: string): unknown {
	if (isFormulaId(id)) return Object.hasOwn(properties, id) ? properties[id] : null
	return fileValue(path, id)
}

/**
 * @description The note's value of the property events are coloured by: the view's Colour by, else the
 * vault's (Settings → Calendar). A note property is read from the note itself, so a list gives its first
 * item; a file property or formula (`file.folder`) is read through Bases.
 * @param colorBy - the view's Colour by; null for the vault's
 * @param vaultColorBy - the Calendars note's Colour by (a bare property name); null for none
 * @param properties - the note's properties as written
 * @param throughBases - Bases' text for a file property or formula, or null for none
 */
export function viewColorValue(colorBy: string | null, vaultColorBy: string | null, properties: Record<string, unknown>, throughBases: (id: string) => string | null): string | null {
	if (!colorBy) return vaultColorBy ? colorValue(prop(properties, vaultColorBy)) : null
	if (/^note\./i.test(colorBy)) return colorValue(prop(properties, colorBy.slice(5)))
	const text = throughBases(colorBy)
	return text && text !== 'null' ? colorValue(text) : null
}

/**
 * @description The colour an event is drawn in: its note's own `Color`, else its Style rules' colour, else the colour of its "Colour by"
 * value (`colorValue`), else the Calendars note's default colour.
 * @param settings - the Calendars note, for the default colour
 * @param entry - the event and its value to colour by
 */
export function eventColor(settings: Pick<CalendarSettings, 'defaultColor'>, entry: { event: Pick<CalEvent, 'color'>; colorValue?: string | null; style?: EntryStyle | null }): string {
	// A Style rule's colour comes after the note's own Color and before the Colour by value.
	const ruled = entry.style?.color
	if (ruled && !entry.event.color?.trim()) return ruled
	return engineColorOf(entry.event.color, entry.colorValue ?? null, settings.defaultColor)
}

/**
 * @description The entries a view shows of its own notes, in the notes' order: each `.md` note with a
 * readable start, read with the view's lists, styled, given its rule reminders and colour value, and
 * repeated by the view's pattern. Notes without properties or a start aren't events and are skipped.
 * With a Limit in the setup, only the notes it keeps are read (`limitResults`), in the Sort's order:
 * Obsidian limits its results, notes that aren't events included, before a view sees them.
 * @param notes - the notes the view's base lets through
 * @param setup - the view's setup (`readViewSetup`)
 * @param vaultColorBy - the Calendars note's Colour by (`settings.colorBy`), used when the view has none
 * @example
 * // The phone: notes and the base as JSON from the server, the Calendars note's properties too.
 * const settings = readCalendarSettings(calendarsNote.props)
 * const view = viewIn(base.props, 'Birthdays')
 * const entries = view
 *   ? viewEntries(items.map((item) => ({ file: item.path, path: item.path, properties: item.props })), readViewSetup(view, settings), settings.colorBy)
 *   : []
 */
export function viewEntries<F>(notes: Iterable<ViewNote<F>>, setup: ViewSetup, vaultColorBy: string | null): ViewEntry<F>[] {
	const throughBasesOf = (note: ViewNote<F>) => note.throughBases ?? ((id: string) => answeredValue(note.properties ?? {}, note.path, id))
	// A Sort reads a value of its kind, a number as a number: Bases' (`sortThroughBases`), or the server's answer.
	const sortedThroughBasesOf = (note: ViewNote<F>) => note.sortThroughBases ?? note.throughBases ?? ((id: string) => answeredSortValue(note.properties ?? {}, note.path, id))
	const sortKeys = setup.sort ?? []
	const limit = setup.limit ?? null
	const kept = limit ? limitResults([...notes], sortKeys, limit, (note, keys) => sortValuesOf(keys, note.properties ?? {}, sortedThroughBasesOf(note))) : notes
	const entries: ViewEntry<F>[] = []
	for (const note of kept) {
		const name = nameOf(note.path)
		if (extensionOf(name) !== 'md') continue
		const properties = note.properties
		if (!properties) continue
		const read = readEventIn(properties, note.title ?? withoutExtension(name), setup.names)
		if (!read) continue
		const throughBases = throughBasesOf(note)
		const values = (id: string) => valuesOf(properties, id, throughBases)
		const entry: ViewEntry<F> = {
			file: note.file,
			event: read.event,
			properties: read.canonical.properties,
			keys: read.canonical.keys,
			names: setup.names,
			colorValue: viewColorValue(setup.colorBy, vaultColorBy, properties, throughBases),
			style: setup.styles.length ? styleFor(setup.styles, values) : null,
			ruleReminders: setup.reminderRules.length ? remindersFor(setup.reminderRules, values) : []
		}
		// Only when the view has them, so an entry of a view without a Sort or Properties is as before.
		if (sortKeys.length) entry.sort = { keys: sortKeys, values: sortValuesOf(sortKeys, properties, sortedThroughBasesOf(note)) }
		const rows = setup.chosenProperties?.length ? propertyRows(setup.chosenProperties, properties, throughBases, setup.names) : []
		if (rows.length) entry.propertyRows = rows
		entries.push(withPattern(entry, setup.pattern, properties))
	}
	return entries
}

/**
 * @description A view's own entries followed by its brought-in calendars' (includes.ts), in the list's
 * order; a note shown twice is shown once, as the first to show it reads it.
 * @param own - the view's own entries
 * @param broughtIn - each brought-in calendar's entries, in the "Bring in calendars" list's order
 * @param pathOf - an entry's note path
 */
export function withBroughtIn<E>(own: readonly E[], broughtIn: Iterable<readonly E[]>, pathOf: (entry: E) => string): E[] {
	const out = [...own]
	const shown = new Set(own.map(pathOf))
	for (const brought of broughtIn) {
		for (const entry of brought) {
			const path = pathOf(entry)
			if (shown.has(path)) continue
			shown.add(path)
			out.push(entry)
		}
	}
	return out
}
