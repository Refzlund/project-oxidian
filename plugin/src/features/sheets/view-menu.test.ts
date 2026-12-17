import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'

/*
	The View toggles (`view-menu.ts`) as the menus offer them: ticked items in the cell menu's View submenu, the
	tab menu and (`view.test.ts`) the pane's menu, and as the commands the palette lists, each switching what it
	names on a real `SheetSession` (compiled for bun). Obsidian's `Menu` stands in as the items it was given.
*/

/** One item a menu was given: what was set on it, and its submenu's items. */
class ItemStandIn {
	title: unknown = ''
	icon = ''
	section = ''
	checked: boolean | null = null
	click: ((event: unknown) => void) | null = null
	submenu: MenuStandIn | null = null
	disabled = false
	/** The item's element, as far as its attributes go. */
	attributes = new Map<string, string>()
	dom = { setAttribute: (name: string, value: string) => void this.attributes.set(name, value) }
	constructor(readonly submenus: boolean) {}
	setTitle(title: unknown) {
		this.title = title
		return this
	}
	setIcon(icon: string) {
		this.icon = icon
		return this
	}
	setSection(section: string) {
		this.section = section
		return this
	}
	setChecked(checked: boolean | null) {
		this.checked = checked
		return this
	}
	setWarning() {
		return this
	}
	setDisabled(disabled: boolean) {
		this.disabled = disabled
		return this
	}
	onClick(run: (event: unknown) => void) {
		this.click = run
		return this
	}
}

/** Obsidian's `Menu`: the items added, in order; every menu made, the last one shown. */
class MenuStandIn {
	static made: MenuStandIn[] = []
	/** Whether items offer submenus (`setSubmenu`), as every current Obsidian's do. */
	static submenus = true
	items: ItemStandIn[] = []
	shown = false
	constructor() {
		MenuStandIn.made.push(this)
	}
	addItem(build: (item: ItemStandIn) => void) {
		const item = new ItemStandIn(MenuStandIn.submenus)
		if (MenuStandIn.submenus) Object.assign(item, { setSubmenu: () => (item.submenu = new MenuStandIn()) })
		build(item)
		this.items.push(item)
		return this
	}
	addSeparator() {
		return this
	}
	showAtMouseEvent() {
		this.shown = true
	}
	onHide() {}
	/** The item titled `title` (a plain-text title), if any. */
	item(title: string) {
		return this.items.find((item) => item.title === title)
	}
}

useTestDom()
// Obsidian's titles take a fragment with its helpers (a shortcut's span), as `answer-menu.test.ts` gives it.
Object.defineProperty(window.DocumentFragment.prototype, 'createSpan', {
	configurable: true,
	value(this: DocumentFragment, options: { cls?: string; text?: string }) {
		const span = (this.ownerDocument ?? document).createElement('span')
		if (options.cls) span.className = options.cls
		span.textContent = options.text ?? ''
		return this.appendChild(span)
	}
})
const obsidian = await import('obsidian')
mock.module('obsidian', () => ({ ...obsidian, Menu: MenuStandIn }))
const { addViewItems, addViewSubmenu, viewCommands } = await import('./view-menu')
const { cellMenu, tabMenu } = await import('./menus')
const { spreadsheetWith } = await import('./engine/workbook-fixture')
const { showsFramePart } = await import('./model')
type Session = import('./session.svelte').SheetSession

let runes: CompiledRunes
let SheetSession: new (host: unknown) => Session
beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	SheetSession = (await runes.load<{ SheetSession: typeof SheetSession }>('session')).SheetSession
})
afterAll(() => runes.remove())

/** A device's formula bar choice as the host hands it over, counting its switches. */
const formulaBar = () => ({
	shown: true,
	toggle() {
		this.shown = !this.shown
	}
})

/** A session on two tabs, "Sheet 1" shown; its host has a formula bar choice unless `withBar` is false. */
function sessionOn(withBar = true) {
	const bar = formulaBar()
	const session = new SheetSession({ openLink() {}, notify() {}, ...(withBar ? { formulaBar: bar } : {}) })
	session.load(spreadsheetWith({ A1: '1' }, ['Other']), true)
	return { session, bar }
}

/** Each item of a menu as `title: ticked`. */
const ticks = (menu: MenuStandIn) => menu.items.map((item) => `${String(item.title)}: ${item.checked}`)

describe('the View items', () => {
	test('are ticked while their part shows, for the sheet shown and this device', () => {
		const { session } = sessionOn()
		const menu = new MenuStandIn()
		addViewItems(menu as never, session, 'view')
		expect(ticks(menu)).toEqual(['Show gridlines: true', 'Show headings: true', 'Show formula bar: true'])
		expect(menu.items.every((item) => item.section === 'view')).toBe(true)
	})

	test('a click switches each, and the next menu shows it unticked (mutant: an item that switches the wrong part)', () => {
		const { session, bar } = sessionOn()
		const first = new MenuStandIn()
		addViewItems(first as never, session, 'view')
		for (const item of first.items) item.click!({})
		expect(showsFramePart(session.sheet, 'gridlines')).toBe(false)
		expect(showsFramePart(session.sheet, 'headings')).toBe(false)
		expect(bar.shown).toBe(false)
		const next = new MenuStandIn()
		addViewItems(next as never, session, 'view')
		expect(ticks(next)).toEqual(['Show gridlines: false', 'Show headings: false', 'Show formula bar: false'])
	})

	test('read out as checkboxes, on or off as ticked (mutant: `setChecked` alone)', () => {
		const { session } = sessionOn()
		session.apply((s) => ({ ...s, sheets: s.sheets.map((sheet) => (sheet.sheet === 's1' ? { ...sheet, headings: false as const } : sheet)) }))
		const menu = new MenuStandIn()
		addViewItems(menu as never, session, 'view')
		expect(menu.items.map((item) => `${item.attributes.get('role')} ${item.attributes.get('aria-checked')}`)).toEqual([
			'menuitemcheckbox true',
			'menuitemcheckbox false',
			'menuitemcheckbox true'
		])
	})

	test('in a note this person may only read: gridlines and headings shown but disabled, the device’s formula bar still on offer (mutant: all enabled)', () => {
		const { session } = sessionOn()
		session.live = { readOnly: true } as never
		const menu = new MenuStandIn()
		addViewItems(menu as never, session, 'view')
		expect(menu.items.map((item) => `${String(item.title)}: ${item.disabled ? 'disabled' : 'enabled'}`)).toEqual([
			'Show gridlines: disabled',
			'Show headings: disabled',
			'Show formula bar: enabled'
		])
		const writable = new MenuStandIn()
		addViewItems(writable as never, sessionOn().session, 'view')
		expect(writable.items.some((item) => item.disabled)).toBe(false)
	})

	test('without a formula bar choice (a host with none), no formula bar item', () => {
		const menu = new MenuStandIn()
		addViewItems(menu as never, sessionOn(false).session, 'view')
		expect(menu.items.map((item) => item.title)).toEqual(['Show gridlines', 'Show headings'])
	})

	test('for a tab: only what its sheet saves, read from and switched on THAT tab, not the one shown (mutant: the shown sheet’s)', () => {
		const { session } = sessionOn()
		const menu = new MenuStandIn()
		addViewItems(menu as never, session, 'view', 's2')
		expect(menu.items.map((item) => item.title)).toEqual(['Show gridlines', 'Show headings'])
		menu.item('Show gridlines')!.click!({})
		expect(session.spreadsheet.sheets.map((sheet) => showsFramePart(sheet, 'gridlines'))).toEqual([true, false])
		const again = new MenuStandIn()
		addViewItems(again as never, session, 'view', 's2')
		expect(again.item('Show gridlines')!.checked).toBe(false)
	})

	test('a View item opens them as its submenu', () => {
		const { session } = sessionOn()
		const menu = new MenuStandIn()
		addViewSubmenu(menu as never, session, 'view')
		const view = menu.item('View')!
		expect(ticks(view.submenu!)).toEqual(['Show gridlines: true', 'Show headings: true', 'Show formula bar: true'])
	})

	test('without submenus, the View item opens them as a menu of their own', () => {
		MenuStandIn.submenus = false
		try {
			const { session } = sessionOn()
			const menu = new MenuStandIn()
			addViewSubmenu(menu as never, session, 'view')
			menu.item('View')!.click!({})
			const own = MenuStandIn.made.at(-1)!
			expect(own.shown).toBe(true)
			expect(own.items.map((item) => item.title)).toEqual(['Show gridlines', 'Show headings', 'Show formula bar'])
		} finally {
			MenuStandIn.submenus = true
		}
	})
})

describe('where the menus offer them', () => {
	test('the cell menu ends its view section with View, holding all three (mutant: left out of the cell menu)', () => {
		const { session } = sessionOn()
		const menu = cellMenu(session, { read: async () => ({ text: '', html: null }), write: async () => {} }) as unknown as MenuStandIn
		const view = menu.items.at(-1)!
		expect([view.title, view.section]).toEqual(['View', 'view'])
		expect(view.submenu!.items.map((item) => item.title)).toEqual(['Show gridlines', 'Show headings', 'Show formula bar'])
	})

	test('a tab’s menu offers that tab’s gridlines and headings (mutant: left out of the tab menu)', () => {
		const { session } = sessionOn()
		const menu = tabMenu(session, 's2', () => {}) as unknown as MenuStandIn
		const view = menu.items.filter((item) => item.section === 'view')
		expect(view.map((item) => item.title)).toEqual(['Show gridlines', 'Show headings'])
		view[1].click!({})
		expect(session.spreadsheet.sheets.map((sheet) => showsFramePart(sheet, 'headings'))).toEqual([true, false])
	})
})

describe('the commands', () => {
	test('are listed for the palette by id, each switching its part on the sheet shown (mutant: a command running another’s toggle)', () => {
		expect(viewCommands.map((command) => command.id)).toEqual(['toggle-gridlines', 'toggle-headings', 'toggle-formula-bar'])
		const { session, bar } = sessionOn()
		session.showSheet('s2')
		const run = (id: string) => viewCommands.find((command) => command.id === id)!.run(session)
		run('toggle-gridlines')
		expect(session.spreadsheet.sheets.map((sheet) => showsFramePart(sheet, 'gridlines'))).toEqual([true, false])
		run('toggle-headings')
		expect(session.spreadsheet.sheets.map((sheet) => showsFramePart(sheet, 'headings'))).toEqual([true, false])
		expect(bar.shown).toBe(true)
		run('toggle-formula-bar')
		expect(bar.shown).toBe(false)
		run('toggle-gridlines')
		expect(showsFramePart(session.sheet, 'gridlines')).toBe(true)
	})
})
