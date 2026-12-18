/*
	Test fixtures only: event notes and shown occurrences built from properties, as the views read them.
	Imported by the *.test.ts files beside it; nothing in the plugin imports it.
*/

import { DEFAULT_NAMES, DEFAULT_SETTINGS, eventColor, expand, type Day, type PropertyNames } from '@oxidian/calendar'
import type { TFile } from 'obsidian'
import { readEntry } from '../entry'
import type { CalendarEntry } from '../host'
import type { Shown } from './occurrences'

/**
 * @description An entry as the views keep it, from a note's properties.
 * @param name - the note's name (its path is `Calendar/<name>.md`)
 * @param properties - the note's frontmatter
 * @param names - the property lists it is read with (the standard names when absent)
 */
export function entry(name: string, properties: Record<string, unknown>, names: PropertyNames = DEFAULT_NAMES): CalendarEntry {
	const file = { path: `Calendar/${name}.md`, basename: name } as unknown as TFile
	const read = readEntry(file, properties, names)
	if (!read) throw new Error(`fixture "${name}" has no readable Start`)
	return read
}

/**
 * @description Every occurrence of one note between two days, as `Shown`, in the floating zone.
 * @param name - the note's name
 * @param properties - its frontmatter
 * @param from - first day
 * @param to - last day
 */
export function shownOf(name: string, properties: Record<string, unknown>, from: Day, to: Day): Shown[] {
	const e = entry(name, properties)
	return expand(e.event, from, to, 'Europe/Copenhagen').map((occurrence) => ({
		key: `${e.file.path}|${occurrence.original}`,
		entry: e,
		occurrence,
		color: eventColor(DEFAULT_SETTINGS, e)
	}))
}

/** The one occurrence of a one-off note. */
export function one(name: string, properties: Record<string, unknown>): Shown {
	const start = String(properties.Start).slice(0, 10)
	const list = shownOf(name, properties, start, start)
	if (list.length !== 1) throw new Error(`fixture "${name}" expected one occurrence, got ${list.length}`)
	return list[0]
}
