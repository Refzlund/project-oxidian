import { describe, expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import { holdFor, PagePointer } from './page-pointer'

const view = doc.defaultView as unknown as typeof globalThis
/** Listens and cleans up as Obsidian's `Component` does (`unload` runs what was registered). */
const cleanups: (() => void)[] = []
const owner = {
	registerDomEvent: (target: EventTarget, type: string, fn: EventListener, options?: AddEventListenerOptions) => target.addEventListener(type, fn, options),
	register: (cleanup: () => void) => cleanups.push(cleanup)
} as unknown as Component

/** The element around the editor, a canvas in it and a button of the editor's chrome; client pixels are world points. */
function setup() {
	const el = doc.body.createDiv()
	const canvas = el.createDiv({ cls: 'oxidian-drawing-canvas' })
	const button = el.createEl('button')
	const editorClicks: string[] = []
	canvas.addEventListener('click', () => editorClicks.push('canvas'))
	const pointer = new PagePointer(el, (x, y) => ({ x, y }))
	pointer.listen(owner)
	const fire = (target: Element, type: string, x: number, y: number, buttons = 0, pointerType = 'mouse') => {
		const event = new view.PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons, pointerType })
		target.dispatchEvent(event)
		return event
	}
	const click = (target: Element, from: [number, number], to: [number, number] = from) => {
		fire(target, 'pointerdown', ...from, 1)
		const event = new view.MouseEvent('click', { bubbles: true, cancelable: true, clientX: to[0], clientY: to[1] })
		target.dispatchEvent(event)
		return event
	}
	return { el, canvas, button, pointer, fire, click, editorClicks }
}

test('a click on something of a handler is taken before the editor; handlers are asked in order', () => {
	const { el, canvas, pointer, click, editorClicks } = setup()
	const asked: string[] = []
	pointer.add({ click: (_e, world) => (asked.push(`first ${world.x}`), world.x < 50) })
	pointer.add({ click: (_e, world) => (asked.push(`second ${world.x}`), world.x < 100) })
	expect(click(canvas, [10, 10]).defaultPrevented).toBe(true)
	expect(click(canvas, [70, 10]).defaultPrevented).toBe(true)
	expect(click(canvas, [200, 10]).defaultPrevented).toBe(false)
	expect(asked).toEqual(['first 10', 'first 70', 'second 70', 'first 200', 'second 200'])
	// Only the click nobody took reached the editor.
	expect(editorClicks).toEqual(['canvas'])
	el.remove()
})

test("a click ending a drag (a pan, a marquee, a stroke) is nobody's, nor is one on the editor's chrome", () => {
	const { el, canvas, button, pointer, click } = setup()
	const clicks: number[] = []
	pointer.add({ click: (_e, world) => (clicks.push(world.x), true) })
	click(canvas, [10, 10], [13, 12])
	click(canvas, [10, 10], [20, 10])
	click(button, [10, 10])
	expect(clicks).toEqual([13])
	el.remove()
})

test('a click on a layer over the pages that no list names (comment pins) is nobody’s: only the pages’ are heard', () => {
	const { el, pointer, click } = setup()
	const pin = el.createDiv({ cls: 'oxidian-comments-layer' }).createDiv({ cls: 'oxidian-comment-pin' })
	const clicks: number[] = []
	pointer.add({ click: (_e, world) => (clicks.push(world.x), true) })
	click(pin, [10, 10])
	expect(clicks).toEqual([])
	el.remove()
})

test('a finger’s tap wobbles more than a click and is still one (a link, a mark); past its reach it was a pan', () => {
	const { el, canvas, pointer, fire } = setup()
	const clicks: number[] = []
	pointer.add({ click: (_e, world) => (clicks.push(world.x), true) })
	const tap = (to: number) => {
		fire(canvas, 'pointerdown', 10, 10, 1, 'touch')
		canvas.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true, clientX: to, clientY: 10 }))
	}
	tap(18)
	tap(21)
	expect(clicks).toEqual([18])
	el.remove()
})

test('hovering something of a handler shows the link pointer, not while a button is held', () => {
	const { el, canvas, pointer, fire } = setup()
	pointer.add({ hover: (_e, world) => world.x < 50 })
	fire(canvas, 'pointermove', 10, 10)
	expect(el.hasClass('is-over-link')).toBe(true)
	fire(canvas, 'pointermove', 100, 10)
	expect(el.hasClass('is-over-link')).toBe(false)
	fire(canvas, 'pointermove', 10, 10, 1)
	expect(el.hasClass('is-over-link')).toBe(false)
	el.remove()
})

describe('pressing and holding', () => {
	/** A handler that takes holds left of x = 50, recording what happens. */
	function holding() {
		const setup2 = setup()
		const log: string[] = []
		setup2.pointer.add({ hold: (_e, world) => (world.x < 50 ? (log.push(`hold ${world.x}`), () => log.push('let go')) : null), click: () => (log.push('click'), true) })
		const up = (x: number, y: number) => {
			setup2.fire(setup2.canvas, 'pointerup', x, y)
			return setup2.canvas.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
		}
		return { ...setup2, log, up }
	}
	const wait = () => Bun.sleep(holdFor + 60)

	test('a press held still is taken until it is let go, and the click ending it is nobody’s', async () => {
		const { el, canvas, fire, up, log } = holding()
		fire(canvas, 'pointerdown', 10, 10, 1)
		await wait()
		expect(log).toEqual(['hold 10'])
		// Let go: the handler's release runs, and the click goes to no handler (nor on to the editor).
		expect(up(11, 10)).toBe(false)
		expect(log).toEqual(['hold 10', 'let go'])
		// The next quick click is a click again.
		fire(canvas, 'pointerdown', 10, 10, 1)
		up(10, 10)
		expect(log).toEqual(['hold 10', 'let go', 'click'])
		el.remove()
	})

	test('a press that moves, a finger’s press, or one let go early is no hold; nor is one nobody takes', async () => {
		const { el, canvas, fire, up, log } = holding()
		fire(canvas, 'pointerdown', 10, 10, 1)
		fire(canvas, 'pointermove', 20, 10, 1)
		await wait()
		fire(canvas, 'pointerdown', 10, 10, 1, 'touch')
		await wait()
		fire(canvas, 'pointerdown', 10, 10, 1)
		up(10, 10)
		await wait()
		fire(canvas, 'pointerdown', 80, 10, 1)
		await wait()
		expect(log).toEqual(['click'])
		el.remove()
	})

	test('a hold still held when the view goes is let go', async () => {
		const { el, canvas, fire, log } = holding()
		fire(canvas, 'pointerdown', 10, 10, 1)
		await wait()
		for (const cleanup of cleanups.splice(0)) cleanup()
		expect(log).toEqual(['hold 10', 'let go'])
		el.remove()
	})
})
