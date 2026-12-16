import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'
import type { DrawingCamera } from './session.svelte'
import type { WorldBox } from './scrollbars'

/*
	The scrollbars a host turns on (`DrawingScrollbars.svelte`): the real component, compiled for bun and mounted
	on happy-dom, over a 1000 × 3000 document in a 500 × 1000 editor. Its tracks are given a size by hand, as
	happy-dom lays nothing out.
*/

useTestDom()

/** What the component takes. */
type Props = { camera: DrawingCamera; size: { w: number; h: number }; bounds: WorldBox | null; move: (camera: DrawingCamera) => void }

let component: CompiledComponent<Props>
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'DrawingScrollbars')
}, 30_000)
afterAll(() => component.remove())

const pages = { x: 0, y: 0, w: 1000, h: 3000 }
const size = { w: 500, h: 1000 }

/** The bars mounted over `camera`, the camera moves they asked for, and their tracks (each 1000 px long, at 0). */
function mounted(camera: DrawingCamera, bounds: WorldBox | null = pages) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const moves: DrawingCamera[] = []
	const unmount = component.mount(target, { camera, size, bounds, move: (next) => moves.push(next) })
	const track = (name: string) => {
		const el = target.querySelector<HTMLElement>(`.oxidian-drawing-scrollbar.is-${name}`)
		if (el) {
			el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000, x: 0, y: 0, toJSON: () => ({}) })
			el.setPointerCapture = () => {}
		}
		return el
	}
	return { target, moves, track, unmount }
}

/** A left-button pointer event at `y` (and `x`) on the page. */
const pointer = (type: string, y: number, x = 0) =>
	new (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent(type, { pointerId: 1, button: 0, clientX: x, clientY: y, bubbles: true, cancelable: true })

describe('the scrollbars', () => {
	test('show only on an axis that overflows, and none without bounds', () => {
		const zoomedOut = mounted({ x: 0, y: 0, zoom: 0.5 })
		expect(zoomedOut.track('vertical')).not.toBeNull()
		expect(zoomedOut.track('horizontal')).toBeNull()
		zoomedOut.unmount()

		const none = mounted({ x: 0, y: 0, zoom: 1 }, null)
		expect(none.target.querySelector('.oxidian-drawing-scrollbar')).toBeNull()
		none.unmount()
	})

	test('the thumb stands for the view: a third of the track, a third down', () => {
		const { track, unmount } = mounted({ x: 0, y: -1000, zoom: 1 })
		const thumb = track('vertical')!.querySelector<HTMLElement>('.oxidian-drawing-scroll-thumb')!
		expect(Number.parseFloat(thumb.style.top)).toBeCloseTo(100 / 3)
		expect(Number.parseFloat(thumb.style.height)).toBeCloseTo(100 / 3)
		unmount()
	})

	test('dragging the thumb pans by the content it stands for; a click beside it pages by a screen', () => {
		const { track, moves, unmount } = mounted({ x: 0, y: -1000, zoom: 1 })
		const bar = track('vertical')!
		const thumb = bar.querySelector<HTMLElement>('.oxidian-drawing-scroll-thumb')!

		// 100 px of a 1000 px track standing for 3000 world: 300 further down.
		thumb.dispatchEvent(pointer('pointerdown', 400))
		bar.dispatchEvent(pointer('pointermove', 500))
		bar.dispatchEvent(pointer('pointerup', 500))
		expect(moves.at(-1)).toEqual({ x: 0, y: -1300, zoom: 1 })

		// Once let go, moving the pointer pans nothing.
		bar.dispatchEvent(pointer('pointermove', 900))
		expect(moves).toHaveLength(1)

		bar.dispatchEvent(pointer('pointerdown', 900))
		expect(moves.at(-1)).toEqual({ x: 0, y: -2000, zoom: 1 })
		bar.dispatchEvent(pointer('pointerdown', 50))
		expect(moves.at(-1)).toEqual({ x: 0, y: 0, zoom: 1 })
		unmount()
	})
})

describe('a long document’s bar, once its track is measured', () => {
	/**
	 * Tracks laid out 1000 px long (happy-dom lays nothing out): their size is read through `clientHeight` and
	 * `clientWidth`, as the component binds them, for as long as `run` runs.
	 */
	async function withTracks(run: () => Promise<void> | void) {
		const proto = (window as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement.prototype
		// (happy-dom's own getters, put back after: every test file shares this window.)
		const own = { clientHeight: Object.getOwnPropertyDescriptor(proto, 'clientHeight'), clientWidth: Object.getOwnPropertyDescriptor(proto, 'clientWidth') }
		const along = (el: HTMLElement, vertical: boolean) => (el.classList.contains(vertical ? 'is-vertical' : 'is-horizontal') ? 1000 : 0)
		Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return along(this, true) } })
		Object.defineProperty(proto, 'clientWidth', { configurable: true, get(this: HTMLElement) { return along(this, false) } })
		try {
			await run()
		} finally {
			for (const [name, descriptor] of Object.entries(own)) {
				if (descriptor) Object.defineProperty(proto, name, descriptor)
				else delete (proto as unknown as Record<string, unknown>)[name]
			}
		}
	}

	const long = { x: 0, y: 0, w: 1000, h: 1_000_000 }

	test('its thumb is at least 20 px long, whole at the end, and a drag along its travel reaches the end', () =>
		withTracks(async () => {
			const last = long.h - size.h
			const { target, track, moves, unmount } = mounted({ x: 0, y: -last, zoom: 1 }, long)
			await Promise.resolve()
			const bar = track('vertical')!
			const thumb = bar.querySelector<HTMLElement>('.oxidian-drawing-scroll-thumb')!
			expect(Number.parseFloat(thumb.style.height)).toBeCloseTo(2)
			expect(Number.parseFloat(thumb.style.top) + Number.parseFloat(thumb.style.height)).toBeCloseTo(100)

			// From the end, up half the thumb's travel (980 px of the 1000 px track): half the range.
			thumb.dispatchEvent(pointer('pointerdown', 990))
			bar.dispatchEvent(pointer('pointermove', 990 - 490))
			bar.dispatchEvent(pointer('pointerup', 990 - 490))
			expect(-moves.at(-1)!.y).toBeCloseTo(last / 2)
			unmount()
			target.remove()
		}))
})
