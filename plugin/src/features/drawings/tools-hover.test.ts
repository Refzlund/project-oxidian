import { describe, expect, test } from 'bun:test'
import { ToolsHover, toolsHoverClick, toolsHoverGrace } from './tools-hover'

/*
	The collapsed toolbar on hover (`tools-hover.ts`): a mouse pointing at it opens the tools, leaving collapses
	what hover opened after a grace, and the wiring in `Drawing.svelte` (read from its source, as the editor isn't
	mounted in tests).
*/

/** A toolbar the hover drives, on a timer the test runs by hand. */
function setup() {
	const state = { open: false, held: false, now: 1000 }
	const pending = new Map<number, () => void>()
	let next = 0
	const hover = new ToolsHover(
		{ isOpen: () => state.open, open: () => (state.open = true), collapse: () => (state.open = false), held: () => state.held },
		{ set: (fn) => (pending.set(++next, fn), next), clear: (id) => pending.delete(id), now: () => state.now }
	)
	/** Runs the timers due: the grace passing. */
	const wait = () => {
		const due = [...pending.values()]
		pending.clear()
		for (const fn of due) fn()
	}
	return { state, hover, wait, pending }
}

const mouse = { pointerType: 'mouse' }

describe('the collapsed toolbar opens on hover', () => {
	test('a mouse pointing at it opens the tools; leaving collapses them after the grace, not at once', () => {
		const { state, hover, wait } = setup()
		hover.enter(mouse)
		expect(state.open).toBe(true)
		hover.leave(mouse)
		expect(state.open).toBe(true)
		wait()
		expect(state.open).toBe(false)
		expect(toolsHoverGrace).toBeGreaterThanOrEqual(200)
	})

	test('coming back within the grace keeps them open', () => {
		const { state, hover, wait, pending } = setup()
		hover.enter(mouse)
		hover.leave(mouse)
		hover.enter(mouse)
		expect(pending.size).toBe(0)
		wait()
		expect(state.open).toBe(true)
	})

	test('a touch or a pen leaves it to the tap (its pointerenter comes just before the click that opens them)', () => {
		const { state, hover } = setup()
		hover.enter({ pointerType: 'touch' })
		hover.enter({ pointerType: 'pen' })
		expect(state.open).toBe(false)
	})

	test('opened by a click or the keyboard, they stay when the pointer leaves', () => {
		const { state, hover, wait, pending } = setup()
		state.open = true
		hover.settled()
		hover.enter(mouse)
		hover.leave(mouse)
		expect(pending.size).toBe(0)
		wait()
		expect(state.open).toBe(true)
		// (Hover opened them, then a click made them the person's: likewise.)
		state.open = false
		hover.enter(mouse)
		hover.settled()
		hover.leave(mouse)
		wait()
		expect(state.open).toBe(true)
	})

	test('a menu of tools opened from the bar keeps them open while it is', () => {
		const { state, hover, wait } = setup()
		hover.enter(mouse)
		state.held = true
		hover.leave(mouse)
		wait()
		expect(state.open).toBe(true)
	})

	test('collapsed meanwhile (a tool picked), a later grace changes nothing, and the next hover opens them again', () => {
		const { state, hover, wait } = setup()
		hover.enter(mouse)
		hover.leave(mouse)
		state.open = false
		hover.settled()
		wait()
		expect(state.open).toBe(false)
		hover.enter(mouse)
		expect(state.open).toBe(true)
	})

	test('the editor wires it to the toolbar, only with the option, and settles it when the tools are opened on purpose or collapse', async () => {
		const source = (await Bun.file(new URL('./Drawing.svelte', import.meta.url)).text()).replace(/\r\n/g, '\n')
		// (On the toolbar itself, and only while the tools collapse: a drawing's toolbar never changes.)
		expect(source).toMatch(/class=\{\['oxidian-drawing-toolbar'[^>]*\{@attach hoverOpensTools\}/s)
		expect(source).toMatch(/function hoverOpensTools\(el: HTMLElement\) \{\n\t\tif \(!session\.options\.collapseTools\) return\n/)
		expect(source).toContain("el.addEventListener('pointerenter', arrive)")
		expect(source).toContain("el.addEventListener('pointerleave', leave)")
		expect(source).toContain('{ isOpen: () => toolsOpen, open: () => ((toolMenu = null), (toolsOpen = true)), collapse: () => (toolsOpen = false), held: () => !!toolMenu }')
		expect(source).toMatch(/function openTools\(viaKeyboard: boolean\) \{\n[^}]*\t\ttoolsOpen = true\n[^}]*toolsHover\.settled\(\)/)
		expect(source).toContain('if (!toolsOpen) untrack(() => toolsHover.settled())')
		expect(source).toContain('onDestroy(() => toolsHover.dispose())')
	})
})

describe('a click aimed at the collapsed bar, as hover opens it under the pointer', () => {
	/** The collapsed bar: the tool in use and its arrow, 80 by 36 pixels at the bottom left. */
	const bar = { left: 10, top: 700, right: 90, bottom: 736 }
	/** A mouse click at a point (`detail` 1: a press, not the keyboard). */
	const at = (clientX: number, clientY: number, detail = 1) => ({ clientX, clientY, detail })

	test('a click on its spot just after hover opened it keeps the tools open and picks nothing', () => {
		const { state, hover, wait } = setup()
		hover.enter(mouse, bar)
		state.now += 150
		expect(hover.click(at(30, 718))).toBe(true)
		// Kept open as a click on the collapsed bar keeps them: leaving no longer collapses them.
		hover.leave(mouse)
		wait()
		expect(state.open).toBe(true)
		// The next click is a pick.
		expect(hover.click(at(30, 718))).toBe(false)
	})

	test('a click elsewhere on the opened bar, a later one, or one from the keyboard picks as usual', () => {
		const { state, hover } = setup()
		hover.enter(mouse, bar)
		expect(hover.click(at(200, 718))).toBe(false)
		state.open = false
		hover.settled()
		hover.enter(mouse, bar)
		state.now += toolsHoverClick + 1
		expect(hover.click(at(30, 718))).toBe(false)
		state.open = false
		hover.settled()
		hover.enter(mouse, bar)
		expect(hover.click(at(30, 718, 0))).toBe(false)
	})

	test('tools opened by a click, not by hover, take every click', () => {
		const { state, hover } = setup()
		state.open = true
		hover.settled()
		hover.enter(mouse, bar)
		expect(hover.click(at(30, 718))).toBe(false)
	})

	test('the editor gives hover the collapsed bar\'s place and stops the click it claims before a tool gets it', async () => {
		const source = (await Bun.file(new URL('./Drawing.svelte', import.meta.url)).text()).replace(/\r\n/g, '\n')
		expect(source).toContain('const enter = (e: PointerEvent) => toolsHover.enter(e, toolsOpen ? null : el.getBoundingClientRect())')
		expect(source).toMatch(/const click = \(e: MouseEvent\) => \{\n\t\t\tif \(!toolsHover\.click\(e\)\) return\n\t\t\te\.stopPropagation\(\)/)
		expect(source).toContain("el.addEventListener('click', click, true)")
	})
})
