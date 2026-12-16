import { afterEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { AutoScroll } from './controller'
import { cursorFor, deadZone, handlesMiddleClickItself, holdDelay, scrollTargetFrom, speed } from './scroll'
import { registerScrollSurface } from './surfaces'

/** A note in an editor: `.cm-scroller` scrolls up and down, a code block in it scrolls sideways. */
function setup({ tall = true, enabled = true } = {}) {
	const window = new Window()
	const doc = window.document as unknown as Document
	doc.body.innerHTML = `
		<div class="workspace-tab-header">Tab</div>
		<div class="cm-editor"><div class="cm-scroller" style="overflow-y: auto"><div class="cm-content">
			<div class="cm-line" id="line">Text <span class="oxidian-picture"><img id="picture"></span><span class="cm-hmd-internal-link" id="link">Link</span></div>
			<pre id="code" style="overflow-x: auto"><code id="code-text">wide</code></pre>
		</div></div></div>
		<div id="plain">Nothing to scroll</div>`
	const scroller = doc.querySelector<HTMLElement>('.cm-scroller')!
	size(scroller, { clientHeight: 500, scrollHeight: tall ? 5000 : 500, clientWidth: 800, scrollWidth: 800 })
	size(doc.getElementById('code')!, { clientHeight: 50, scrollHeight: 50, clientWidth: 300, scrollWidth: 900 })
	const win = window as unknown as globalThis.Window
	// happy-dom's animation frames are immediates, which under Bun starve the timers the tests wait on.
	const timers = new Set<ReturnType<typeof setTimeout>>()
	Object.assign(win, {
		requestAnimationFrame: (cb: FrameRequestCallback) => {
			const id = setTimeout(() => {
				timers.delete(id)
				cb(performance.now())
			}, 16)
			timers.add(id)
			return id
		},
		cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => {
			clearTimeout(id)
			timers.delete(id)
		}
	})
	let on = enabled
	const autoScroll = new AutoScroll(() => on)
	const detach = autoScroll.attach(win)
	/** What reached Obsidian's own listeners (on the document, after the window's capture phase). */
	const reached: string[] = []
	for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'auxclick', 'click', 'contextmenu']) {
		doc.addEventListener(type, (e) => reached.push(`${type}:${(e as MouseEvent).button}`))
	}
	const el = (id: string) => doc.getElementById(id)!
	return { window, win, doc, scroller, autoScroll, detach, reached, el, setEnabled: (v: boolean) => (on = v) }
}

function size(el: Element, sizes: Record<string, number>) {
	for (const [key, value] of Object.entries(sizes)) Object.defineProperty(el, key, { configurable: true, value })
}

type Ctx = ReturnType<typeof setup>

function mouse(ctx: Ctx, type: string, target: Element, init: MouseEventInit & { pointerType?: string } = {}) {
	const W = ctx.window as unknown as typeof globalThis
	const Ctor = type.startsWith('pointer') ? W.PointerEvent : W.MouseEvent
	const event = new Ctor(type, { bubbles: true, cancelable: true, pointerType: 'mouse', clientX: 100, clientY: 100, ...init } as PointerEventInit)
	target.dispatchEvent(event)
	return event
}

/** A full press: pointerdown + mousedown, as Chromium sends them. */
function press(ctx: Ctx, target: Element, button = 1, at = { clientX: 100, clientY: 100 }) {
	mouse(ctx, 'pointerdown', target, { button, buttons: 1 << [0, 2, 1][button]!, ...at })
	return mouse(ctx, 'mousedown', target, { button, buttons: 1 << [0, 2, 1][button]!, ...at })
}

function release(ctx: Ctx, target: Element, button = 1, at = { clientX: 100, clientY: 100 }) {
	mouse(ctx, 'pointerup', target, { button, ...at })
	mouse(ctx, 'mouseup', target, { button, ...at })
	mouse(ctx, button === 1 ? 'auxclick' : button === 2 ? 'contextmenu' : 'click', target, { button, ...at })
}

function move(ctx: Ctx, clientX: number, clientY: number, buttons = 4) {
	mouse(ctx, 'pointermove', ctx.doc.body, { clientX, clientY, buttons })
	mouse(ctx, 'mousemove', ctx.doc.body, { clientX, clientY, buttons })
}

const frames = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let current: Ctx | null = null
afterEach(() => {
	current?.detach()
	current?.window.close()
	current = null
})
const make = (options?: Parameters<typeof setup>[0]) => (current = setup(options))

describe('speed', () => {
	test('nothing inside the dead zone, faster further out, in the pointer direction', () => {
		expect(speed(0)).toBe(0)
		expect(speed(deadZone)).toBe(0)
		expect(speed(-deadZone)).toBe(0)
		expect(speed(deadZone + 10)).toBeGreaterThan(0)
		expect(speed(-(deadZone + 10))).toBe(-speed(deadZone + 10))
		expect(speed(200)).toBeGreaterThan(speed(100))
		expect(speed(100_000)).toBe(8000)
	})
})

describe('cursorFor', () => {
	test('shows the direction once outside the dead zone, and the axes inside it', () => {
		expect(cursorFor(0, 0, { x: false, y: true })).toBe('ns-resize')
		expect(cursorFor(0, 0, { x: true, y: true })).toBe('all-scroll')
		expect(cursorFor(0, 50, { x: false, y: true })).toBe('s-resize')
		expect(cursorFor(-50, -50, { x: true, y: true })).toBe('nw-resize')
		// Sideways movement is ignored where only up and down scrolls.
		expect(cursorFor(50, -50, { x: false, y: true })).toBe('n-resize')
	})
})

describe('what a middle press acts on', () => {
	test('links, tabs and files keep their own middle click', () => {
		const ctx = make()
		expect(handlesMiddleClickItself(ctx.el('link'))).toBe(true)
		expect(handlesMiddleClickItself(ctx.doc.querySelector('.workspace-tab-header')!)).toBe(true)
		expect(handlesMiddleClickItself(ctx.el('line'))).toBe(false)
	})

	test('picks the nearest scroller for each axis', () => {
		const ctx = make()
		// toBe, not toEqual: comparing DOM elements deeply never ends.
		const inLine = scrollTargetFrom(ctx.el('line'))!
		expect(inLine.x).toBeNull()
		expect(inLine.y).toBe(ctx.scroller)
		const inCode = scrollTargetFrom(ctx.el('code-text'))!
		expect(inCode.x).toBe(ctx.el('code'))
		expect(inCode.y).toBe(ctx.scroller)
		expect(scrollTargetFrom(ctx.el('plain'))).toBeNull()
	})
})

describe('auto-scroll', () => {
	test('a middle press in the editor never reaches it, and shows the origin mark', () => {
		const ctx = make()
		const down = press(ctx, ctx.el('line'))
		expect(down.defaultPrevented).toBe(true)
		expect(ctx.reached).toEqual([])
		expect(ctx.autoScroll.phase).toBe('press')
		expect(ctx.doc.querySelector('.oxidian-autoscroll .oxidian-autoscroll-origin')).not.toBeNull()
	})

	test('press and release without moving: stays on; the next middle click turns it off', () => {
		const ctx = make()
		press(ctx, ctx.el('line'))
		move(ctx, 103, 104)
		release(ctx, ctx.el('line'))
		expect(ctx.autoScroll.phase).toBe('sticky')
		expect(ctx.reached).toEqual([])

		const overlay = ctx.doc.querySelector('.oxidian-autoscroll')!
		press(ctx, overlay)
		release(ctx, overlay)
		expect(ctx.autoScroll.phase).toBeNull()
		expect(ctx.doc.querySelector('.oxidian-autoscroll')).toBeNull()
		expect(ctx.reached).toEqual([])
	})

	test('a left or right click ends it, and does nothing else', () => {
		for (const button of [0, 2]) {
			const ctx = make()
			press(ctx, ctx.el('line'))
			release(ctx, ctx.el('line'))
			const overlay = ctx.doc.querySelector('.oxidian-autoscroll')!
			press(ctx, overlay, button)
			release(ctx, overlay, button)
			expect(ctx.autoScroll.phase).toBeNull()
			expect(ctx.reached).toEqual([])
			ctx.detach()
		}
	})

	test('hold and move: scrolls while held, stops on release', async () => {
		const ctx = make()
		press(ctx, ctx.el('line'))
		move(ctx, 100, 300)
		expect(ctx.autoScroll.phase).toBe('drag')
		expect((ctx.doc.querySelector('.oxidian-autoscroll') as HTMLElement).style.cursor).toBe('s-resize')
		await frames(120)
		const scrolled = ctx.scroller.scrollTop
		expect(scrolled).toBeGreaterThan(0)
		release(ctx, ctx.doc.querySelector('.oxidian-autoscroll')!, 1, { clientX: 100, clientY: 300 })
		expect(ctx.autoScroll.phase).toBeNull()
		await frames(60)
		expect(ctx.scroller.scrollTop).toBe(scrolled)
		expect(ctx.reached).toEqual([])
	})

	test('scrolls up when the pointer is above the origin', async () => {
		const ctx = make()
		ctx.scroller.scrollTop = 2000
		press(ctx, ctx.el('line'))
		release(ctx, ctx.el('line'))
		move(ctx, 100, 0, 0)
		await frames(120)
		expect(ctx.scroller.scrollTop).toBeLessThan(2000)
	})

	test('Escape ends it without reaching Obsidian; the wheel ends it too', () => {
		const ctx = make()
		const W = ctx.window as unknown as typeof globalThis
		press(ctx, ctx.el('line'))
		release(ctx, ctx.el('line'))
		const key = new W.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		ctx.doc.body.dispatchEvent(key)
		expect(key.defaultPrevented).toBe(true)
		expect(ctx.autoScroll.phase).toBeNull()

		press(ctx, ctx.el('line'))
		release(ctx, ctx.el('line'))
		ctx.doc.body.dispatchEvent(new W.WheelEvent('wheel', { bubbles: true, deltaY: 100 }))
		expect(ctx.autoScroll.phase).toBeNull()
	})

	test('a left press while holding the middle button ends it; neither release reaches Obsidian', () => {
		const ctx = make()
		press(ctx, ctx.el('line'))
		move(ctx, 100, 300)
		mouse(ctx, 'mousedown', ctx.doc.querySelector('.oxidian-autoscroll')!, { button: 0, buttons: 5 })
		expect(ctx.autoScroll.phase).toBeNull()
		release(ctx, ctx.el('line'), 0)
		release(ctx, ctx.el('line'), 1)
		expect(ctx.reached).toEqual([])
		// Later clicks work again.
		press(ctx, ctx.el('plain'), 0)
		release(ctx, ctx.el('plain'), 0)
		expect(ctx.reached).toEqual(['pointerdown:0', 'mousedown:0', 'pointerup:0', 'mouseup:0', 'click:0'])
	})

	test('a missed release while held (outside the window) still ends a drag', () => {
		const ctx = make()
		press(ctx, ctx.el('line'))
		move(ctx, 100, 300)
		move(ctx, 100, 310, 0)
		expect(ctx.autoScroll.phase).toBeNull()
	})

	test('a middle click on a link or tab is left to Obsidian', () => {
		const ctx = make()
		for (const target of [ctx.el('link'), ctx.el('picture'), ctx.doc.querySelector('.workspace-tab-header')!]) {
			ctx.reached.length = 0
			const down = press(ctx, target)
			release(ctx, target)
			expect(down.defaultPrevented).toBe(false)
			expect(ctx.reached).toEqual(['pointerdown:1', 'mousedown:1', 'pointerup:1', 'mouseup:1', 'auxclick:1'])
			expect(ctx.autoScroll.phase).toBeNull()
		}
	})

	test('a short note: the editor still never sees the middle press, but nothing starts', () => {
		const ctx = make({ tall: false })
		press(ctx, ctx.el('line'))
		release(ctx, ctx.el('line'))
		expect(ctx.reached).toEqual([])
		expect(ctx.autoScroll.phase).toBeNull()
		expect(ctx.doc.querySelector('.oxidian-autoscroll')).toBeNull()
	})

	test('outside the editor with nothing to scroll, the middle click is left alone', () => {
		const ctx = make()
		press(ctx, ctx.el('plain'))
		release(ctx, ctx.el('plain'))
		expect(ctx.reached).toEqual(['pointerdown:1', 'mousedown:1', 'pointerup:1', 'mouseup:1', 'auxclick:1'])
	})

	test('left clicks are never touched', () => {
		const ctx = make()
		press(ctx, ctx.el('line'), 0)
		release(ctx, ctx.el('line'), 0)
		expect(ctx.reached).toEqual(['pointerdown:0', 'mousedown:0', 'pointerup:0', 'mouseup:0', 'click:0'])
	})

	test('turned off: the middle button works as before', () => {
		const ctx = make({ enabled: false })
		press(ctx, ctx.el('line'))
		release(ctx, ctx.el('line'))
		expect(ctx.reached).toEqual(['pointerdown:1', 'mousedown:1', 'pointerup:1', 'mouseup:1', 'auxclick:1'])
		expect(ctx.autoScroll.phase).toBeNull()
	})

	test('detaching ends a running auto-scroll and stops listening', () => {
		const ctx = make()
		press(ctx, ctx.el('line'))
		release(ctx, ctx.el('line'))
		ctx.detach()
		expect(ctx.autoScroll.phase).toBeNull()
		expect(ctx.doc.querySelector('.oxidian-autoscroll')).toBeNull()
		ctx.reached.length = 0
		press(ctx, ctx.el('line'))
		expect(ctx.reached).toEqual(['pointerdown:1', 'mousedown:1'])
	})
})

describe('a surface that scrolls by a camera (a PDF’s pages)', () => {
	/** A surface around some text, a button of its own and a drawing canvas, recording how far it was scrolled. */
	function surfaceSetup(options?: Parameters<typeof setup>[0]) {
		const ctx = make(options)
		const el = ctx.doc.createElement('div')
		el.innerHTML = `<span id="words">Words</span><button id="own-button">B</button><svg class="oxidian-drawing-canvas" id="canvas"></svg>`
		ctx.doc.body.append(el)
		const scrolled = { x: 0, y: 0 }
		const off = registerScrollSurface(el, {
			takes: (e) => !e.altKey && !(e.target as Element).closest('button'),
			axes: () => ({ x: false, y: true }),
			scrollBy: (dx, dy) => {
				scrolled.x += dx
				scrolled.y += dy
			}
		})
		return { ...ctx, surface: el, scrolled, off }
	}

	test('a drag pans it from the press, over text or the canvas, and nothing under it hears the press', () => {
		for (const id of ['words', 'canvas']) {
			const ctx = surfaceSetup()
			const down = press(ctx, ctx.el(id))
			expect(down.defaultPrevented).toBe(true)
			expect(ctx.autoScroll.phase).toBe('wait')
			move(ctx, 102, 102)
			expect(ctx.scrolled).toEqual({ x: 0, y: 0 })
			move(ctx, 110, 160)
			expect(ctx.autoScroll.phase).toBe('pan')
			// The pages follow the pointer: dragged 60 px down, they show 60 px further up; none of it is lost.
			expect(ctx.scrolled).toEqual({ x: -10, y: -60 })
			expect((ctx.doc.querySelector('.oxidian-autoscroll') as HTMLElement).style.cursor).toBe('grabbing')
			expect(ctx.doc.querySelector('.oxidian-autoscroll-origin')).toBeNull()
			release(ctx, ctx.doc.querySelector('.oxidian-autoscroll')!, 1, { clientX: 110, clientY: 160 })
			expect(ctx.autoScroll.phase).toBeNull()
			expect(ctx.doc.querySelector('.oxidian-autoscroll')).toBeNull()
			expect(ctx.reached).toEqual([])
			ctx.off()
			ctx.detach()
		}
	})

	test('a click turns auto-scroll on, with the mark, until the next click', async () => {
		const ctx = surfaceSetup()
		press(ctx, ctx.el('words'))
		release(ctx, ctx.el('words'))
		expect(ctx.autoScroll.phase).toBe('sticky')
		expect(ctx.doc.querySelector('.oxidian-autoscroll .oxidian-autoscroll-origin')).not.toBeNull()
		move(ctx, 100, 300, 0)
		await frames(120)
		expect(ctx.scrolled.y).toBeGreaterThan(0)
		// (Up and down only: the surface said nothing scrolls sideways.)
		expect(ctx.scrolled.x).toBe(0)
		const overlay = ctx.doc.querySelector('.oxidian-autoscroll')!
		press(ctx, overlay)
		release(ctx, overlay)
		expect(ctx.autoScroll.phase).toBeNull()
		expect(ctx.reached).toEqual([])
	})

	test('a press held still auto-scrolls while it is held', async () => {
		const ctx = surfaceSetup()
		press(ctx, ctx.el('words'))
		await frames(holdDelay + 40)
		expect(ctx.autoScroll.phase).toBe('press')
		expect(ctx.doc.querySelector('.oxidian-autoscroll-origin')).not.toBeNull()
		move(ctx, 100, 300)
		expect(ctx.autoScroll.phase).toBe('drag')
		await frames(120)
		const scrolled = ctx.scrolled.y
		expect(scrolled).toBeGreaterThan(0)
		release(ctx, ctx.doc.querySelector('.oxidian-autoscroll')!, 1, { clientX: 100, clientY: 300 })
		expect(ctx.autoScroll.phase).toBeNull()
		await frames(60)
		expect(ctx.scrolled.y).toBe(scrolled)
	})

	test('auto-scroll turned off: a drag still pans, a click or a hold does nothing', async () => {
		const ctx = surfaceSetup({ enabled: false })
		press(ctx, ctx.el('words'))
		move(ctx, 100, 150)
		expect(ctx.scrolled.y).toBe(-50)
		release(ctx, ctx.doc.querySelector('.oxidian-autoscroll')!, 1, { clientX: 100, clientY: 150 })

		press(ctx, ctx.el('words'))
		await frames(holdDelay + 40)
		expect(ctx.autoScroll.phase).toBe('wait')
		release(ctx, ctx.el('words'))
		expect(ctx.autoScroll.phase).toBeNull()
		expect(ctx.doc.querySelector('.oxidian-autoscroll')).toBeNull()
		expect(ctx.reached).toEqual([])
	})

	test('what the surface leaves (its own buttons, Alt for the canvas’s zoom) is left alone', () => {
		const ctx = surfaceSetup()
		press(ctx, ctx.el('own-button'))
		release(ctx, ctx.el('own-button'))
		mouse(ctx, 'pointerdown', ctx.el('canvas'), { button: 1, buttons: 4, altKey: true })
		mouse(ctx, 'mousedown', ctx.el('canvas'), { button: 1, buttons: 4, altKey: true })
		expect(ctx.autoScroll.phase).toBeNull()
		expect(ctx.reached).toEqual(['pointerdown:1', 'mousedown:1', 'pointerup:1', 'mouseup:1', 'auxclick:1', 'pointerdown:1', 'mousedown:1'])
	})

	test('taken back, it is an element like any other again', () => {
		const ctx = surfaceSetup()
		ctx.off()
		press(ctx, ctx.el('canvas'))
		release(ctx, ctx.el('canvas'))
		expect(ctx.autoScroll.phase).toBeNull()
		expect(ctx.reached).toEqual(['pointerdown:1', 'mousedown:1', 'pointerup:1', 'mouseup:1', 'auxclick:1'])
	})
})
