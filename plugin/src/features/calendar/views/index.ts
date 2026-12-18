/*
	──────────────────────────────
	    The calendar Bases views
	──────────────────────────────
	Registers Calendar as a Bases view type; it switches between Day, Week, Month and Schedule inside.
	`features/calendar/index.ts` calls `registerCalendarViews` after it has set the calendar host.
*/

import { CALENDAR_TYPES, VIEW_ID } from '@oxidian/calendar'
import type { BasesAllOptions, Plugin } from 'obsidian'
import { BaseCatalog, setBaseCatalog } from './base-catalog'
import { loadFlagFont } from './flag-font'
import { CalendarBasesView } from './calendar-view'
import { ModeMemory } from './mode-memory'
import { optionSpecs } from './options'
import { suggestPropertyNamesInViewOptions } from './option-suggest'
import { migrateLegacyViews } from './view-type-migration'

/**
 * @description Registers the Calendar view with Bases, and turns the old Month, Week-and-day and
 * Schedule views in the vault's bases into it. On an Obsidian without Bases views (before 1.10) it
 * does nothing.
 * @param plugin - the plugin; the view is removed with it
 */
export function registerCalendarViews(plugin: Plugin): void {
	// Bases views arrived in Obsidian 1.10; on an older Obsidian the rest of the plugin still loads.
	if (typeof plugin.registerBasesView !== 'function') {
		console.warn('Oxidian: this Obsidian has no Bases views (1.10+), so the calendar views are off')
		return
	}
	// Which bases hold calendars, for "Bring in a calendar" (its Base picker and View suggestions).
	setBaseCatalog(new BaseCatalog(plugin, CALENDAR_TYPES))
	plugin.register(() => setBaseCatalog(null))
	suggestPropertyNamesInViewOptions(plugin)
	loadFlagFont(plugin)
	plugin.registerBasesView(VIEW_ID, {
		name: 'Calendar',
		icon: 'lucide-calendar-days',
		factory: (controller, containerEl) => new CalendarBasesView(controller, containerEl, plugin),
		// The option specs mirror Obsidian's option shapes field for field (see options.ts).
		options: () => optionSpecs() as BasesAllOptions[]
	})
	migrateLegacyViews(plugin, VIEW_ID)
	// A closed tab's layout choice is forgotten (mode-memory.ts).
	const modes = new ModeMemory(plugin.app)
	plugin.app.workspace.onLayoutReady(() => {
		modes.forgetClosed()
		plugin.registerEvent(plugin.app.workspace.on('layout-change', () => modes.forgetClosed()))
	})
}
