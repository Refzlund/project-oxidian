/*
	──────────────────────────────
	      The layout switcher
	──────────────────────────────
	The menu under the toolbar's layout button: Day, Week, Month and Schedule, the one on screen ticked,
	and below them a choice to make the one on screen the layout this view opens on in a new tab.
*/

import { Menu } from 'obsidian'
import type { CalendarModel } from './model.svelte'
import { MODES } from '@oxidian/calendar'

/**
 * @description Opens the layout menu under the button pressed.
 * @param model - the calendar the menu switches
 * @param button - the toolbar button, which the menu opens below
 */
export function openModeMenu(model: CalendarModel, button: HTMLElement): void {
	const menu = new Menu()
	for (const { mode, name } of MODES) {
		menu.addItem((item) =>
			item
				.setTitle(name)
				.setChecked(model.mode === mode)
				.onClick(() => model.switchTo(mode))
		)
	}
	const current = MODES.find((m) => m.mode === model.mode)
	if (current && model.options.mode !== model.mode) {
		menu.addSeparator()
		menu.addItem((item) =>
			item
				.setTitle(`Open on ${current.name} in new tabs`)
				.setIcon('lucide-pin')
				.onClick(() => model.saveDefault(current.mode))
		)
	}
	const rect = button.getBoundingClientRect()
	menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, button.ownerDocument)
}
