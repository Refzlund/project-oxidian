/*
	──────────────────────────────
	   Editing the Calendars note
	──────────────────────────────
	The settings tab's calendar section works on a copy of the note's contents (`CalendarSettings`) and
	writes its properties back after each change. Pure, so every change is tested without Obsidian.

	→ Colours are written WITHOUT "#": see the engine's calendars.ts.
	→ A `Calendars:` list from before named calendars were dropped is never written or removed here: it is
	  the user's data, and it only matters until the default reminders are saved once.
	→ `Property Names` entries (`Start: Start, Start Date`) must reach the YAML QUOTED: an unquoted
	  `- Start: Start, Start Date` is a map, not a text. They are handed to Obsidian as strings, and its
	  YAML writer quotes any text holding ": " (a hand edit must quote them itself).
	→ An entry the engine can't read (no known field) is written back as it was.
*/

import {
	FIELDS,
	formatNamesEntry,
	formatReminder,
	listOf,
	parseNamesEntries,
	parseReminder,
	prop,
	SETTINGS_PROP,
	type CalendarSettings,
	type Field,
	type Reminder
} from '@oxidian/calendar'

/** A deep copy, so the engine's shared `DEFAULT_SETTINGS` is never changed in place. */
export function cloneSettings(settings: CalendarSettings): CalendarSettings {
	return {
		folders: [...settings.folders],
		newEventsFolder: settings.newEventsFolder,
		inkFolder: settings.inkFolder,
		defaultReminders: {
			timed: settings.defaultReminders.timed ? [...settings.defaultReminders.timed] : null,
			allDay: settings.defaultReminders.allDay ? [...settings.defaultReminders.allDay] : null
		},
		defaultColor: settings.defaultColor,
		colorBy: settings.colorBy,
		propertyNames: Object.fromEntries(Object.entries(settings.propertyNames).map(([field, list]) => [field, [...(list ?? [])]]))
	}
}

/** The properties written only when set, and removed from the note when not. */
export const OPTIONAL_SETTINGS = [SETTINGS_PROP.propertyNames, SETTINGS_PROP.defaultReminders, SETTINGS_PROP.defaultAllDayReminders, SETTINGS_PROP.colorBy] as const

/**
 * @description The Calendars note's properties for these settings, as written to the note.
 * @param current - the note's properties now, so `Property Names` entries the engine can't read are kept
 * @returns the properties by their fixed names. The optional ones (`OPTIONAL_SETTINGS`) only when set: the
 *   writer removes them otherwise, so a vault that never sets one never gets the property.
 */
export function settingsProperties(settings: CalendarSettings, current?: Record<string, unknown>): Record<string, string | string[]> {
	const out: Record<string, string | string[]> = {
		[SETTINGS_PROP.folders]: settings.folders.length ? settings.folders : ['Calendar'],
		[SETTINGS_PROP.newEventsFolder]: settings.newEventsFolder,
		[SETTINGS_PROP.inkFolder]: settings.inkFolder,
		[SETTINGS_PROP.defaultColor]: settings.defaultColor.replace(/^#/, '')
	}
	const { timed, allDay } = settings.defaultReminders
	if (timed) out[SETTINGS_PROP.defaultReminders] = reminderEntries(timed)
	if (allDay) out[SETTINGS_PROP.defaultAllDayReminders] = reminderEntries(allDay)
	if (settings.colorBy?.trim()) out[SETTINGS_PROP.colorBy] = settings.colorBy.trim()
	const names = namesEntries(settings, current ? listOf(prop(current, SETTINGS_PROP.propertyNames)) : [])
	if (names.length) out[SETTINGS_PROP.propertyNames] = names
	return out
}

/**
 * @description The `Property Names` list: one entry per field with a list, in `FIELDS` order, then the
 * note's entries naming no field the engine knows, unchanged.
 * @param kept - the note's entries now
 */
function namesEntries(settings: CalendarSettings, kept: readonly string[]): string[] {
	const known = FIELDS.flatMap((field) => {
		const list = settings.propertyNames[field] ?? []
		return list.length ? [formatNamesEntry(field, list)] : []
	})
	const unknown = kept.filter((entry) => !Object.keys(parseNamesEntries([entry])).length)
	return [...known, ...unknown]
}

/**
 * The fields Settings offers a list for: all but `Ink`. Handwriting notes are always written in the
 * standard names (ink/writer.ts), so a list for Ink would only ever be read, never written.
 */
export const SETTINGS_FIELDS: readonly Field[] = FIELDS.filter((field) => field !== 'ink')

/** A field's list as its settings box shows it: `Start, Start Date` ('' when the vault doesn't set one). */
export function namesText(settings: CalendarSettings, field: Field): string {
	return (settings.propertyNames[field] ?? []).join(', ')
}

/**
 * @description Sets one field's list from its settings box: names split at commas; an empty box removes
 * the field's entry (it is then read from its standard name only).
 * @param text - the box's text, `Start, Start Date`
 */
export function setNames(settings: CalendarSettings, field: Field, text: string): CalendarSettings {
	const next = cloneSettings(settings)
	const list = text
		.split(',')
		.map((name) => name.trim())
		.filter(Boolean)
	if (list.length) next.propertyNames[field] = list
	else delete next.propertyNames[field]
	return next
}

/**
 * @description Sets the default reminders of timed or all-day events.
 * @param reminders - null for the built-in defaults, `[]` for none
 */
export function setDefaultReminders(settings: CalendarSettings, allDay: boolean, reminders: Reminder[] | null): CalendarSettings {
	const next = cloneSettings(settings)
	if (allDay) next.defaultReminders.allDay = reminders
	else next.defaultReminders.timed = reminders
	return next
}

/** Default reminders as list entries: [] means "the built-in defaults", ['None'] none. */
export function reminderEntries(reminders: Reminder[] | null): string[] {
	if (reminders === null) return []
	return reminders.length ? reminders.map(formatReminder) : ['None']
}

/** The reverse of `reminderEntries`: unreadable entries are left out. */
export function remindersFromEntries(entries: readonly string[]): Reminder[] | null {
	if (!entries.length) return null
	const out: Reminder[] = []
	for (const entry of entries) {
		const parsed = parseReminder(entry)
		if (parsed === 'none') return []
		if (parsed) out.push(parsed)
	}
	return out.length ? out : null
}

/** A folder path as the note stores it: no leading or trailing slashes, `/` between parts. */
export const cleanFolder = (path: string): string => path.trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '')

/**
 * @description Whether a note's reminders ring: it's inside one of the Calendar Folders, and not in a lane there, where it
 *   stands for an event that rings by itself or is only proposed.
 * @param path - as `inFolders` takes it, and so are `folders`
 * @param lanes - the plugin's `LaneRecord`
 */
export const reminds = (path: string, folders: readonly string[], lanes: { has(path: string): boolean }): boolean => inFolders(path, folders) && !lanes.has(path)

/**
 * @description Whether a note is inside one of the Calendar Folders.
 * @param path - the note's vault path
 * @param folders - the folders, as `cleanFolder` writes them ('' or '/' is the whole vault)
 */
export function inFolders(path: string, folders: readonly string[]): boolean {
	return folders.some((folder) => {
		const clean = cleanFolder(folder)
		return !clean || path.toLowerCase().startsWith(`${clean.toLowerCase()}/`)
	})
}
