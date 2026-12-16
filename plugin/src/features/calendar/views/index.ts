/*
	──────────────────────────────
	    The calendar Bases views
	──────────────────────────────
	Registers Month, Week and day, and Schedule as Bases view types. `features/calendar/index.ts`
	calls `registerCalendarViews` after it has set the calendar host.
*/

import type { BasesAllOptions, Plugin } from 'obsidian'
import { BaseCatalog, setBaseCatalog } from './base-catalog'
import { loadFlagFont } from './flag-font'
import { CalendarBasesView, VIEW_IDS } from './calendar-view'
import { optionSpecs, type CalendarKind } from './options'
import { suggestPropertyNamesInViewOptions } from './option-suggest'

/** Each view's name in the view picker, and its icon. */
const VIEWS: { kind: CalendarKind; name: string; icon: string }[] = [
	{ kind: 'month', name: 'Month', icon: 'lucide-calendar-days' },
	{ kind: 'week', name: 'Week and day', icon: 'lucide-calendar-range' },
	{ kind: 'schedule', name: 'Schedule', icon: 'lucide-list' }
]



/**
 * @description Registers the three calendar views with Bases. Does nothing when Bases is turned off
 * in this vault (Obsidian then refuses the registration).
 * @param plugin - the plugin; the views are removed with it
 */
export function registerCalendarViews(plugin: Plugin): void {
	// Bases views arrived in Obsidian 1.10; on an older Obsidian the rest of the plugin still loads.
	if (typeof plugin.registerBasesView !== 'function') {
		console.warn('Oxidian: this Obsidian has no Bases views (1.10+), so the calendar views are off')
		return
	}
	// Which bases hold calendars, for "Bring in a calendar" (its Base picker and View suggestions).
	setBaseCatalog(new BaseCatalog(plugin, Object.values(VIEW_IDS)))
	plugin.register(() => setBaseCatalog(null))
	suggestPropertyNamesInViewOptions(plugin)
	loadFlagFont(plugin)
	for (const view of VIEWS) {
		plugin.registerBasesView(VIEW_IDS[view.kind], {
			name: view.name,
			icon: view.icon,
			factory: (controller, containerEl) => new CalendarBasesView(controller, containerEl, view.kind, plugin),
			// The option specs mirror Obsidian's option shapes field for field (see options.ts).
			options: () => optionSpecs(view.kind) as BasesAllOptions[]
		})
	}
}
