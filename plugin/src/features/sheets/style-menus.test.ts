import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { fakeColorHost } from '../../shared/color-tabs-fixture'
import type { ColorHost } from '../../shared/color-tabs'
import { emptySpreadsheet } from './model'
import type { SheetSession } from './session.svelte'

/*
	The spreadsheet's colour menus as they are opened (the style bar's text colour, fill and borders; a tab's
	Colour…), with an Obsidian menu that keeps its items, so what each menu draws can be read: that the
	session's colour host reaches every one of them.
*/

/** An Obsidian menu item, as far as the menus use one: its title, what a click on it runs, its element. */
class ItemStandIn {
	title = ''
	run: (() => void) | null = null
	dom = globalThis.document?.createElement('div')
	setTitle(title: string) {
		this.title = title
		return this
	}
	onClick(run: () => void) {
		this.run = run
		return this
	}
	setIcon() {
		return this
	}
	// (The tab menu's View items can be disabled, in a read-only note.)
	setDisabled() {
		return this
	}
	setSection() {
		return this
	}
	setWarning() {
		return this
	}
	setChecked() {
		return this
	}
}

/** Every menu made, in order. */
const menus: MenuStandIn[] = []

/** An Obsidian menu that keeps its items (and shows nothing). */
class MenuStandIn {
	items: ItemStandIn[] = []
	constructor() {
		menus.push(this)
	}
	addItem(build: (item: ItemStandIn) => void) {
		const item = new ItemStandIn()
		build(item)
		this.items.push(item)
		return this
	}
	register() {}
	onHide() {}
	showAtPosition() {}
	hide() {}
}

// (Bun shares module stand-ins between test files: every other name keeps the value it had.)
const standIns = { ...(await import('obsidian')) }
mock.module('obsidian', () => ({ ...standIns, Menu: MenuStandIn }))
const { bordersMenu, colorMenu } = await import('./style-menus')
const { tabMenu } = await import('./menus')

// (Obsidian's `activeDocument` too, which the picker reads to find the focused element (`visual-picker.ts`). Set
// here, not left to whichever file set it before: alone, or run first, this file read none and every menu threw.)
const globals = globalThis as { document?: unknown; HTMLElement?: unknown; activeDocument?: unknown }
const real = { document: globals.document, HTMLElement: globals.HTMLElement, activeDocument: globals.activeDocument, hadActiveDocument: 'activeDocument' in globals }
beforeAll(() => {
	const window = new Window()
	globals.document = window.document
	globals.HTMLElement = window.HTMLElement
	globals.activeDocument = window.document
})
afterAll(() => {
	globals.document = real.document
	globals.HTMLElement = real.HTMLElement
	if (real.hadActiveDocument) globals.activeDocument = real.activeDocument
	else delete globals.activeDocument
})

/** A session as the menus read it: its host (with `colors`), one empty sheet, A1 active. */
const sessionWith = (colors?: ColorHost) =>
	({ host: { colors, openLink() {}, notify() {} }, spreadsheet: emptySpreadsheet(), sheetId: 's1', selection: { active: { row: 0, col: 0 } }, cellAt: () => undefined }) as unknown as SheetSession

/** The tabs a picker menu drew, by name (none: no tab list). */
const tabsIn = (menu: unknown) => [...((menu as MenuStandIn).items[0].dom.querySelectorAll('[role="tab"]') ?? [])].map((el) => el.getAttribute('aria-label'))

describe('the colour menus', () => {
	// Mutants killed: a menu not given the session's colour host (each would offer the theme's colours only).
	test('the style bar’s text colour, fill and borders show the colour tabs, on the tab last shown', () => {
		const { host } = fakeColorHost({ tab: 'vibrant' })
		const session = sessionWith(host)
		for (const menu of [colorMenu(session, 'color'), colorMenu(session, 'fill'), bordersMenu(session)]) {
			expect(tabsIn(menu)).toEqual(['Vibrant', 'Faded', 'My Palette'])
			expect((menu as unknown as MenuStandIn).items[0].dom.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('aria-label')).toBe('Vibrant')
		}
	})

	test('a tab’s Colour… shows them too', () => {
		const { host } = fakeColorHost()
		tabMenu(sessionWith(host), 's1', () => {})
		menus.at(-1)!.items.find((item) => item.title === 'Colour…')!.run!()
		expect(tabsIn(menus.at(-1))).toEqual(['Vibrant', 'Faded', 'My Palette'])
	})

	test('without a colour host, the theme’s colours only, as before', () => {
		expect(tabsIn(colorMenu(sessionWith(), 'fill'))).toEqual([])
	})
})
