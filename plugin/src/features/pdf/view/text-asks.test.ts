import { afterEach, describe, expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import type { UserRect } from '../core/types'
import { TextAsks } from './text-asks'

const view = doc.defaultView as unknown as typeof globalThis

/** A view's editor with one 612 × 792 page at the world's origin, client pixels being world points; what it's asked. */
function setup(tool: string) {
	const el = doc.body.createDiv({ cls: 'oxidian-pdf-editor' })
	const pages = el.createDiv({ cls: 'oxidian-drawing-background' })
	const toolbar = el.createDiv({ cls: 'oxidian-drawing-toolbar' })
	const state = { tool, shape: false, touched: false, pen: false }
	const asked: [number, UserRect | null][] = []
	const ends: (() => void)[] = []
	const owner = {
		registerDomEvent: (target: EventTarget, type: string, fn: EventListener, options?: AddEventListenerOptions) => {
			target.addEventListener(type, fn, options)
			ends.push(() => target.removeEventListener(type, fn, options))
		},
		register: (end: () => void) => ends.push(end)
	} as unknown as Component
	const asks = new TextAsks(el, {
		tool: () => state.tool,
		worldAt: (x, y) => ({ x, y }),
		pageAt: ({ x, y }) => (x >= 0 && x <= 612 && y >= 0 && y <= 792 ? { page: 1, point: { x, y: 792 - y } } : null),
		onShape: () => state.shape,
		touchesShape: () => state.touched,
		fingersOnlyMove: () => state.pen,
		tried: (page, area) => asked.push([page, area])
	})
	asks.listen(owner)
	const send = (type: string, x: number, y: number, extra: PointerEventInit = {}, target: Element = pages) => target.dispatchEvent(new view.PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, clientX: x, clientY: y, ...extra }))
	const drag = (dx: number, extra: PointerEventInit = {}, target?: Element) => {
		send('pointerdown', 100, 100, extra, target)
		send('pointermove', 100 + dx, 100, extra, target)
		send('pointerup', 100 + dx, 100, extra, target)
	}
	ended = () => {
		for (const end of ends) end()
		el.remove()
	}
	return { asks, asked, state, send, drag, toolbar }
}
let ended = () => {}
afterEach(() => ended())

const finger = { pointerType: 'touch' }
const near: UserRect = [92, 684, 108, 700]

describe('with a mouse', () => {
	test('a drag with Select text or a text-marking tool asks for text anywhere on its page; a click doesn’t', () => {
		for (const tool of ['pdf-select-text', 'pdf-highlight', 'pdf-squiggle']) {
			const { drag, asked } = setup(tool)
			drag(3)
			expect(asked).toEqual([])
			drag(40)
			expect(asked).toEqual([[1, null]])
			ended()
		}
	})

	test('a double-click asks with them, and with the pointer tool where it was, off shapes', () => {
		const { send, asked, state } = setup('pdf-select-text')
		send('dblclick', 100, 100)
		state.tool = 'select'
		send('dblclick', 100, 100)
		state.shape = true
		send('dblclick', 100, 100)
		expect(asked).toEqual([[1, null], [1, near]])
	})

	test('no drawing tool ever asks, a freehand highlighter included, nor a press on a control, another button, or beside the page', () => {
		for (const tool of ['pen', 'highlighter', 'rectangle', 'text', 'hand', 'eraser', 'pdf-zoom-area']) {
			const { drag, send, asked } = setup(tool)
			drag(80)
			send('dblclick', 100, 100)
			expect(asked).toEqual([])
			ended()
		}
		const { drag, send, asked, toolbar } = setup('pdf-select-text')
		drag(80, {}, toolbar)
		drag(80, { button: 1 })
		send('dblclick', 700, 100)
		expect(asked).toEqual([])
	})

	test('a marquee that caught nothing asks for the letters under it; over a shape, or past the page, it was for something else', () => {
		const { asks, asked, state } = setup('select')
		asks.marqueed({ x: 100, y: 90, w: 200, h: 20 })
		expect(asked).toEqual([[1, [100, 682, 300, 702]]])
		asks.marqueed({ x: 500, y: 90, w: 200, h: 20 })
		state.touched = true
		asks.marqueed({ x: 100, y: 90, w: 200, h: 20 })
		expect(asked).toHaveLength(1)
	})
})

describe('with a finger', () => {
	test('a long-press asks, whether the system’s menu tells it or the wait does; once each', async () => {
		const { send, asked } = setup('select')
		send('pointerdown', 100, 100, finger)
		send('contextmenu', 100, 100)
		send('contextmenu', 100, 100)
		send('pointerup', 100, 100, finger)
		expect(asked).toEqual([[1, near]])
		send('pointerdown', 100, 100, finger)
		await Bun.sleep(600)
		expect(asked).toHaveLength(2)
		send('pointerup', 100, 100, finger)
		expect(asked).toHaveLength(2)
	})

	test('a pan, a pinch, a tap, or a palm while a pen is used doesn’t; a drag with a text tool does', async () => {
		const { send, drag, asked, state } = setup('select')
		drag(60, finger)
		send('pointerdown', 100, 100, finger)
		send('pointerdown', 200, 100, { ...finger, pointerId: 2 })
		send('contextmenu', 100, 100)
		send('pointerup', 100, 100, finger)
		state.pen = true
		send('pointerdown', 100, 100, finger)
		send('contextmenu', 100, 100)
		state.pen = false
		expect(asked).toEqual([])
		state.tool = 'pdf-highlight'
		drag(60, finger)
		expect(asked).toEqual([[1, null]])
	})
})
