import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { longPressDelay, longPressMenu, type LongPressOptions } from './long-press'

// (Its own window's: another test file may have put its DOM's `Event` in place of bun's, and not its `EventTarget`.)
const { Event, EventTarget } = new Window() as unknown as typeof globalThis

class FakeMouseEvent extends Event {
	clientX: number
	clientY: number
	constructor(type: string, init: EventInit & { clientX?: number; clientY?: number }) {
		super(type, init)
		this.clientX = init.clientX ?? 0
		this.clientY = init.clientY ?? 0
	}
}

/** An element and window with a hand-driven clock and timers. */
function setup(options?: LongPressOptions) {
	let clock = 0
	const timers = new Map<number, { at: number; fn: () => void }>()
	let next = 1
	const win = Object.assign(new EventTarget(), {
		performance: { now: () => clock },
		setTimeout: (fn: () => void, ms: number) => (timers.set(next, { at: clock + ms, fn }), next++),
		clearTimeout: (id: number) => void timers.delete(id),
		MouseEvent: FakeMouseEvent
	})
	const el = Object.assign(new EventTarget(), { ownerDocument: { defaultView: win }, contains: (n: unknown) => n === el })
	const menus: { x: number; y: number }[] = []
	const clicks: number[] = []
	const cleanup = longPressMenu(options)(el as unknown as Element)
	// What the page does with them (the editor's own handlers, after the long-press's).
	el.addEventListener('contextmenu', (e) => menus.push({ x: (e as FakeMouseEvent).clientX, y: (e as FakeMouseEvent).clientY }))
	el.addEventListener('click', () => clicks.push(clock))
	const advance = (ms: number) => {
		clock += ms
		for (const [id, t] of [...timers]) {
			if (t.at <= clock) {
				timers.delete(id)
				t.fn()
			}
		}
	}
	const pointer = (type: string, init: { id?: number; kind?: string; x?: number; y?: number; buttons?: number } = {}, target: EventTarget = el) => {
		const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
			pointerId: init.id ?? 1,
			pointerType: init.kind ?? 'touch',
			clientX: init.x ?? 10,
			clientY: init.y ?? 10,
			buttons: init.buttons ?? 1
		})
		target.dispatchEvent(e)
	}
	const systemMenu = () => el.dispatchEvent(new FakeMouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 1, clientY: 1 }))
	const click = () => el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }))
	return { win, el, menus, clicks, advance, pointer, systemMenu, click, cleanup }
}

describe('long-press menu', () => {
	test('a finger held still opens the menu where it is, once; the lift is not a click', () => {
		const s = setup()
		s.pointer('pointerdown', { x: 40, y: 50 })
		s.advance(longPressDelay - 1)
		expect(s.menus).toEqual([])
		s.advance(1)
		expect(s.menus).toEqual([{ x: 40, y: 50 }])
		s.pointer('pointerup', { x: 40, y: 50 })
		s.click()
		expect(s.clicks).toEqual([])
		// A later tap is a click again.
		s.advance(2000)
		s.pointer('pointerdown')
		s.pointer('pointerup')
		s.click()
		expect(s.clicks.length).toBe(1)
	})

	test('moving, lifting early or a second pointer cancels it', () => {
		const s = setup()
		s.pointer('pointerdown', { x: 10 })
		s.pointer('pointermove', { x: 25 })
		s.advance(1000)
		s.pointer('pointerup')
		s.pointer('pointerdown')
		s.advance(200)
		s.pointer('pointerup')
		s.advance(1000)
		s.pointer('pointerdown', { id: 1 })
		s.pointer('pointerdown', { id: 2 })
		s.advance(1000)
		expect(s.menus).toEqual([])
	})

	test('a pen drawing or landing cancels a resting palm', () => {
		const s = setup()
		s.pointer('pointerdown', { id: 1 })
		s.pointer('pointermove', { id: 9, kind: 'pen', buttons: 1 })
		s.advance(1000)
		expect(s.menus).toEqual([])
		// A pen only hovering doesn't.
		s.pointer('pointerup', { id: 1 })
		s.pointer('pointerdown', { id: 1 })
		s.pointer('pointermove', { id: 9, kind: 'pen', buttons: 0 })
		s.advance(longPressDelay)
		expect(s.menus.length).toBe(1)
	})

	test('only pointers it accepts', () => {
		const s = setup({ accepts: (e) => e.pointerType === 'pen' })
		s.pointer('pointerdown', { kind: 'touch' })
		s.advance(1000)
		s.pointer('pointerup')
		expect(s.menus).toEqual([])
		s.pointer('pointerdown', { kind: 'pen', id: 3 })
		s.advance(longPressDelay)
		expect(s.menus.length).toBe(1)
	})

	test('onStart runs before the menu', () => {
		const order: string[] = []
		const s = setup({ onStart: () => order.push('start') })
		s.el.addEventListener('contextmenu', () => order.push('menu'))
		s.pointer('pointerdown')
		s.advance(longPressDelay)
		expect(order).toEqual(['start', 'menu'])
	})

	test("the system's menu: first wins, later ones (held, or on release) are dropped", () => {
		const s = setup()
		// Android: the system's comes first; ours doesn't follow.
		s.pointer('pointerdown')
		s.advance(400)
		s.systemMenu()
		s.advance(1000)
		expect(s.menus.length).toBe(1)
		s.pointer('pointerup')
		// Ours first; the system's while held (however long) and on release are dropped.
		s.advance(5000)
		s.pointer('pointerdown', { id: 4 })
		s.advance(longPressDelay)
		s.systemMenu()
		s.advance(3000)
		s.pointer('pointerup', { id: 4 }, s.win)
		s.systemMenu()
		expect(s.menus.length).toBe(2)
		// Long after, a right-click is a right-click.
		s.advance(2000)
		s.systemMenu()
		expect(s.menus.length).toBe(3)
	})

	test('cleanup stops it', () => {
		const s = setup()
		s.cleanup()
		s.pointer('pointerdown')
		s.advance(1000)
		expect(s.menus).toEqual([])
	})
})
