/*
	──────────────────────────────
	   The Calendars note, live
	──────────────────────────────
	Reads `Calendar/Calendars.md` from Obsidian's metadata cache and tells
	listeners when it changes (a hand edit, the settings tab, sync), so the
	views' colours and the editor's calendar list follow at once.
*/

import { TFile, type App, type EventRef } from 'obsidian'
import { CALENDARS_NOTE, readCalendarSettings, type CalendarSettings } from '@oxidian/calendar'
import { cloneSettings } from './calendars-note'

/** The Calendars note's contents, kept current. */
export class CalendarSettingsSource {
	#current: CalendarSettings
	#signature: string
	#listeners = new Set<() => void>()

	/**
	 * @param app - Obsidian's app
	 * @param register - registers an event ref with the plugin, so it is dropped on unload
	 */
	constructor(
		private readonly app: App,
		register: (ref: EventRef) => void
	) {
		this.#current = this.#read()
		this.#signature = JSON.stringify(this.#current)
		const isNote = (path: string) => path === CALENDARS_NOTE
		register(app.metadataCache.on('changed', (file) => isNote(file.path) && this.refresh()))
		register(app.metadataCache.on('resolved', () => this.refresh()))
		register(app.vault.on('delete', (file) => isNote(file.path) && this.refresh()))
		register(app.vault.on('rename', (file, oldPath) => (isNote(file.path) || isNote(oldPath)) && this.refresh()))
	}

	/** The settings now (a copy the caller may keep). */
	get(): CalendarSettings {
		return this.#current
	}

	/** Calls `fn` after every change; returns a function that stops it. */
	onChange(fn: () => void): () => void {
		this.#listeners.add(fn)
		return () => this.#listeners.delete(fn)
	}

	/** Reads the note again and tells listeners when anything in it changed. */
	refresh(): void {
		const next = this.#read()
		const signature = JSON.stringify(next)
		if (signature === this.#signature) return
		this.#current = next
		this.#signature = signature
		for (const fn of this.#listeners) fn()
	}

	#read(): CalendarSettings {
		const file = this.app.vault.getAbstractFileByPath(CALENDARS_NOTE)
		const frontmatter = file instanceof TFile ? this.app.metadataCache.getFileCache(file)?.frontmatter : undefined
		return cloneSettings(readCalendarSettings(frontmatter))
	}
}
