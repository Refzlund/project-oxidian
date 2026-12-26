import { afterEach, expect, mock, test } from 'bun:test'

// (Bun shares module stand-ins between test files: every other name keeps the value it had.)
const standIns = { ...(await import('obsidian')) }
const Platform = { ...standIns.Platform, isMobile: false }
mock.module('obsidian', () => ({ ...standIns, Platform }))
const { ToolMenuHover } = await import('../features/drawings/tool-menu-hover')
const { ToolsHover } = await import('../features/drawings/tools-hover')

/*
	The drawing's toolbar on a phone or tablet: the `mouse` enter and leave Android's web view sends of its own after a
	tap (`mouse-hover.ts`) open and close nothing, neither the collapsed toolbar nor a group's menu of tools.
*/

afterEach(() => {
	Platform.isMobile = false
})

/** A toolbar and a group's menu, whose waits are over at once, and what the pointer's coming and going did to them. */
function toolbar() {
	const did: string[] = []
	let open = false
	let shown: { group: string; kept: boolean } | null = null
	const timer = { set: (fn: () => void) => (fn(), 0), clear() {} }
	const tools = new ToolsHover({ isOpen: () => open, open: () => ((open = true), did.push('tools open')), collapse: () => ((open = false), did.push('tools collapse')), held: () => false }, timer)
	const menu = new ToolMenuHover({ enabled: () => true, shown: () => shown, open: (group) => ((shown = { group, kept: false }), did.push('menu open')), close: () => ((shown = null), did.push('menu close')) }, timer)
	return {
		did,
		/** The pointer comes onto the toolbar and a group of it, and leaves both. */
		passBy() {
			const mouse = { pointerType: 'mouse' }
			tools.enter(mouse)
			menu.enter(mouse, 'pen')
			menu.leave(mouse)
			tools.leave(mouse)
		}
	}
}

test('on a phone or tablet, the web view’s own mouse events open and close nothing', () => {
	Platform.isMobile = true
	const { did, passBy } = toolbar()
	passBy()
	expect(did).toEqual([])
})

test('on a computer, a mouse opens the toolbar and a group’s menu by pointing, and closes both by leaving', () => {
	const { did, passBy } = toolbar()
	passBy()
	expect(did).toEqual(['tools open', 'menu open', 'menu close', 'tools collapse'])
})
