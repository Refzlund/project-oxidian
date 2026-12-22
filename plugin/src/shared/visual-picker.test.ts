import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { MenuStandIn } from '../testing/menu-stand-in'
import type { PickerSection } from './visual-picker'

// (Bun shares module stand-ins between test files: every other name keeps the value it had.)
const standIns = { ...(await import('obsidian')) }
mock.module('obsidian', () => ({ ...standIns, Menu: MenuStandIn }))
const { drawPicture, pickerMenu, section } = await import('./visual-picker')

/*
	The picture as `pickerMenu` draws it into its menu item (`drawPicture`), in a page of its own: the parts
	a screen reader and the keys reach, and what picking does.
*/

let window: Window
const realDocument = globalThis.document
beforeEach(() => {
	window = new Window()
	// (`svgEl` makes its elements with the global document.)
	globalThis.document = window.document as unknown as Document
})
afterEach(() => {
	globalThis.document = realDocument
})

/** A holder in the page, as the menu item is. */
function holder(): HTMLElement {
	const host = document.createElement('div')
	document.body.append(host)
	return host
}

/** A section of plain letters, picked into `picked`. */
function letters(values: string[], picked: string[], extra: Partial<PickerSection<string>> = {}) {
	return section<string>({ columns: 6, cell: { w: 30, h: 30 }, options: values.map((value) => ({ value, label: value.toUpperCase(), draw: () => {} })), isOn: () => false, pick: (v) => void picked.push(v), ...extra })
}

/** A drawn part by its label. */
const cellOf = (host: HTMLElement, label: string) => host.querySelector(`[aria-label="${label}"]`) as unknown as SVGGElement & HTMLElement
/** A key pressed where the focus is (the picture listens on its holder). */
const press = (key: string) => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as unknown as Event)
const click = (el: Element) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)

describe('the menu', () => {
	const globals = globalThis as { activeDocument?: unknown }
	const had = globals.activeDocument
	afterEach(() => {
		for (const menu of [...MenuStandIn.shown]) menu.hide()
		globals.activeDocument = had
	})
	/** A picker menu shown, one with a number field under it or without. */
	function shown(withField: boolean) {
		globals.activeDocument = document
		const field = { min: 1, max: 100, step: 1, label: 'Size', value: () => 20, isOn: () => false, set: () => {} }
		const menu = pickerMenu('Size', () => [letters(['a', 'b'], [])], withField ? field : undefined) as unknown as MenuStandIn
		menu.showAtPosition()
		return menu
	}

	// Mutant killed: Escape taken from the menu's own handler and answered with nothing (no menu closed, and the key
	// went on to the editor under it, which let go of the selection).
	test('Escape closes it, and goes no further', () => {
		for (const withField of [false, true]) {
			const menu = shown(withField)
			expect([menu.press('Escape'), MenuStandIn.shown.length]).toEqual([true, 0])
		}
	})

	test('typing in its number field, keys are the field\'s: Escape closes it from there', () => {
		const menu = shown(true)
		const input = document.querySelector('input')!
		input.focus()
		expect(menu.press('Backspace')).toBe(false)
		expect(MenuStandIn.shown).toHaveLength(1)
		expect([menu.press('Escape'), MenuStandIn.shown.length]).toEqual([false, 0])
	})
})

describe('the picture', () => {
	// Mutant killed: tabs drawn as radios (read as a choice among values, not as what the swatches under them show).
	test('tabs are a tab list: each a tab, the open one selected', () => {
		const host = holder()
		drawPicture(host, 'Fill', () => [letters(['a', 'b'], [], { tabs: true, isOn: (v) => v === 'b' })])
		expect(host.querySelector('[role="tablist"]')).not.toBeNull()
		expect([...host.querySelectorAll('[role="tab"]')].map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-selected')])).toEqual([
			['A', 'false'],
			['B', 'true']
		])
		expect(host.querySelector('[aria-checked]')).toBeNull()
	})

	// Mutants killed: a disabled part still picking (by click or Enter); not read as unavailable; not dimmed.
	test('a disabled part is dimmed and read as unavailable, and picking it does nothing', () => {
		const host = holder()
		const picked: string[] = []
		drawPicture(host, 'Fill', () => [letters(['a'], picked, { disabled: true })])
		const a = cellOf(host, 'A')
		expect(a.getAttribute('aria-disabled')).toBe('true')
		expect(a.closest('.oxidian-picker-part')?.classList.contains('is-disabled')).toBe(true)
		click(a)
		a.focus()
		press('Enter')
		expect(picked).toEqual([])
	})

	// Mutant killed: `rows` ignored (the picture would shrink to the options there are).
	test('a part keeps the rows it asks for', () => {
		const host = holder()
		drawPicture(host, 'Fill', () => [letters(['a', 'b'], [], { rows: 3 })])
		// Padding 4 above and below three 30-unit rows.
		expect(host.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 188 98')
	})

	// Mutants killed: tabs not naming the part they control; that part not a tab panel named by the open tab.
	test('tabs control the part after them, a tab panel named by the open tab', () => {
		const host = holder()
		drawPicture(host, 'Fill', () => [letters(['a', 'b'], [], { tabs: true, isOn: (v) => v === 'b' }), letters(['x'], [])])
		const panel = host.querySelector('[role="tabpanel"]')!
		expect(panel.querySelector('[aria-label="X"]')).not.toBeNull()
		const tabs = [...host.querySelectorAll('[role="tab"]')]
		expect(tabs.map((tab) => tab.getAttribute('aria-controls'))).toEqual([panel.id, panel.id])
		expect(panel.getAttribute('aria-labelledby')).toBe(tabs[1].id)
		expect(new Set([panel.id, tabs[0].id, tabs[1].id]).size).toBe(3)
	})

	// Mutant killed: an action ("Add colour…") read out as a radio, chosen or not, rather than as a button.
	test('an action is read out as a button, with no chosen state', () => {
		const host = holder()
		drawPicture(host, 'Fill', () => [section<string>({ columns: 6, cell: { w: 30, h: 30 }, options: [{ value: 'add', label: 'Add colour…', draw: () => {}, action: true }], isOn: () => false, pick: () => {} })])
		const add = cellOf(host, 'Add colour…')
		expect([add.getAttribute('role'), add.hasAttribute('aria-checked')]).toEqual(['button', false])
	})
})

describe('removable options', () => {
	/** A picture of `values`, each removable, drawn from a list that removing shortens. */
	function removable(values: string[]) {
		const host = holder()
		const left = [...values]
		const picked: string[] = []
		const picture = drawPicture(host, 'Fill', () => [
			section<string>({
				columns: 6,
				cell: { w: 30, h: 30 },
				options: left.map((value) => ({ value, label: value.toUpperCase(), draw: () => {}, remove: () => void left.splice(left.indexOf(value), 1) })),
				isOn: () => false,
				pick: (v) => void picked.push(v)
			})
		])
		return { host, left, picked, picture }
	}

	// Mutants killed: Delete not handled; the focus lost after (it goes to the option beside the one removed);
	// not announced to screen readers.
	test('Delete or Backspace removes the focused one, and the focus moves to the one beside it', () => {
		const { host, left } = removable(['a', 'b', 'c'])
		expect(cellOf(host, 'B').getAttribute('aria-keyshortcuts')).toBe('Delete')
		cellOf(host, 'B').focus()
		press('Delete')
		expect(left).toEqual(['a', 'c'])
		expect(document.activeElement?.getAttribute('aria-label')).toBe('C')
		press('Backspace')
		expect(left).toEqual(['a'])
		expect(document.activeElement?.getAttribute('aria-label')).toBe('A')
	})

	// Mutant killed: the × picking the colour as well (its click reaching the cell). A right-click doesn't
	// remove: Android fires it for a long press.
	test('its × removes it, without picking it; a right-click (or a long press) doesn’t', () => {
		const { host, left, picked } = removable(['a', 'b'])
		click(cellOf(host, 'A').querySelector('.oxidian-picker-remove')!)
		expect(left).toEqual(['b'])
		cellOf(host, 'B').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }) as unknown as Event)
		expect(left).toEqual(['b'])
		expect(picked).toEqual([])
	})

	// Mutant killed: Delete taken (and so swallowed) where nothing can be removed.
	test('Delete on an option that can’t be removed is left to others', () => {
		const host = holder()
		const picture = drawPicture(host, 'Fill', () => [letters(['a'], [])])
		cellOf(host, 'A').focus()
		expect(picture.onKey(new window.KeyboardEvent('keydown', { key: 'Delete' }) as unknown as KeyboardEvent)).toBe(false)
		expect(cellOf(host, 'A').querySelector('.oxidian-picker-remove')).toBeNull()
	})
})
