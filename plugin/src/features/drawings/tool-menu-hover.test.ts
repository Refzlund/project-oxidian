import { describe, expect, test } from 'bun:test'
import { ToolMenuHover, toolMenuDelay, toolMenuGrace } from './tool-menu-hover'
import { toolsHoverGrace } from './tools-hover'

/** A toolbar's menus the hover drives, on a clock the test moves by hand. */
function setup() {
	const state = { enabled: true, shown: null as { group: string; kept: boolean } | null, now: 0 }
	const pending = new Map<number, { at: number; fn: () => void }>()
	let next = 0
	const hover = new ToolMenuHover(
		{ enabled: () => state.enabled, shown: () => state.shown, open: (group) => (state.shown = { group, kept: false }), close: () => (state.shown = null) },
		{ set: (fn, ms) => (pending.set(++next, { at: state.now + ms, fn }), next), clear: (id) => pending.delete(id) }
	)
	const pass = (ms: number) => {
		state.now += ms
		for (const [id, { at, fn }] of pending) {
			if (at > state.now) continue
			pending.delete(id)
			fn()
		}
	}
	return { state, hover, pass }
}

const mouse = { pointerType: 'mouse' }

describe('a group’s menu on hover', () => {
	test('opens once the mouse has rested on the group; one passing over opens nothing', () => {
		const { state, hover, pass } = setup()
		hover.enter(mouse, 'shapes')
		pass(toolMenuDelay - 1)
		expect(state.shown).toBeNull()
		pass(1)
		expect(state.shown).toEqual({ group: 'shapes', kept: false })
		state.shown = null
		hover.enter(mouse, 'shapes')
		hover.leave(mouse)
		pass(1000)
		expect(state.shown).toBeNull()
	})

	test('stays while the pointer crosses to it and is on it; closes a moment after leaving, before the toolbar collapses', () => {
		const { state, hover, pass } = setup()
		hover.enter(mouse, 'shapes')
		pass(toolMenuDelay)
		hover.leave(mouse)
		pass(toolMenuGrace - 1)
		hover.enterMenu(mouse)
		pass(5000)
		expect(state.shown).not.toBeNull()
		hover.leave(mouse)
		pass(toolMenuGrace)
		expect(state.shown).toBeNull()
		expect(toolMenuGrace).toBeLessThan(toolsHoverGrace)
	})

	test('moving to another group changes to its menu', () => {
		const { state, hover, pass } = setup()
		hover.enter(mouse, 'shapes')
		pass(toolMenuDelay)
		hover.leave(mouse)
		hover.enter(mouse, 'pens')
		pass(toolMenuDelay)
		expect(state.shown?.group).toBe('pens')
	})

	test('a menu kept by a click is neither closed nor changed', () => {
		const { state, hover, pass } = setup()
		state.shown = { group: 'shapes', kept: true }
		hover.enter(mouse, 'pens')
		hover.leave(mouse)
		pass(5000)
		expect(state.shown).toEqual({ group: 'shapes', kept: true })
		// (Kept while the pointer's leaving was waiting.)
		state.shown = { group: 'shapes', kept: false }
		hover.leave(mouse)
		state.shown = { group: 'shapes', kept: true }
		pass(5000)
		expect(state.shown).not.toBeNull()
	})

	test('a touch or a pen, or the setting off: nothing opens; a pick drops what was waiting', () => {
		const { state, hover, pass } = setup()
		hover.enter({ pointerType: 'touch' }, 'shapes')
		hover.enter({ pointerType: 'pen' }, 'shapes')
		pass(1000)
		state.enabled = false
		hover.enter(mouse, 'shapes')
		pass(1000)
		state.enabled = true
		hover.enter(mouse, 'shapes')
		hover.settled()
		pass(1000)
		expect(state.shown).toBeNull()
	})
})
