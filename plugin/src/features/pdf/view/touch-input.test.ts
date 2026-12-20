import { describe, expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import type { DrawingCamera } from '../../drawings/session.svelte'
import { flingRest, flingTime } from './touch-gestures'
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

/** The view's gestures listening on an editor element, the camera and what moved it recorded. */
function setup(options: { tool?: string; taken?: boolean } = {}) {
	const el = doc.body.createDiv({ cls: 'oxidian-pdf-editor' })
	const background = el.createDiv({ cls: 'oxidian-drawing-background' })
	const session = { activeTool: options.tool ?? 'select' }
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
		tapTaken: () => options.taken ?? false
	})
	const disposers: (() => void)[] = []
	const owner = {
		registerDomEvent: (target: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions) => {
			target.addEventListener(type, fn, opts)
			disposers.push(() => target.removeEventListener(type, fn, opts))
		},
		register: (fn: () => void) => void disposers.push(fn)
	} as unknown as Component
	input.listen(owner)
	/** A finger's event on the pages, at a client point and a time. */
	const finger = (type: string, x: number, y: number, t: number, id = 1, pointerType = 'touch') => {
		const e = new view.PointerEvent(type, { pointerId: id, pointerType, button: 0, bubbles: true, cancelable: true, clientX: x, clientY: y })
		Object.defineProperty(e, 'timeStamp', { value: t })
		background.dispatchEvent(e)
		return e
	}
	/** A tap at a point, `t` ms in. */
	const tap = (x: number, y: number, t: number) => {
		finger('pointerdown', x, y, t)
		finger('pointerup', x, y, t + 60)
	}
	return {
		el,
		background,
		input,
		session,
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

	test('a press stops a fling, and its tap is nobody’s: a link under it isn’t followed', () => {
		const { input, finger, background, close } = setup()
		finger('pointerdown', 200, 600, 0)
		finger('pointermove', 200, 500, 30)
		input.panReleased(finger('pointerup', 200, 400, 60))
		expect(input.fling.running).toBe(true)
		finger('pointerdown', 200, 300, 200)
		expect(input.fling.running).toBe(false)
		finger('pointerup', 200, 300, 260)
		let reached = false
		background.addEventListener('click', () => (reached = true))
		background.dispatchEvent(new view.PointerEvent('click', { pointerType: 'touch', bubbles: true, cancelable: true }))
		expect(reached).toBe(false)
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
})
