/*
	──────────────────────────────
	      The Calendars note
	──────────────────────────────
	`Calendar/Calendars.md` holds the calendar's vault-wide settings as properties, so Obsidian, the phone app
	and its widgets read one source. It sits inside a folder so the app's key can be given it.

	  Calendar Folders:
	    - Calendar
	  New Events Folder: Calendar/Entries
	  Ink Folder: Calendar/Ink
	  Default Reminders:
	    - 10 minutes before
	  Default All-Day Reminders:
	    - On the day at 09:00
	  Default Color: 4f6bed
	  Color By: Project
	  Property Names:
	    - "Start: Start, Start Date"

	→ KEY: there are no named calendars. An event is a note with properties in a folder; which events a view
	  shows is its base's filter, and colour comes from the note's `Color` or a property (`colorOf`). A
	  `Calendar` property is ordinary metadata, to filter or colour by like any other.
	→ GOTCHA: a vault set up before that has a `Calendars:` list and none of the defaults above. Until the
	  settings are saved again (which writes the new properties and leaves the old list alone), its FIRST
	  calendar's colour is the default colour, so the other calendars' events change colour. Its default
	  reminders are only those EVERY calendar had (`legacyReminders`): a "Work, None" calendar must not
	  start ringing because "Main" rang, so where the calendars differed, events can lose a reminder but
	  never gain one.
	→ GOTCHA: colours are written WITHOUT "#". In YAML an unquoted " #" starts a comment. Both forms are read.
*/

import { listOf, prop } from './event';
import { BUILT_IN_DEFAULTS, parseReminder, type Reminder } from './reminders';
import { namesEntriesOf, parseNamesEntries, type Field } from './property-names';

/** The fixed path of the Calendars note. */
export const CALENDARS_NOTE = 'Calendar/Calendars.md';

/** The reminders an event gets when its note sets none. Null for each uses the built-in defaults. */
export interface DefaultReminders {
	timed: Reminder[] | null;
	allDay: Reminder[] | null;
}

/** The Calendars note's contents. */
export interface CalendarSettings {
	/** The folders whose notes with `Start` are the calendar: the ones that remind, and the ones the app gets. */
	folders: string[];
	newEventsFolder: string;
	inkFolder: string;
	/** The reminders of an event whose note sets none (`[]`: none at all). */
	defaultReminders: DefaultReminders;
	/** The colour of an event with no `Color` and no value to colour by: a CSS colour such as `#4f6bed`. */
	defaultColor: string;
	/**
	 * The property events are coloured by where no view chooses one (the phone app and its widgets): each of
	 * its values gets a steady colour (`colorOf`). Null colours every event without `Color` alike.
	 */
	colorBy: string | null;
	/**
	 * The vault's property lists (`Property Names`): per field, the names to read it from, first match wins.
	 * Only the fields the note lists; `propertyNames(settings.propertyNames)` gives every field's list.
	 */
	propertyNames: Partial<Record<Field, string[]>>;
}

export const DEFAULT_COLOR = '#4f6bed';

export const DEFAULT_SETTINGS: CalendarSettings = {
	folders: ['Calendar'],
	newEventsFolder: 'Calendar/Entries',
	inkFolder: 'Calendar/Ink',
	defaultReminders: { timed: null, allDay: null },
	defaultColor: DEFAULT_COLOR,
	colorBy: null,
	propertyNames: {}
};

/** Property names in the Calendars note. */
export const SETTINGS_PROP = {
	folders: 'Calendar Folders',
	newEventsFolder: 'New Events Folder',
	inkFolder: 'Ink Folder',
	defaultReminders: 'Default Reminders',
	defaultAllDayReminders: 'Default All-Day Reminders',
	defaultColor: 'Default Color',
	colorBy: 'Color By',
	propertyNames: 'Property Names',
	/** Read only: the named calendars of a vault set up before they were dropped (see the GOTCHAs above). */
	legacyCalendars: 'Calendars'
} as const;

/** The colours `colorFor` picks from: distinct on light and dark themes. */
const PALETTE = ['#4f6bed', '#2e7d32', '#e8710a', '#d81b60', '#8e24aa', '#00897b', '#f4511e', '#3949ab', '#7cb342', '#c0ca33'];

/** @description A colour picked from a value, so the same value (a project, a tag) has the same colour everywhere. */
export function colorFor(value: string): string {
	let h = 0;
	for (const ch of value.trim().toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	return PALETTE[h % PALETTE.length];
}

/** A colour as written in the note (`4f6bed`, `#4f6bed`), as CSS; null when it isn't one. */
function hexColor(text: string): string | null {
	const t = text.trim();
	if (/^#?[0-9a-f]{6}$/i.test(t) || /^#?[0-9a-f]{3}$/i.test(t)) return t.startsWith('#') ? t.toLowerCase() : `#${t.toLowerCase()}`;
	return null;
}

/**
 * A colour setting's text. A hex made only of digits (`123456`, `012345`) reaches us as a NUMBER, since
 * YAML reads unquoted digits that way (dropping leading zeros), so a whole number of up to six digits is
 * turned back into its six-digit text.
 */
function colorText(value: unknown): string | null {
	if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999999) return String(value).padStart(6, '0');
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * A reminder list as the note holds it. Absent: null (the built-in defaults). `None` alone, or an empty
 * list written on purpose: no reminders. Unreadable entries are skipped.
 */
function remindersList(properties: Record<string, unknown>, key: string): Reminder[] | null {
	const value = prop(properties, key);
	if (value === undefined || value === null) return null;
	const items = listOf(value);
	const out: Reminder[] = [];
	for (const item of items) {
		const r = parseReminder(item);
		if (r === 'none') return [];
		if (r) out.push(r);
	}
	return items.length ? (out.length ? out : null) : [];
}

/** One calendar of an old `Calendars:` list: its colour (null when it names none) and reminders (null: the built-in ones). */
interface LegacyCalendar {
	color: string | null;
	reminders: Reminder[] | null;
}

/**
 * @description The calendars of an old `Calendars:` list (`Main, 4f6bed, 10 minutes before`), in order;
 * empty when the note has no such list.
 */
function legacyCalendars(properties: Record<string, unknown>): LegacyCalendar[] {
	return listOf(prop(properties, SETTINGS_PROP.legacyCalendars)).map((line) => {
		let color: string | null = null;
		const reminders: Reminder[] = [];
		let none = false;
		for (const item of line.split(',').slice(1).map((s) => s.trim()).filter(Boolean)) {
			const hex = hexColor(item);
			if (hex) {
				color = hex;
				continue;
			}
			const r = parseReminder(item);
			if (r === 'none') none = true;
			else if (r) reminders.push(r);
		}
		return { color, reminders: none ? [] : reminders.length ? reminders : null };
	});
}

/**
 * @description The default reminders of one kind that stand for an old `Calendars:` list: the reminders
 * every calendar had (a calendar naming none had the built-in ones). Each event belonged to one calendar
 * and the defaults now apply to all of them, so this is the only list that never adds a reminder an
 * event did not have. A single calendar, or calendars that agree, keep their list as it was.
 * @param calendars - the old list, at least one
 * @param allDay - which kind: an old calendar's one list applied to timed and all-day events alike
 */
function legacyReminders(calendars: readonly LegacyCalendar[], allDay: boolean): Reminder[] | null {
	if (calendars.every((c) => c.reminders === null)) return null;
	const builtIn = allDay ? BUILT_IN_DEFAULTS.allDay : BUILT_IN_DEFAULTS.timed;
	const lists = calendars.map((c) => (c.reminders ?? builtIn).map((r) => JSON.stringify(r)));
	return (calendars[0].reminders ?? builtIn).filter((_, i) => lists.every((list) => list.includes(lists[0][i])));
}

/** Reads the Calendars note's properties; anything missing takes the default. */
export function readCalendarSettings(properties: Record<string, unknown> | null | undefined): CalendarSettings {
	if (!properties) return DEFAULT_SETTINGS;
	const str = (key: string) => {
		const v = prop(properties, key);
		return typeof v === 'string' && v.trim() ? v.trim().replace(/^\[\[|\]\]$/g, '') : null;
	};
	const legacy = legacyCalendars(properties);
	const timed = remindersList(properties, SETTINGS_PROP.defaultReminders);
	const allDay = remindersList(properties, SETTINGS_PROP.defaultAllDayReminders);
	const hasOwnDefaults = prop(properties, SETTINGS_PROP.defaultReminders) !== undefined || prop(properties, SETTINGS_PROP.defaultAllDayReminders) !== undefined;
	const color = colorText(prop(properties, SETTINGS_PROP.defaultColor));
	const folders = listOf(prop(properties, SETTINGS_PROP.folders))
		.map((f) => f.replace(/^\/+|\/+$/g, ''))
		.filter(Boolean);
	return {
		folders: folders.length ? folders : DEFAULT_SETTINGS.folders,
		newEventsFolder: str(SETTINGS_PROP.newEventsFolder) ?? DEFAULT_SETTINGS.newEventsFolder,
		inkFolder: str(SETTINGS_PROP.inkFolder) ?? DEFAULT_SETTINGS.inkFolder,
		defaultReminders: hasOwnDefaults || !legacy.length ? { timed, allDay } : { timed: legacyReminders(legacy, false), allDay: legacyReminders(legacy, true) },
		defaultColor: (color && hexColor(color)) ?? legacy[0]?.color ?? DEFAULT_COLOR,
		colorBy: str(SETTINGS_PROP.colorBy),
		propertyNames: parseNamesEntries(namesEntriesOf(prop(properties, SETTINGS_PROP.propertyNames)))
	};
}

/** @description The reminders an event without its own gets: the vault's default for its kind, else the built-in one. */
export function defaultRemindersFor(defaults: DefaultReminders, allDay: boolean): Reminder[] {
	return (allDay ? defaults.allDay : defaults.timed) ?? (allDay ? BUILT_IN_DEFAULTS.allDay : BUILT_IN_DEFAULTS.timed);
}

/**
 * @description The text of a property to colour by, as one value: a list's first item, a `[[link]]`'s
 * target, a tag without its "#". Null when the note has no value there.
 * @param value - the property's value as read from the note
 */
export function colorValue(value: unknown): string | null {
	const first = Array.isArray(value) ? value.find((v) => v !== null && v !== undefined && String(v).trim()) : value;
	if (first === null || first === undefined || typeof first === 'object') return null;
	const text = String(first)
		.trim()
		.replace(/^\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/, '$1')
		.replace(/^#/, '');
	return text || null;
}

/**
 * @description The colour an event is drawn in: the note's own `Color`, else the colour of its value to colour
 * by, else the default colour.
 * @param own - the note's `Color` as written (`4f6bed`, `#4f6bed`, a CSS name), or null
 * @param byValue - the note's value of the property coloured by (`colorValue`), or null
 * @param defaultColor - the colour when neither gives one
 */
export function colorOf(own: string | null, byValue: string | null, defaultColor: string): string {
	const text = own?.trim();
	if (text) return hexColor(text) ?? text;
	return byValue ? colorFor(byValue) : defaultColor;
}
