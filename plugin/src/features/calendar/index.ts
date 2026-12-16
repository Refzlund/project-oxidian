/*
	──────────────────────────────
	          The calendar
	──────────────────────────────
	Wires the calendar feature into the plugin: the host the views and ink use
	(host.ts), the three Bases views, the Event card on event notes, reminders, the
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
import { retireCalendarPropertyTypes } from './editor/retired-types'
import { registerEventCards } from './card/event-card'
import { registerCalendarHistory } from './editor/history'
import { CalendarSettingsSource } from './editor/settings-source'
import { readEntry } from './entry'
import { setCalendarHost, type CalendarHost } from './host'
import { openInkWriter } from './ink/writer'
import { registerCalendarMigration } from './migrate'
import { Reminders, setReminderService } from './reminders'
import { RuleReminders } from './views/rule-reminders'
import { registerCalendarViews } from './views'
import { registerScheduleSidebar } from './views/schedule-sidebar'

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
	registerScheduleSidebar(plugin)
	// The calendar's properties are Obsidian's own types; the card is how they read and edit as an event.
	app.workspace.onLayoutReady(() => retireCalendarPropertyTypes(app))
	registerEventCards(plugin, host)
	// The views with reminder rules run out of sight, so the reminders their rules give ring too.
	let reminders: Reminders | null = null
	const ruleReminders = new RuleReminders(app, () => reminders?.rulesChanged())
	reminders = new Reminders(plugin, settings, () => ruleReminders.entries())
	reminders.start()
	app.workspace.onLayoutReady(() => plugin.addChild(ruleReminders))
	setReminderService({
		upcoming: (days) => reminders?.upcoming(days) ?? [],
		rulesRun: () => ruleReminders.available,
		notes: () => reminders?.notes() ?? [],
		onNotesChange: (fn) => reminders?.onNotesChange(fn) ?? (() => {})
	})
	plugin.register(() => setReminderService(null))
	registerCalendarMigration(plugin)
	registerCommands(plugin, host)
	// Ctrl+Z and Ctrl+Y / Ctrl+Shift+Z for calendar writes, in every window, while the active tab is a calendar.
	registerCalendarHistory(plugin, document, Platform.isMacOS)
	return host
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
