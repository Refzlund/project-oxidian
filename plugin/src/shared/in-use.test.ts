import { afterEach, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { handClock } from '../testing/hand-clock'
import { InUse, watchUse } from './in-use'

const windows: Window[] = []
afterEach(async () => {
	for (const win of windows.splice(0)) await win.happyDOM.close()
})

/** A window with a page in it. */
function page(html = '') {
	const window = new Window()
	windows.push(window)
	const win = window as unknown as globalThis.Window
	win.document.body.innerHTML = html
	const at = (selector: string) => win.document.querySelector<HTMLElement>(selector)!
	return {
		win,
		at,
		fire: (type: string, init: object = {}, target: EventTarget = win.document.body) =>
			target.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }) as unknown as Event, init))
	}
}

/** A window that is watched. */
function watched(html = '') {
	const clock = handClock()
	const use = new InUse(clock.now)
	const shown = page(html)
	return { clock, use, ...shown, stop: use.watch(shown.win) }
}

test('typing, drawing, scrolling and moving the pointer count, also where an editor keeps them to itself', () => {
	const { clock, use, at, fire } = watched('<div class="oxidian-drawing"><canvas></canvas></div>')
	expect(use.quietFor).toBe(0)
	for (const type of ['keydown', 'input', 'pointerdown', 'pointerup', 'pointermove', 'wheel'])
		at('.oxidian-drawing').addEventListener(type, (event) => event.stopImmediatePropagation(), { capture: true })
	for (const [i, type] of ['keydown', 'input', 'pointerdown', 'pointerup', 'wheel', 'pointermove'].entries()) {
		clock.advance(1000)
		expect([type, use.quietFor]).toEqual([type, 1000])
		fire(type, { screenX: i, screenY: 0 }, at('canvas'))
		expect([type, use.quietFor]).toEqual([type, 0])
	}
})

test("a pointer that lies still doesn't count, though the page changes under it", () => {
	const { clock, use, fire } = watched()
	fire('pointermove', { screenX: 5, screenY: 5 })
	clock.advance(1000)
	fire('pointermove', { screenX: 5, screenY: 5 })
	expect(use.quietFor).toBe(1000)
	fire('pointermove', { screenX: 5, screenY: 6 })
	expect(use.quietFor).toBe(0)
})

test('Obsidian coming to the front counts; a field that is given the focus by the page does not', () => {
	const { clock, use, win, at, fire } = watched('<input>')
	clock.advance(1000)
	at('input').focus()
	expect(use.quietFor).toBe(1000)
	fire('focus', {}, win)
	expect(use.quietFor).toBe(0)
	clock.advance(1000)
	fire('visibilitychange', {}, win.document)
	expect(use.quietFor).toBe(0)
})

for (const [what, html, open] of [
	['a note', '<div class="cm-content" contenteditable="true">Words</div>', false],
	['a dialog', '<div class="modal-container"><div class="modal"></div></div>', true],
	['a menu', '<div class="menu"></div>', true],
	['a list of suggestions', '<div class="suggestion-container"></div>', true],
	["the calendar's event", '<div class="oxc-popover" role="dialog"></div>', true],
	['a formula being written', '<div class="oxidian-maths oxidian-maths-popover"></div>', true],
	['scrolling by itself', '<div class="oxidian-autoscroll"></div>', true],
	['a dialog that is kept, but not shown', '<div role="dialog" style="display: none"></div>', false]
] as const)
	test(`${open ? 'open' : 'nothing open'}: ${what}`, () => {
		expect(watched(html).use.openNow()).toBe(open)
	})

for (const [what, html, open] of [
	['a cell with something typed in it', '<div class="oxidian-sheet"><div class="cm-content" contenteditable="true">=1+</div></div>', true],
	['a cell with nothing in it', '<div class="oxidian-sheet"><div class="cm-content" contenteditable="true"></div></div>', false],
	['a filled field of the calendar', '<div class="oxc-toolbar"><input type="text" value="Gym"></div>', true],
	['a search', '<div class="oxidian-comments"><input type="search" value="gym"></div>', false],
	['a search of a drawing', '<div class="oxidian-drawing-find" role="search"><input type="text" value="gym"></div>', false],
	['an empty field', '<div class="oxc-toolbar"><input type="text"></div>', false],
	['a switch', '<div class="oxidian-sheet"><input type="checkbox"></div>', false],
	['a drawing', '<div class="oxidian-drawing" tabindex="0">Words in it</div>', false],
	['a note', '<div class="workspace-leaf"><div class="cm-content" contenteditable="true">Words</div></div>', false]
] as const)
	test(`the focus in ${what}: ${open ? 'half filled in' : 'nothing half done'}`, () => {
		const { use, win, at } = watched(html)
		// (The body's classes say how the whole window looks.)
		win.document.body.className = 'oxidian-hides-status-bar'
		const field = at('[contenteditable], input, [tabindex]')
		if (!field.hasAttribute('tabindex')) field.tabIndex = 0
		field.focus()
		expect(win.document.activeElement).toBe(field)
		expect(use.openNow()).toBe(open)
	})

test('a video or a sound counts while it plays', () => {
	const { use, at } = watched('<video></video>')
	const video = at('video')
	let paused = true
	Object.defineProperty(video, 'paused', { get: () => paused })
	expect(use.openNow()).toBe(false)
	paused = false
	expect(use.openNow()).toBe(true)
})

test('a web page counts while its window is in front and it has the focus; the whole screen always does', () => {
	const { use, win, at } = watched('<div id="frame"></div>')
	let front = true
	const { document } = win
	document.hasFocus = () => front
	// (A stand-in: a frame of the test page's would load.)
	Object.defineProperty(at('#frame'), 'tagName', { value: 'IFRAME' })
	Object.defineProperty(document, 'activeElement', { configurable: true, value: at('#frame') })
	expect(use.openNow()).toBe(true)
	front = false
	expect(use.openNow()).toBe(false)
	Object.defineProperty(document, 'fullscreenElement', { value: at('#frame') })
	expect(use.openNow()).toBe(true)
})

test('what is open or done in a second window counts as much, until that window is closed', () => {
	const { clock, use } = watched()
	const second = page('<div class="menu"></div>')
	const stop = use.watch(second.win)
	expect(use.openNow()).toBe(true)
	clock.advance(1000)
	second.fire('keydown')
	expect(use.quietFor).toBe(0)

	stop()
	expect(use.openNow()).toBe(false)
	clock.advance(1000)
	second.fire('keydown')
	expect(use.quietFor).toBe(1000)
})

test('the computer slept: whoever woke it is there, though they have done nothing in Obsidian yet, whoever asks first', () => {
	const { clock, use } = watched()
	for (let i = 0; i < 60; i++) {
		clock.advance(60_000)
		use.tick()
	}
	expect(use.quietFor).toBe(60 * 60_000)
	clock.advance(8 * 60 * 60_000)
	expect(use.quietFor).toBe(0)
	clock.advance(8 * 60 * 60_000)
	use.tick()
	clock.advance(4 * 60_000)
	expect(use.quietFor).toBe(4 * 60_000)
})

test('every window of Obsidian is watched while the plugin runs: the first, those open already, and those opened later', () => {
	const [first, popped, later] = [page(), page(), page()]
	const on: Record<string, (item: unknown, win: globalThis.Window) => void> = {}
	const ends: (() => void)[] = []
	const workspace = {
		on: (name: string, run: (item: unknown, win: globalThis.Window) => void) => void (on[name] = run),
		onLayoutReady: (run: () => void) => run(),
		iterateAllLeaves: (each: (leaf: unknown) => void) => each({ view: { containerEl: { ownerDocument: { defaultView: popped.win } } } })
	}
	const before = (globalThis as { window?: unknown }).window
	;(globalThis as { window?: unknown }).window = first.win
	const clock = handClock()
	const ticks: { run: () => void; ms: number }[] = []
	first.win.setInterval = ((run: () => void, ms: number) => ticks.push({ run, ms })) as never
	const heard = (shown: ReturnType<typeof page>) => {
		clock.advance(1000)
		shown.fire('keydown')
		return use.quietFor === 0
	}
	const use = watchUse({ app: { workspace }, registerEvent() {}, registerInterval() {}, register: (end: () => void) => void ends.push(end) } as never, clock.now)
	;(globalThis as { window?: unknown }).window = before

	// (Awake all the while, though nobody asked: the hour isn't begun anew by the first question.)
	expect(ticks.map(({ ms }) => ms)).toEqual([60_000])
	for (let i = 0; i < 60; i++) {
		clock.advance(60_000)
		ticks[0].run()
	}
	expect(use.quietFor).toBe(60 * 60_000)

	expect([first, popped, later].map(heard)).toEqual([true, true, false])
	on['window-open'](null, later.win)
	expect(heard(later)).toBe(true)
	on['window-close'](null, later.win)
	expect(heard(later)).toBe(false)
	for (const end of ends) end()
	expect([first, popped].map(heard)).toEqual([false, false])
})

test("Oxidian's own names for what can be open are the ones its code uses", async () => {
	const src = `${import.meta.dir}/..`
	expect(await Bun.file(`${src}/features/maths-editor/floating-field.ts`).text()).toContain("'oxidian-maths-popover'")
	expect(await Bun.file(`${src}/features/auto-scroll/controller.ts`).text()).toContain("className = 'oxidian-autoscroll'")
})
