import { Menu } from 'obsidian'
import type { PdfLayout, PdfThemeMode } from '../../../settings/settings'
import { fitChoices } from './camera-nav'
import { menuItemsFor, type PdfMenuItem, type PdfViewContext } from './extensions'
import type { PdfFit } from './view-memory'

/*
	The display menu (top right, design → The controls): layout, fit, the page look, *Room to write*, the view's
	turn, opening the PDF elsewhere, and what extensions add (`PdfViewExtension.displayMenu`).
*/

/** What the display menu reads and changes. */
export interface DisplayMenuHost {
	layout(): PdfLayout
	setLayout(layout: PdfLayout): void
	fit(): PdfFit
	setFit(fit: PdfFit): void
	mode(): PdfThemeMode
	setMode(mode: PdfThemeMode): void
	/** *Room to write*: 0, 0.5 or 1 of a page's width. */
	room(): number
	setRoom(room: number): void
	/** Turns every page by a quarter (90 clockwise, -90 anticlockwise). */
	turn(by: 90 | -90): void
	openOriginal(): void
	openCompanion(): void
	/** For extensions' items. */
	context: PdfViewContext
}

const layouts: [PdfLayout, string][] = [
	['column', 'One page at a time'],
	['spread', 'Two pages'],
	['spread-cover', 'Two pages, cover alone'],
	['row', 'One row'],
	['grid', 'Grid']
]

const modes: [PdfThemeMode, string][] = [
	['theme', 'Theme colours'],
	['original', 'Original'],
	['sepia', 'Sepia']
]

const rooms: [number, string][] = [
	[0, 'No room to write'],
	[0.5, 'Room to write: half a page'],
	[1, 'Room to write: a page']
]

/** Adds extensions' menu items (shared with the more menu). */
export function addExtensionItems(menu: Menu, items: readonly PdfMenuItem[], ctx: PdfViewContext): void {
	for (const extra of items)
		menu.addItem((item) => {
			item.setSection(extra.section ?? 'extensions').setTitle(extra.title)
			if (extra.icon) item.setIcon(extra.icon)
			if (extra.checked) item.setChecked(extra.checked(ctx))
			item.onClick(() => {
				Promise.resolve(extra.run(ctx)).catch((error: unknown) => console.error(`[Oxidian] PDFs: “${extra.title}” failed`, error))
			})
		})
}

/** Opens the display menu at a click. */
export function showDisplayMenu(e: MouseEvent, host: DisplayMenuHost): void {
	const menu = new Menu()
	const option = (section: string, title: string, checked: boolean, run: () => void) => menu.addItem((item) => item.setSection(section).setTitle(title).setChecked(checked).onClick(run))
	for (const [layout, title] of layouts) option('layout', title, host.layout() === layout, () => host.setLayout(layout))
	for (const [fit, title] of fitChoices) option('fit', title, host.fit() === fit, () => host.setFit(fit))
	for (const [mode, title] of modes) option('look', title, host.mode() === mode, () => host.setMode(mode))
	for (const [room, title] of rooms) option('room', title, host.room() === room, () => host.setRoom(room))
	menu.addItem((item) => item.setSection('turn').setTitle('Turn pages clockwise').setIcon('lucide-rotate-cw').onClick(() => host.turn(90)))
	menu.addItem((item) => item.setSection('turn').setTitle('Turn pages anticlockwise').setIcon('lucide-rotate-ccw').onClick(() => host.turn(-90)))
	addExtensionItems(menu, menuItemsFor('displayMenu', host.context), host.context)
	menu.addItem((item) => item.setSection('open').setTitle('Open in Obsidian’s viewer').setIcon('lucide-file-text').onClick(() => host.openOriginal()))
	menu.addItem((item) => item.setSection('open').setTitle('Open companion note as Markdown').setIcon('lucide-file-pen-line').onClick(() => host.openCompanion()))
	menu.showAtMouseEvent(e)
}
