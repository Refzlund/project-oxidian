import { expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import { PagePointer } from './page-pointer'

const view = doc.defaultView as unknown as typeof globalThis
const owner = { registerDomEvent: (target: EventTarget, type: string, fn: EventListener, options?: AddEventListenerOptions) => target.addEventListener(type, fn, options) } as unknown as Component

/** The element around the editor, a canvas in it and a button of the editor's chrome; client pixels are world points. */
function setup() {
	const el = doc.body.createDiv()
	const canvas = el.createDiv({ cls: 'oxidian-drawing-canvas' })
	const button = el.createEl('button')
	const editorClicks: string[] = []
	canvas.addEventListener('click', () => editorClicks.push('canvas'))
	const pointer = new PagePointer(el, (x, y) => ({ x, y }))
	pointer.listen(owner)
	const fire = (target: Element, type: string, x: number, y: number, buttons = 0) => {
		const event = new view.PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons })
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
