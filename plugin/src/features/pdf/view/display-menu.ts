import { Menu } from 'obsidian'
import type { PdfLayout, PdfScrolling, PdfThemeMode } from '../../../settings/settings'
import { fitChoices } from './camera-nav'
import { menuItemsFor, type PdfMenuItem, type PdfViewContext } from './extensions'
import type { PdfFit } from './view-memory'

/*
	The display menu (top right, design → The controls): layout, fit, how it scrolls, the page look, *Room to
	write*, the view's turn, opening the PDF elsewhere, and what extensions add (`PdfViewExtension.displayMenu`).
*/

/** What the display menu reads and changes. */
export interface DisplayMenuHost {
	layout(): PdfLayout
	setLayout(layout: PdfLayout): void
	fit(): PdfFit
	setFit(fit: PdfFit): void
	/** How the view scrolls over the pages (`page-scroll.ts`): kept centred on them, or freely. */
	scrolling(): PdfScrolling
	setScrolling(scrolling: PdfScrolling): void
	/** The look chosen for this PDF (`chosenLook`); undefined when it follows the setting. */
	ownMode(): PdfThemeMode | undefined
	/** The setting's look for the theme in use: what the PDF shows without a look of its own. */
	settingMode(): PdfThemeMode
	/** Chooses the PDF's own look; null drops it, so the PDF follows the setting again. */
	setMode(mode: PdfThemeMode | null): void
	/** *Room to write*: 0, 0.5 or 1 of a page's width. */
	room(): number
	setRoom(room: number): void
	/** Turns every page by a quarter (90 clockwise, -90 anticlockwise), pages turned on their own with them. */
	turn(by: 90 | -90): void
	/** The page in view (1-based): what *Turn this page* turns. */
	page(): number
	/** Turns the page in view by a quarter, on its own (view only). */
	turnPage(by: 90 | -90): void
	/** Whether any page is turned (all of them, or one on its own). */
	turned(): boolean
	/** Turns every page back upright, pages turned on their own too. */
	turnUpright(): void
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

/** The ways to scroll, as the display menu names them. */
export const scrollingChoices: readonly [PdfScrolling, string][] = [
	['center', 'Keep pages centred'],
	['free', 'Move freely']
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

/**
 * The page look: the setting (naming the look it gives now), or a look of the PDF's own. The one in use is
 * checked: the setting while the PDF has none of its own.
 */
export function addLookItems(menu: Pick<Menu, 'addItem'>, host: Pick<DisplayMenuHost, 'ownMode' | 'settingMode' | 'setMode'>): void {
	const own = host.ownMode()
	const name = modes.find(([mode]) => mode === host.settingMode())?.[1] ?? host.settingMode()
	const option = (title: string, checked: boolean, run: () => void) => menu.addItem((item) => item.setSection('look').setTitle(title).setChecked(checked).onClick(run))
	option(`Use the setting (${name})`, own === undefined, () => host.setMode(null))
	for (const [mode, title] of modes) option(title, own === mode, () => host.setMode(mode))
}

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

/**
 * The view's turn (design → The canvas: "Rotate view per page or for all pages"; view only): the page in
 * view, or every page; and back upright once anything is turned.
 */
export function addTurnItems(menu: Pick<Menu, 'addItem'>, host: Pick<DisplayMenuHost, 'page' | 'turnPage' | 'turn' | 'turned' | 'turnUpright'>): void {
	const turn = (title: string, icon: string, run: () => void) => menu.addItem((item) => item.setSection('turn').setTitle(title).setIcon(icon).onClick(run))
	const page = host.page()
	turn(`Turn page ${page} clockwise`, 'lucide-rotate-cw', () => host.turnPage(90))
	turn(`Turn page ${page} anticlockwise`, 'lucide-rotate-ccw', () => host.turnPage(-90))
	turn('Turn all pages clockwise', 'lucide-rotate-cw', () => host.turn(90))
	turn('Turn all pages anticlockwise', 'lucide-rotate-ccw', () => host.turn(-90))
	if (host.turned()) turn('Turn every page back upright', 'lucide-undo-2', () => host.turnUpright())
}

/** How the view scrolls (`page-scroll.ts`): the pages kept centred, or free to move, the one in use checked. */
export function addScrollingItems(menu: Pick<Menu, 'addItem'>, host: Pick<DisplayMenuHost, 'scrolling' | 'setScrolling'>): void {
	const now = host.scrolling()
	for (const [scrolling, title] of scrollingChoices) menu.addItem((item) => item.setSection('scroll').setTitle(title).setChecked(now === scrolling).onClick(() => host.setScrolling(scrolling)))
}

/** Opens the display menu at a click. */
export function showDisplayMenu(e: MouseEvent, host: DisplayMenuHost): void {
	const menu = new Menu()
	const option = (section: string, title: string, checked: boolean, run: () => void) => menu.addItem((item) => item.setSection(section).setTitle(title).setChecked(checked).onClick(run))
	for (const [layout, title] of layouts) option('layout', title, host.layout() === layout, () => host.setLayout(layout))
	for (const [fit, title] of fitChoices) option('fit', title, host.fit() === fit, () => host.setFit(fit))
	addScrollingItems(menu, host)
	addLookItems(menu, host)
	for (const [room, title] of rooms) option('room', title, host.room() === room, () => host.setRoom(room))
	addTurnItems(menu, host)
	addExtensionItems(menu, menuItemsFor('displayMenu', host.context), host.context)
	menu.addItem((item) => item.setSection('open').setTitle('Open in Obsidian’s viewer').setIcon('lucide-file-text').onClick(() => host.openOriginal()))
	menu.addItem((item) => item.setSection('open').setTitle('Open companion note as Markdown').setIcon('lucide-file-pen-line').onClick(() => host.openCompanion()))
	menu.showAtMouseEvent(e)
}
