/*
	──────────────────────────────
	        The View toggles
	──────────────────────────────
	What Excel's View tab and Google Sheets' View menu let a person hide: the gridlines and the headings (per
	sheet, saved with it: `SheetData.gridlines`) and the formula bar (per device: `formula-bar.svelte.ts`). One
	list, read by the command palette (`palette.ts`), the pane's "More options" menu (`view.ts`), the cell menu's
	View submenu and the tab menu (`menus.ts`), so a toggle reads the same everywhere it is offered.

	→ NOTE: freezing and hiding rows stay where they were (the cell menu's view section, their own commands):
	  they act on the selection, so they are not on-or-off switches like these.
*/

import { Menu, type MenuItem } from 'obsidian'
import { toggleFormulaBar, toggleFramePart } from './commands'
import { showsFramePart, type SheetFramePart } from './model'
import type { SheetSession } from './session.svelte'
import { checkedMenuItem } from '../../shared/checked-menu-item'

/** One View toggle: its command, its menu item, and what it switches. */
interface ViewToggle {
	/** The command's id, after `spreadsheet-` (`palette.ts`). */
	id: string
	/** The command's name, after "Spreadsheet: ". */
	name: string
	/** The menu item's title, ticked while the part shows. */
	title: string
	icon: string
	/** Saved on a sheet, so the tab menu offers it for its own tab; else the device's, offered only for the sheet shown. */
	perSheet: boolean
	/**
	 * Whether the part shows on a sheet; null where it can't be switched there (no formula bar choice: an embed
	 * edited in place by a host without one), and then no menu offers it.
	 */
	shown(session: SheetSession, sheetId: string): boolean | null
	/** Switches it: shown to hidden, hidden to shown. */
	toggle(session: SheetSession, sheetId: string): void
}

/** A part of the sheet's frame, switched on the sheet. */
const framePart = (part: SheetFramePart, name: string, title: string, icon: string): ViewToggle => ({
	id: `toggle-${part}`,
	name,
	title,
	icon,
	perSheet: true,
	shown: (session, sheetId) => {
		const sheet = session.spreadsheet.sheets.find((s) => s.sheet === sheetId)
		return sheet ? showsFramePart(sheet, part) : null
	},
	toggle: (session, sheetId) => toggleFramePart(session, part, sheetId)
})

/** Every View toggle, in the order the menus list them. */
export const viewToggles: readonly ViewToggle[] = [
	framePart('gridlines', 'Toggle gridlines', 'Show gridlines', 'lucide-grid-3x3'),
	framePart('headings', 'Toggle headings (row numbers and column letters)', 'Show headings', 'lucide-hash'),
	{
		id: 'toggle-formula-bar',
		name: 'Toggle formula bar',
		title: 'Show formula bar',
		icon: 'lucide-text-cursor-input',
		perSheet: false,
		shown: (session) => session.host.formulaBar?.shown ?? null,
		toggle: (session) => toggleFormulaBar(session)
	}
]

/** The View toggles as commands on the sheet shown, for the palette (`palette.ts`). */
export const viewCommands = viewToggles.map((toggle) => ({
	id: toggle.id,
	name: toggle.name,
	icon: toggle.icon,
	run: (session: SheetSession) => toggle.toggle(session, session.sheetId)
}))

/**
 * The View toggles as ticked items in one section of a menu, read out as checkboxes (`checkedMenuItem`).
 * In a note this person may only read, what is saved on the sheet is shown but disabled: the session refuses the
 * change, and an item that does nothing when clicked reads as broken. The formula bar, this device's own, still switches.
 * @param tab - a tab's menu: that tab's id, and only what is saved on a sheet is offered; absent, the sheet shown
 *   and the device's formula bar too
 */
export function addViewItems(menu: Menu, session: SheetSession, section: string, tab?: string) {
	const sheetId = tab ?? session.sheetId
	for (const toggle of viewToggles) {
		if (tab !== undefined && !toggle.perSheet) continue
		const shown = toggle.shown(session, sheetId)
		if (shown === null) continue
		menu.addItem((item) => {
			checkedMenuItem(item.setTitle(toggle.title).setIcon(toggle.icon).setSection(section), shown)
			item.setDisabled(toggle.perSheet && session.readOnly).onClick(() => toggle.toggle(session, sheetId))
		})
	}
}

/** A "View" item in a menu's section, opening the toggles beside it (or, without submenus, as a menu of their own where it was clicked). */
export function addViewSubmenu(menu: Menu, session: SheetSession, section: string) {
	menu.addItem((item) => {
		item.setTitle('View').setIcon('lucide-eye').setSection(section)
		// Submenus aren't in Obsidian's typings, but every current version has them (as `formatting/index.ts` uses).
		const submenu = (item as MenuItem & { setSubmenu?: () => Menu }).setSubmenu?.()
		if (submenu) {
			addViewItems(submenu, session, 'view')
			return
		}
		item.onClick((event) => {
			const own = new Menu()
			addViewItems(own, session, 'view')
			own.showAtMouseEvent(event as MouseEvent)
		})
	})
}
