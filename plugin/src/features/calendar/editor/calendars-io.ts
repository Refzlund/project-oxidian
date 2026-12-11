/*
	──────────────────────────────
	 Reading and writing Calendars
	──────────────────────────────
	The settings tab's side of `Calendar/Calendars.md`: read it from Obsidian's
	cache, write its properties back with `processFrontMatter` (other
	properties and the note's text are kept), or create it when it doesn't exist.
*/

import { TFile, type App, type EventRef } from 'obsidian'
import { CALENDARS_NOTE, readCalendarSettings, type CalendarSettings } from '@oxidian/calendar'
import { keyInNote } from '../../../shared/frontmatter'
import { createEventNote } from './apply'
import { cloneSettings, OPTIONAL_SETTINGS, settingsProperties } from './calendars-note'

/** The Calendars note now (the defaults when it doesn't exist yet). */
export function readCalendarsNote(app: App): CalendarSettings {
	const file = app.vault.getAbstractFileByPath(CALENDARS_NOTE)
	const frontmatter = file instanceof TFile ? app.metadataCache.getFileCache(file)?.frontmatter : undefined
	return cloneSettings(readCalendarSettings(frontmatter))
}

/** What a new Calendars note says under its properties. */
const INTRO = 'The calendar\'s settings, shared by Obsidian and the phone app. Edit them in Settings → Project Oxidian → Calendar, or here.\n'

/**
 * @description Writes the settings to the Calendars note, creating it (and its folder) when missing.
 */
export async function writeCalendarsNote(app: App, settings: CalendarSettings): Promise<void> {
	const file = app.vault.getAbstractFileByPath(CALENDARS_NOTE)
	if (!(file instanceof TFile)) {
		const slash = CALENDARS_NOTE.lastIndexOf('/')
		await createEventNote(app, CALENDARS_NOTE.slice(0, slash), CALENDARS_NOTE.slice(slash + 1, -3), settingsProperties(settings), INTRO)
		return
	}
	await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
		const written = settingsProperties(settings, frontmatter)
		for (const [name, value] of Object.entries(written)) frontmatter[keyInNote(frontmatter, name)] = value
		// A setting cleared (no list left, the built-in reminders, no Colour by): its property goes.
		for (const name of OPTIONAL_SETTINGS) if (!(name in written)) delete frontmatter[keyInNote(frontmatter, name)]
	})
}

/** Calls `fn` whenever the Calendars note's properties change; returns a function that stops it. */
export function onCalendarsNoteChange(app: App, fn: () => void): () => void {
	const refs: [{ offref(ref: EventRef): void }, EventRef][] = [
		[app.metadataCache, app.metadataCache.on('changed', (file) => file.path === CALENDARS_NOTE && fn())],
		[app.vault, app.vault.on('delete', (file) => file.path === CALENDARS_NOTE && fn())]
	]
	return () => {
		for (const [source, ref] of refs) source.offref(ref)
	}
}
