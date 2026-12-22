import { afterAll, beforeAll, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../../testing/rune-modules'
import { useTestDom, window } from '../../maths-editor/test-dom'

/*
	A drawing's pin dragged, as `Pin.svelte` puts it on the page (compiled for bun, mounted on happy-dom): the
	pane places a dragged pin (so its card and preview follow it), and a press whose release the pin never
	heard can't turn hovering into dragging.
*/

useTestDom()

type Props = Record<string, unknown>
let component: CompiledComponent<Props>
/** Svelte's browser build's `flushSync`, the runtime the component runs on: a re-render after each event. */
let flushSync: () => void
beforeAll(async () => {
	const svelte = Bun.resolveSync('svelte/package.json', import.meta.dir).replace(/package\.json$/, 'src/index-client.js')
	flushSync = (await import(svelte)).flushSync
	// Svelte's client runtime reads these of the page as it loads.
	Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement, HTMLMediaElement: window.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'Pin')
})
afterAll(() => component.remove())

/** A pin at (100, 200) whose drags are reported to `events`. */
function pin(events: string[], options: { placedByPane?: boolean } = {}) {
	const target = window.document.createElement('div')
	window.document.body.appendChild(target)
	const unmount = component.mount(target as unknown as Element, {
		x: 100,
		y: 200,
		starter: { name: 'Arthur', color: '#7c3aed', removed: false },
		replies: 0,
		unread: false,
		resolved: false,
		active: false,
		onopen: () => events.push('open'),
		onhover: (inside: boolean) => events.push(inside ? 'enter' : 'leave'),
		ondrop: (dx: number, dy: number) => events.push(`drop ${dx},${dy}`),
		...(options.placedByPane === false ? {} : { ondragmove: (dx: number, dy: number) => events.push(`move ${dx},${dy}`) }),
		ondragcancel: () => events.push('cancel')
	})
	const button = target.querySelector('button')! as unknown as HTMLElement
	const fire = (type: string, init: { x: number; y: number; buttons: number; shiftKey?: boolean }) => {
		button.dispatchEvent(new window.PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, buttons: init.buttons, clientX: init.x, clientY: init.y, shiftKey: init.shiftKey }) as unknown as Event)
		flushSync()
	}
	return { button, fire, unmount }
}

test('a dragged pin is moved by the pane (it reports the drag and stays put itself), and its drop is reported', () => {
	const events: string[] = []
	const { button, fire, unmount } = pin(events)
	fire('pointerdown', { x: 10, y: 10, buttons: 1 })
	fire('pointermove', { x: 12, y: 11, buttons: 1 })
	fire('pointermove', { x: 40, y: -10, buttons: 1 })
	expect(events).toEqual(['move 30,-20'])
	expect([button.style.left, button.style.top]).toEqual(['100px', '200px'])
	expect(button.classList.contains('is-dragging')).toBe(true)
	fire('pointerup', { x: 40, y: -10, buttons: 0 })
	expect(events).toEqual(['move 30,-20', 'drop 30,-20'])
	unmount()
})

test('with Shift it keeps to a line out of where it was', () => {
	const events: string[] = []
	const { fire, unmount } = pin(events)
	fire('pointerdown', { x: 10, y: 10, buttons: 1 })
	fire('pointermove', { x: 70, y: 17, buttons: 1, shiftKey: true })
	fire('pointermove', { x: 70, y: 17, buttons: 1 })
	fire('pointermove', { x: 13, y: -50, buttons: 1, shiftKey: true })
	fire('pointerup', { x: 13, y: -50, buttons: 0 })
	expect(events).toEqual(['move 60,0', 'move 60,7', 'move 0,-60', 'drop 0,-60'])
	unmount()
})

test('without the pane placing it, the pin follows the pointer itself until dropped', () => {
	const events: string[] = []
	const { button, fire, unmount } = pin(events, { placedByPane: false })
	fire('pointerdown', { x: 10, y: 10, buttons: 1 })
	fire('pointermove', { x: 40, y: -10, buttons: 1 })
	expect([button.style.left, button.style.top]).toEqual(['130px', '180px'])
	unmount()
})

test('a press whose release was lost: the next move with no button held gives the drag up, and hovering never drags', () => {
	const events: string[] = []
	const { button, fire, unmount } = pin(events)
	fire('pointerdown', { x: 10, y: 10, buttons: 1 })
	fire('pointermove', { x: 40, y: 10, buttons: 1 })
	// The release happened where the pin never heard it; the pointer comes back over the pin.
	fire('pointermove', { x: 60, y: 10, buttons: 0 })
	fire('pointermove', { x: 90, y: 10, buttons: 0 })
	expect(events).toEqual(['move 30,0', 'cancel'])
	expect(button.classList.contains('is-dragging')).toBe(false)
	unmount()
})
