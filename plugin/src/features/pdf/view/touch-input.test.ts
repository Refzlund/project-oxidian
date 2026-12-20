import { describe, expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import type { DrawingCamera } from '../../drawings/session.svelte'
import { PenWatch } from './pen-watch'
import { flingRest, flingTime, motionWindow } from './touch-gestures'
import { Fling, TouchInput } from './touch-input'

/*
	A phone reader's view (`touch-input.ts`): a fling, run frame by frame; then the gestures as the view hears them,
	driven with a finger's events in a page without the editor.
*/

const view = doc.defaultView as unknown as typeof globalThis

/** A window whose frames run when the test says (`frame`), each 16 ms after the last. */
function frames() {
	let queued: ((at: number) => void) | null = null
	let now = 0
	const win = {
		requestAnimationFrame: (fn: (at: number) => void) => ((queued = fn), 1),
		cancelAnimationFrame: () => (queued = null)
	} as unknown as Window
	return {
		win,
		/** Runs the frame asked for, if any; whether there was one. */
		frame: () => {
			const fn = queued
			queued = null
			now += 16
			fn?.(now)
			return !!fn
		}
	}
}

describe('a fling', () => {
	test('carries the pages the way the finger went, slowing, about speed × its time constant in all', () => {
		const { win, frame } = frames()
		const moves: [number, number][] = []
		const fling = new Fling(
			() => win,
			(dx, dy) => (moves.push([dx, dy]), { x: false, y: false })
		)
		fling.start({ x: 0, y: -2 })
		expect(fling.running).toBe(true)
		while (frame());
		expect(fling.running).toBe(false)
		const travelled = moves.reduce((sum, [, dy]) => sum + dy, 0)
		// (Short only by what was left when it came to rest.)
		expect(Math.abs(travelled + 2 * flingTime)).toBeLessThan(flingRest * flingTime + 0.5)
		expect(Math.abs(moves[0][1])).toBeGreaterThan(Math.abs(moves.at(-1)![1]))
	})

	test('an edge reached stops it that way only', () => {
		const { win, frame } = frames()
		const moves: [number, number][] = []
		const fling = new Fling(
			() => win,
			(dx, dy) => (moves.push([dx, dy]), { x: true, y: false })
		)
		fling.start({ x: 1, y: 1 })
		frame()
		frame()
		expect(moves[0][0]).toBeGreaterThan(0)
		expect(moves[1][0]).toBe(0)
		expect(moves[1][1]).toBeGreaterThan(0)
		fling.stop()
	})

	test('a slow release doesn’t fling; stopping one ends it', () => {
		const { win, frame } = frames()
		const fling = new Fling(
			() => win,
			() => ({ x: false, y: false })
		)
		fling.start({ x: 0, y: 0.05 })
		expect(fling.running).toBe(false)
		fling.start({ x: 0, y: 3 })
		fling.stop()
		expect(frame()).toBe(false)
	})
})

/**
 * The view's gestures listening on an editor element, the camera and what moved it recorded. Over the pages (the
 * editor's background) are controls, as the view has them: the toolbar's Undo, and the selection pop-up's swatch.
 */
function setup(options: { tool?: string; taken?: boolean; palmRejection?: boolean } = {}) {
	const el = doc.body.createDiv({ cls: 'oxidian-pdf-editor' })
	const background = el.createDiv({ cls: 'oxidian-drawing-background' })
	const undo = el.createDiv({ cls: 'oxidian-drawing-corner' }).createEl('button', { cls: 'clickable-icon' })
	const swatch = el.createDiv({ cls: 'oxidian-pdf-popup' }).createDiv({ cls: 'oxidian-pdf-popup-colour' })
	/** How many times the editor was told to drop its press (`DrawingSession.cancelPress`). */
	let dropped = 0
	const session = { activeTool: options.tool ?? 'select', cancelPress: () => dropped++ }
	const pens = new PenWatch(() => options.palmRejection ?? true)
	let camera: DrawingCamera = { x: 0, y: 0, zoom: 1 }
	const set: DrawingCamera[] = []
	const carried: [number, number][] = []
	const input = new TouchInput({
		el,
		session: session as never,
		camera: () => camera,
		setCamera: (next) => {
			camera = next
			set.push(next)
		},
		carryBy: (dx, dy) => (carried.push([dx, dy]), { x: false, y: false }),
		viewBox: () => ({ left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800 }) as DOMRect,
		tapTaken: () => options.taken ?? false,
		pens
	})
	const disposers: (() => void)[] = []
	const owner = {
		registerDomEvent: (target: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions) => {
			target.addEventListener(type, fn, opts)
			disposers.push(() => target.removeEventListener(type, fn, opts))
		},
		register: (fn: () => void) => void disposers.push(fn)
	} as unknown as Component
	pens.listen(owner, el)
	input.listen(owner)
	// (The pages' clicks listen on the same element, after: `page-pointer.ts`, which follows links and opens marks.)
	let pagesHeard = 0
	el.addEventListener('click', () => pagesHeard++, { capture: true })
	/** A finger's event on the pages (or on `target`), at a client point and a time. */
	const finger = (type: string, x: number, y: number, t: number, id = 1, pointerType = 'touch', target: Element = background) => {
		const e = new view.PointerEvent(type, { pointerId: id, pointerType, button: 0, bubbles: true, cancelable: true, clientX: x, clientY: y })
		Object.defineProperty(e, 'timeStamp', { value: t })
		target.dispatchEvent(e)
		return e
	}
	/** A tap at a point, `t` ms in, on the pages or on `target`. */
	const tap = (x: number, y: number, t: number, target: Element = background) => {
		finger('pointerdown', x, y, t, 1, 'touch', target)
		finger('pointerup', x, y, t + 60, 1, 'touch', target)
	}
	/** A click on `target` (a finger's), and whether it reached `target`'s own listener. */
	const click = (target: Element) => {
		let reached = false
		const heard = () => (reached = true)
		target.addEventListener('click', heard)
		target.dispatchEvent(new view.PointerEvent('click', { pointerType: 'touch', bubbles: true, cancelable: true }))
		target.removeEventListener('click', heard)
		return reached
	}
	/** A fling going: a finger's quick pan up, let go moving, as the editor reports it. */
	const fling = (t = 0) => {
		finger('pointerdown', 200, 600, t)
		finger('pointermove', 200, 500, t + 30)
		input.panReleased(finger('pointerup', 200, 400, t + 60))
	}
	return {
		el,
		background,
		undo,
		swatch,
		input,
		session,
		dropped: () => dropped,
		pagesHeard: () => pagesHeard,
		click,
		fling,
		camera: () => camera,
		set,
		carried,
		finger,
		tap,
		close: () => {
			input.stop()
			disposers.forEach((fn) => fn())
			el.remove()
		}
	}
}

/** Lets a double-tap's zoom run its frames. */
const zoomed = () => new Promise((resolve) => setTimeout(resolve, 400))

describe('the view’s finger gestures', () => {
	test('a finger’s pan let go while moving flings on (the editor says it was a pan); a mouse’s doesn’t', () => {
		const { input, finger, close } = setup()
		finger('pointerdown', 200, 600, 0)
		finger('pointermove', 200, 500, 30)
		const up = finger('pointerup', 200, 400, 60)
		input.panReleased(up)
		expect(input.fling.running).toBe(true)
		input.stop()

		finger('pointerdown', 200, 600, 100, 2, 'mouse')
		finger('pointermove', 200, 500, 130, 2, 'mouse')
		input.panReleased(finger('pointerup', 200, 400, 160, 2, 'mouse'))
		expect(input.fling.running).toBe(false)
		close()
	})

	test('a finger that stopped before it let go doesn’t fling', () => {
		const { input, finger, close } = setup()
		finger('pointerdown', 200, 600, 0)
		finger('pointermove', 200, 400, 30)
		input.panReleased(finger('pointerup', 200, 400, 300))
		expect(input.fling.running).toBe(false)
		close()
	})

	test('a double-tap with the pointer tool zooms in twice about it, and the next one back out', async () => {
		const { tap, camera, close } = setup()
		tap(100, 200, 0)
		tap(104, 203, 200)
		await zoomed()
		expect(camera().zoom).toBeCloseTo(2)
		// (The world point under the second tap stays under it.)
		expect((104 - camera().x) / camera().zoom).toBeCloseTo(104)
		tap(150, 300, 1000)
		tap(150, 300, 1200)
		await zoomed()
		expect(camera().zoom).toBeCloseTo(1)
		close()
	})

	test('no double-tap zoom: taps too far apart or too slow, on a link, mark or shape, with a drawing tool', async () => {
		const far = setup()
		far.tap(100, 200, 0)
		far.tap(300, 200, 100)
		far.tap(300, 200, 600)
		await zoomed()
		expect(far.set).toEqual([])
		far.close()

		const taken = setup({ taken: true })
		taken.tap(100, 200, 0)
		taken.tap(100, 200, 200)
		await zoomed()
		expect(taken.set).toEqual([])
		taken.close()

		const pen = setup({ tool: 'pen' })
		pen.tap(100, 200, 0)
		pen.tap(100, 200, 200)
		await zoomed()
		expect(pen.set).toEqual([])
		pen.close()
	})

	test('two fingers pinch under a text tool (the editor hears none of its presses); with the pointer tool it’s the editor’s', () => {
		const text = setup({ tool: 'pdf-select-text' })
		text.finger('pointerdown', 100, 300, 0, 1)
		text.finger('pointerdown', 300, 300, 10, 2)
		text.finger('pointermove', 0, 300, 40, 1)
		text.finger('pointermove', 400, 300, 40, 2)
		expect(text.camera().zoom).toBeCloseTo(2)
		text.finger('pointerup', 0, 300, 80, 1)
		text.finger('pointerup', 400, 300, 80, 2)
		text.close()

		const pointer = setup()
		pointer.finger('pointerdown', 100, 300, 0, 1)
		pointer.finger('pointerdown', 300, 300, 10, 2)
		pointer.finger('pointermove', 0, 300, 40, 1)
		pointer.finger('pointermove', 400, 300, 40, 2)
		expect(pointer.set).toEqual([])
		pointer.close()
	})

	test('a press that stops a fling stops it; its tap on the pages does nothing at all, a drag pans on', () => {
		const { input, finger, fling, background, click, dropped, pagesHeard, close } = setup()
		fling()
		expect(input.fling.running).toBe(true)
		finger('pointerdown', 200, 300, 200)
		expect(input.fling.running).toBe(false)
		finger('pointerup', 200, 300, 260)
		// (The editor drops the press before it hears the lift: no shape selected, no link in a text followed.)
		expect(dropped()).toBe(1)
		// (A link or a mark on the pages under it isn't followed.)
		expect(click(background)).toBe(false)
		expect(pagesHeard()).toBe(0)
		// A later click is pressed anew.
		finger('pointerdown', 200, 300, 2000)
		finger('pointerup', 200, 300, 2060)
		expect(click(background)).toBe(true)

		// A drag that stops a fling is a pan: the editor keeps it.
		fling(3000)
		finger('pointerdown', 200, 300, 3200)
		finger('pointermove', 200, 250, 3230)
		finger('pointerup', 200, 250, 3260)
		expect(dropped()).toBe(1)
		close()
	})
})

describe('the controls over the pages keep their own presses', () => {
	test('Undo tapped twice, or two of the pop-up’s swatches, never zoom the pages', async () => {
		const { tap, undo, swatch, set, close } = setup()
		tap(20, 20, 0, undo)
		tap(20, 20, 150, undo)
		tap(60, 300, 1000, swatch)
		tap(60, 300, 1150, swatch)
		await zoomed()
		expect(set).toEqual([])
		close()
	})

	test('a tap on a control while the pages fling stops the fling, and the control still gets its click', () => {
		const { input, fling, finger, undo, click, dropped, close } = setup()
		fling()
		finger('pointerdown', 20, 20, 200, 1, 'touch', undo)
		expect(input.fling.running).toBe(false)
		finger('pointerup', 20, 20, 260, 1, 'touch', undo)
		expect(click(undo)).toBe(true)
		expect(dropped()).toBe(0)
		close()
	})
})

describe('palm rejection', () => {
	test('while a pen is down, two resting fingers under a text tool pinch nothing', () => {
		const { finger, camera, close } = setup({ tool: 'pdf-highlight' })
		finger('pointerdown', 300, 300, 0, 9, 'pen')
		finger('pointerdown', 100, 500, 10, 1)
		finger('pointerdown', 200, 500, 12, 2)
		finger('pointermove', 50, 500, 40, 1)
		finger('pointermove', 250, 500, 40, 2)
		expect(camera().zoom).toBe(1)
		close()
	})

	test('once a pen has been used, a finger’s double-tap zooms nothing; with palm rejection off it does', async () => {
		const on = setup()
		on.finger('pointerdown', 300, 300, 0, 9, 'pen')
		on.finger('pointerup', 300, 300, 50, 9, 'pen')
		on.tap(100, 200, 100)
		on.tap(100, 200, 250)
		await zoomed()
		expect(on.set).toEqual([])
		on.close()

		const off = setup({ palmRejection: false })
		off.finger('pointerdown', 300, 300, 0, 9, 'pen')
		off.finger('pointerup', 300, 300, 50, 9, 'pen')
		off.tap(100, 200, 100)
		off.tap(100, 200, 250)
		await zoomed()
		expect(off.camera().zoom).toBeCloseTo(2)
		off.close()
	})
})

describe('the end of a pinch', () => {
	test('both fingers let go together: no fling the way they spread', () => {
		const { input, finger, close } = setup()
		finger('pointerdown', 150, 400, 0, 1)
		finger('pointerdown', 250, 400, 5, 2)
		for (let i = 1; i <= 6; i++) {
			finger('pointermove', 150 - 15 * i, 400, 5 + 16 * i, 1)
			finger('pointermove', 250 + 15 * i, 400, 5 + 16 * i, 2)
		}
		finger('pointerup', 340, 400, 110, 2)
		finger('pointermove', 50, 400, 126, 1)
		// (The editor hands the pan on to the finger left; its lift right after is the pinch's end.)
		input.panReleased(finger('pointerup', 40, 400, 140, 1))
		expect(input.fling.running).toBe(false)
		close()
	})

	test('the finger left, near still after the pinch, doesn’t fling from the pinch’s own motion', () => {
		const { input, finger, close } = setup()
		finger('pointerdown', 150, 400, 0, 1)
		finger('pointerdown', 250, 400, 5, 2)
		for (const [t, x] of [[10, 140], [20, 125], [30, 112], [40, 100]]) finger('pointermove', x, 400, t, 1)
		finger('pointerup', 300, 400, 40, 2)
		finger('pointermove', 99, 400, 100, 1)
		input.panReleased(finger('pointerup', 99, 400, 145, 1))
		expect(input.fling.running).toBe(false)
		close()
	})

	test('two fingers tapped together, close by, are no double-tap', async () => {
		const { finger, set, close } = setup()
		finger('pointerdown', 100, 200, 0, 1)
		finger('pointerdown', 125, 200, 10, 2)
		finger('pointerup', 125, 200, 60, 2)
		finger('pointerup', 100, 200, 70, 1)
		await zoomed()
		expect(set).toEqual([])
		close()
	})

	test('the finger left, panning on its own afterwards, flings from its own moves', () => {
		const { input, finger, close } = setup()
		finger('pointerdown', 150, 400, 0, 1)
		finger('pointerdown', 250, 400, 5, 2)
		finger('pointermove', 100, 400, 30, 1)
		finger('pointermove', 300, 400, 30, 2)
		finger('pointerup', 300, 400, 40, 2)
		const after = 40 + motionWindow
		finger('pointermove', 100, 380, after, 1)
		finger('pointermove', 100, 280, after + 50, 1)
		input.panReleased(finger('pointerup', 100, 230, after + 75, 1))
		expect(input.fling.running).toBe(true)
		close()
	})
})
