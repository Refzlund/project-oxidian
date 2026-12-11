/*
	──────────────────────────────
	          The calendar
	──────────────────────────────
	Wires the calendar feature into the plugin: the host the views and ink use
	(host.ts), the three Bases views, the property editors, reminders, the
	migration off Calendar Bases, and the commands. See Docs/Calendar (design).md.

	→ The engine (`@oxidian/calendar`) decides everything about dates, repeats and
	  reminders; this feature only reads notes, asks the person, and writes.
*/

import { Platform } from 'obsidian'
import { fromInstant, propertyNames } from '@oxidian/calendar'
import type OxidianPlugin from '../../main'
import type { LocationServices } from '../locations'
import { createCalendarHost, deviceZone } from './editor/calendar-host'
import type { EditorContext } from './editor/event-modal'
import { nextOccurrence } from './editor/occurrence'
import { registerCalendarPropertyTypes } from './editor/property-widgets'
import { calendarHistory, historyKeys } from './editor/history'
import { CalendarSettingsSource } from './editor/settings-source'
import { readEntry } from './entry'
import { setCalendarHost, type CalendarHost } from './host'
import { openInkWriter } from './ink/writer'
import { registerCalendarMigration } from './migrate'
import { Reminders } from './reminders'
import { registerCalendarViews } from './views'

/**
 * @description Loads the calendar feature.
 * @param locations - the Location property's search, reused by the event editor (a plain text field without it)
 * @returns the host, for other features
 */
export function registerCalendar(plugin: OxidianPlugin, locations: LocationServices | null = null): CalendarHost {
	const { app } = plugin
	const settings = new CalendarSettingsSource(app, (ref) => plugin.registerEvent(ref))
	const editor: EditorContext = { app, settings: () => settings.get(), zone: deviceZone, location: locations }
	const host = createCalendarHost(app, settings, editor)
	setCalendarHost(host)
	plugin.register(() => setCalendarHost(null))

	registerCalendarViews(plugin)
	registerCalendarPropertyTypes(plugin)
	new Reminders(plugin, settings).start()
	registerCalendarMigration(plugin)
	registerCommands(plugin, host)
	registerHistoryKeys(plugin)
	return host
}

/**
 * Ctrl+Z and Ctrl+Y / Ctrl+Shift+Z for calendar writes, in every window, while the active tab shows a calendar
 * view. Capture phase, so Obsidian's own handling never sees a key the calendar takes.
 */
function registerHistoryKeys(plugin: OxidianPlugin) {
	const onKey = historyKeys(calendarHistory, (doc) => !!doc.querySelector('.workspace-leaf.mod-active .oxc-root'), Platform.isMacOS)
	const attach = (doc: Document) => plugin.registerDomEvent(doc, 'keydown', onKey, { capture: true })
	attach(document)
	plugin.registerEvent(plugin.app.workspace.on('window-open', (_, win) => attach(win.document)))
}

/** The device's today and minutes after midnight. */
function now() {
	return fromInstant(Date.now(), deviceZone())
}

function registerCommands(plugin: OxidianPlugin, host: CalendarHost) {
	const { app } = plugin

	plugin.addCommand({
		id: 'new-event',
		name: 'New event',
		callback: () => {
			const { day, minutes } = now()
			// The next whole hour today, as calendars offer; late in the evening an all-day event instead.
			const next = (Math.floor(minutes / 60) + 1) * 60
			host.newEvent(next < 24 * 60 ? { start: day, startMinutes: next } : { start: day, startMinutes: null })
		}
	})

	plugin.addCommand({
		id: 'quick-add-event',
		name: 'Quick add event',
		callback: () => host.quickAdd()
	})

	plugin.addCommand({
		id: 'edit-event',
		name: 'Edit event',
		checkCallback: (checking) => {
			const file = app.workspace.getActiveFile()
			const properties = file ? app.metadataCache.getFileCache(file)?.frontmatter : undefined
			// A note opened on its own belongs to no Bases view: the vault's lists.
			const entry = file && properties ? readEntry(file, properties, propertyNames(host.settings().propertyNames)) : null
			if (!entry) return false
			if (!checking) host.editEvent(entry, nextOccurrence(entry.event, Date.now(), host.zone()))
			return true
		}
	})

	plugin.addCommand({
		id: 'write-on-calendar',
		name: 'Write on calendar',
		callback: () => openInkWriter(host, now().day)
	})
}
