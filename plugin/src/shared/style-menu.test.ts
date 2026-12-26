import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import type { Menu } from 'obsidian'

// (Bun shares module stand-ins between test files: every other name keeps the value it had.)
const standIns = { ...(await import('obsidian')) }
const Platform = { ...standIns.Platform, isMobile: false }
mock.module('obsidian', () => ({ ...standIns, Platform }))
const { StyleMenus } = await import('./style-menu')

/*
	A style button's menu on a phone, where Obsidian shows it as a sheet with a backdrop over the button: the
	pointer events that brings with it, a mouse's leave as the sheet opens and enter as it goes, open and close
	nothing. With a mouse on a computer they still do.
*/

let window: Window
const realWindow = globalThis.window
beforeEach(() => {
	window = new Window()
	// (With no menu shown, `StyleMenus` takes the global window.)
	globalThis.window = window as never
})
afterEach(async () => {
	globalThis.window = realWindow
	Platform.isMobile = false
	await window.happyDOM.close()
})

/** A style button, and how often its menu opened and closed. */
function styleButton() {
	const button = window.document.createElement('button') as unknown as HTMLElement
	button.setAttr = (name, value) => button.setAttribute(name, String(value))
	window.document.body.append(button as never)
	const count = { opened: 0, closed: 0 }
	const menu = () => {
		let hidden = () => {}
		return {
			setUseNativeMenu() {},
			showAtPosition: () => void count.opened++,
			onHide: (fn: () => void) => void (hidden = fn),
			hide: () => {
				count.closed++
				hidden()
			}
		} as unknown as Menu
	}
	const menus = new StyleMenus(() => true)
	menus.attach(button, { menu })
	const mouse = (type: string) => button.dispatchEvent(new window.PointerEvent(type, { pointerType: 'mouse' }) as unknown as Event)
	return { count, mouse, menus, click: () => button.dispatchEvent(new window.MouseEvent('click') as unknown as Event) }
}

/** Longer than the moment a menu waits after the pointer leaves it. */
const pastGrace = () => Bun.sleep(220)

test('on a phone, a tapped menu stays open as its sheet covers the button, and stays closed once put away', async () => {
	Platform.isMobile = true
	const { count, mouse, menus, click } = styleButton()

	click()
	mouse('pointerleave')
	await pastGrace()
	expect(count).toEqual({ opened: 1, closed: 0 })

	menus.close()
	mouse('pointerenter')
	expect(count).toEqual({ opened: 1, closed: 1 })
})

test('on a computer, a mouse still opens the menu by pointing and closes it by leaving', async () => {
	const { count, mouse } = styleButton()

	mouse('pointerenter')
	expect(count).toEqual({ opened: 1, closed: 0 })

	mouse('pointerleave')
	await pastGrace()
	expect(count).toEqual({ opened: 1, closed: 1 })
})
