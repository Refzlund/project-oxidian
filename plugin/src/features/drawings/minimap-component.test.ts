import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'
import type { DrawingElement } from './model'
import type { DrawingCamera } from './session.svelte'

/*
	The minimap (`DrawingMinimap.svelte`): the real component, compiled for bun and mounted on happy-dom, over a
	1000 × 500 drawing in a 400 × 300 editor at zoom 1. Its map is given its laid-out box (200 × 140 at the page's
	origin) by hand, as happy-dom lays nothing out.

	Fitted with 8 px padding, the map shows 0.184 px per world unit from (8, 24): the view (0, 0, 400 × 300) is the
	box from (8, 24) to (81.6, 79.2).
*/

useTestDom()

/** What the component takes. */
type Props = {
	elements: readonly DrawingElement[]
	camera: DrawingCamera
	size: { w: number; h: number }
	move: (camera: DrawingCamera) => void
	close?: () => void
}

let component: CompiledComponent<Props>
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'DrawingMinimap')
}, 30_000)
afterAll(() => component.remove())

const elements = [
	{ id: 'a', type: 'rectangle', x: 0, y: 0, w: 1000, h: 500 },
	{ id: 'f', type: 'frame', x: 100, y: 100, w: 200, h: 200, name: 'F' },
	{ id: 'pin', type: 'comment', x: 5000, y: 5000, w: 0, h: 0, thread: 't' }
] as DrawingElement[]
const scale = 0.184

/** The map mounted, the camera moves it asked for, and its `<svg>` (laid out at 0, 0, 200 × 140). */
function mounted(close?: () => void) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const moves: DrawingCamera[] = []
	const unmount = component.mount(target, { elements, camera: { x: 0, y: 0, zoom: 1 }, size: { w: 400, h: 300 }, move: (next) => moves.push(next), close })
	const map = target.querySelector<SVGSVGElement>('.oxidian-drawing-minimap-map')!
	map.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 140, right: 200, bottom: 140, x: 0, y: 0, toJSON: () => ({}) })
	map.setPointerCapture = () => {}
	return {
		target,
		moves,
		map,
		done: () => {
			unmount()
			target.remove()
		}
	}
}

/** A left-button pointer event at (x, y) on the page. */
const pointer = (type: string, x: number, y: number) =>
	new (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent(type, { pointerId: 1, button: 0, clientX: x, clientY: y, bubbles: true, cancelable: true })

/** A key pressed. */
const key = (name: string, options: KeyboardEventInit = {}) =>
	new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options })

describe('the minimap', () => {
	test('draws the view where it is, and the elements, pins left out', () => {
		const { target, done } = mounted()
		const view = target.querySelector('.oxidian-drawing-minimap-view')!
		expect(Number(view.getAttribute('x'))).toBeCloseTo(8)
		expect(Number(view.getAttribute('y'))).toBeCloseTo(24)
		expect(Number(view.getAttribute('width'))).toBeCloseTo(400 * scale)
		// The frame outlined, the rectangle filled; the pin far off would have shrunk the map, and didn't.
		expect(target.querySelector('.oxidian-drawing-minimap-frames')!.getAttribute('d')).toBe('M26.4 42.4h36.8v36.8h-36.8Z')
		expect(target.querySelector('.oxidian-drawing-minimap-shapes')!.getAttribute('d')).toBe('M8 24h184v92h-184Z')
		done()
	})

	test('a press outside the view centres the view there', () => {
		const { map, moves, done } = mounted()
		map.dispatchEvent(pointer('pointerdown', 100, 70))
		// (100, 70) on the map is world (500, 250): the camera puts it at the editor's middle, (200, 150).
		expect(moves).toHaveLength(1)
		expect(moves[0].x).toBeCloseTo(200 - (100 - 8) / scale)
		expect(moves[0].y).toBeCloseTo(150 - (70 - 24) / scale)
		expect(moves[0].zoom).toBe(1)
		done()
	})

	test('dragging the view moves it by the drag, keeping where it was grabbed', () => {
		const { map, moves, done } = mounted()
		map.dispatchEvent(pointer('pointerdown', 40, 50))
		// Grabbed inside the view: nothing moves yet (centring on the pointer would jump it).
		expect(moves).toHaveLength(0)
		map.dispatchEvent(pointer('pointermove', 60, 50))
		map.dispatchEvent(pointer('pointerup', 60, 50))
		// 20 map px right is 20 / 0.184 world: the view's left edge moves there.
		expect(moves).toHaveLength(1)
		expect(moves[0].x).toBeCloseTo(-20 / scale)
		expect(moves[0].y).toBeCloseTo(0)
		// Let go, moving pans nothing.
		map.dispatchEvent(pointer('pointermove', 150, 100))
		expect(moves).toHaveLength(1)
		done()
	})

	test('arrow keys pan by a quarter of the view (Shift: a whole one), and stay in the map', () => {
		const { map, target, moves, done } = mounted()
		let reached = 0
		const count = () => reached++
		target.parentElement!.addEventListener('keydown', count)
		map.dispatchEvent(key('ArrowRight'))
		map.dispatchEvent(key('ArrowDown', { shiftKey: true }))
		expect(moves).toEqual([
			{ x: -100, y: 0, zoom: 1 },
			{ x: 0, y: -300, zoom: 1 }
		])
		expect(reached).toBe(0)
		target.parentElement!.removeEventListener('keydown', count)
		done()
	})

	test('a close button and Escape only when it can be closed', () => {
		const plain = mounted()
		expect(plain.target.querySelector('.oxidian-drawing-minimap-close')).toBeNull()
		plain.done()

		let closed = 0
		const closable = mounted(() => closed++)
		closable.target.querySelector<HTMLButtonElement>('.oxidian-drawing-minimap-close')!.click()
		closable.map.dispatchEvent(key('Escape'))
		expect(closed).toBe(2)
		closable.done()
	})
})
