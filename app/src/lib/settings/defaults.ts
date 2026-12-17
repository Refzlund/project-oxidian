/*
	──────────────────────────────
	   The Calendars note's defaults
	──────────────────────────────
	What Settings edits in the vault's Calendars note: the default reminders (timed and all-day), the
	default colour and the property events are coloured by. Pure, so the command is tested without a phone.

	→ KEY: only these four properties are written. A `Calendars:` list from before named calendars were
	  dropped is the user's data and stays as it is; once the defaults are written the engine stops reading
	  it (calendars.ts → the GOTCHA).
	→ Colours are written WITHOUT "#": in YAML an unquoted " #" starts a comment.
	→ Reminder lists are written as the plugin writes them (calendars-note.ts `reminderEntries`): none at all
	  is `None`, and the built-in defaults remove the property.
*/

import { formatReminder, prop, SETTINGS_PROP, type CalendarSettings, type Reminder } from '@oxidian/calendar'
import type { Command } from '../native/contract'

/** The part of the Calendars note Settings edits. */
export interface CalendarDefaults {
	/** Timed events' default reminders; null for the built-in ones, `[]` for none. */
	timed: Reminder[] | null
	/** All-day events' default reminders; null for the built-in ones, `[]` for none. */
	allDay: Reminder[] | null
	/** A CSS hex colour (`#4f6bed`). */
	color: string
	/** The property events are coloured by; null or blank for none. */
	colorBy: string | null
}

/** The swatches the Calendar page offers for the default colour. */
export const DEFAULT_COLOURS = ['#4f6bed', '#2e7d32', '#e8710a', '#d81b60', '#8e24aa', '#00897b', '#f4511e', '#3949ab', '#7cb342', '#616161']

/** @description The swatches to offer: the note's own colour first when it isn't one of DEFAULT_COLOURS, so it stays choosable. */
export function swatchesFor(color: string): string[] {
	return DEFAULT_COLOURS.includes(color.toLowerCase()) ? DEFAULT_COLOURS : [color, ...DEFAULT_COLOURS]
}

/** The four properties `defaultsCommand` writes, in the order the note lists them. */
export const DEFAULTS_PROPS = [SETTINGS_PROP.defaultReminders, SETTINGS_PROP.defaultAllDayReminders, SETTINGS_PROP.defaultColor, SETTINGS_PROP.colorBy] as const

/** @description The defaults as the settings read them (a vault set up with named calendars: its first one's). */
export function defaultsOf(settings: CalendarSettings): CalendarDefaults {
	return { timed: settings.defaultReminders.timed, allDay: settings.defaultReminders.allDay, color: settings.defaultColor, colorBy: settings.colorBy }
}

/** A reminder list as the note holds it; null removes the property (the built-in defaults). */
const entries = (reminders: Reminder[] | null): string[] | null => (reminders === null ? null : reminders.length ? reminders.map(formatReminder) : ['None'])

/**
 * @description The command writing the defaults into the Calendars note, refused when another device
 * changed one of them since this phone last saw the note.
 * @param fileId - the Calendars note's file id
 * @param defaults - the defaults to write
 * @param current - the note's properties as this phone last saw them (null: none)
 */
export function defaultsCommand(fileId: string, defaults: CalendarDefaults, current: Record<string, unknown> | null): Extract<Command, { t: 'set-properties' }> {
	const colorBy = defaults.colorBy?.trim() || null
	const set: Record<string, string | string[] | null> = {
		[SETTINGS_PROP.defaultReminders]: entries(defaults.timed),
		[SETTINGS_PROP.defaultAllDayReminders]: entries(defaults.allDay),
		[SETTINGS_PROP.defaultColor]: defaults.color.replace(/^#/, '').toLowerCase(),
		[SETTINGS_PROP.colorBy]: colorBy
	}
	const expect = Object.fromEntries(DEFAULTS_PROPS.map((key) => [key, (current && prop(current, key)) ?? null]))
	return { t: 'set-properties', fileId, set, expect }
}
