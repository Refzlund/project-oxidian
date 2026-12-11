/*
	──────────────────────────────
	   The Fill options menu
	──────────────────────────────
	The menu of the button after a drag of the fill handle (`fill-options.ts` says what it offers), as an
	Obsidian `Menu`, the way it is filled now ticked.
*/

import { Menu } from 'obsidian'
import { fillChoices } from './fill-options'
import type { FillUi } from './fill-ui.svelte'
import type { SheetSession } from './session.svelte'

/** Icons for the choices, by mode. */
const icons: Record<string, string> = {
	copy: 'lucide-copy',
	series: 'lucide-list-ordered',
	formatsOnly: 'lucide-paintbrush',
	withoutFormats: 'lucide-remove-formatting',
	days: 'lucide-calendar-days',
	weekdays: 'lucide-briefcase',
	months: 'lucide-calendar',
	years: 'lucide-calendar-range',
	linear: 'lucide-trending-up',
	growth: 'lucide-chart-line',
	flash: 'lucide-zap'
}

/** Opens the Fill options menu under the button pressed. */
export function openFillMenu(session: SheetSession, ui: FillUi, e: MouseEvent) {
	const drag = ui.shownDrag
	if (!drag) return
	const menu = new Menu()
	for (const choice of fillChoices(session.spreadsheet, drag)) {
		const section = choice.mode === 'flash' ? 'flash' : ['copy', 'series', 'formatsOnly', 'withoutFormats'].includes(choice.mode) ? 'fill' : 'series'
		menu.addItem((item) =>
			item
				.setTitle(choice.title)
				.setIcon(icons[choice.mode] ?? 'lucide-list')
				.setSection(section)
				.setChecked(choice.mode === drag.mode)
				.onClick(() => ui.choose(choice.mode))
		)
	}
	menu.showAtMouseEvent(e)
}
