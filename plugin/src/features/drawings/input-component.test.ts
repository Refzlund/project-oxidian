import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { editorPage } from '../../testing/editor-page'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'
import type { ParsedDrawing } from './format'
import { mapDefaults } from './mindmap'
import type { DrawingElement } from './model'
import type { DrawingSession } from './session.svelte'

/*
	The editor's input, on the editor itself (`Drawing.svelte` compiled for bun, on happy-dom, as
	`live-wiring-component.test.ts`): what Shift does to a press and a drag, the toolbar's menus, and keys that lost it.
	→ GOTCHA: nothing is laid out: the canvas is at the page's origin, where client pixels are world units at zoom 1.
*/

useTestDom()

let component: CompiledComponent<Record<string, unknown>>
beforeAll(async () => {
	editorPage()
	component = await compileComponent(import.meta.dir, 'Drawing')
}, 120_000)
afterAll(() => component?.remove())

const rectangle = (id: string, x: number, y: number) => ({ id, type: 'rectangle', x, y, w: 40, h: 40, stroke: 'default', fill: 'solid', strokeWidth: 2 }) as unknown as DrawingElement
const line = (points: [number, number][]) => ({ id: 'line', type: 'line', x: 300, y: 300, w: 100, h: 60, points, stroke: 'default', strokeWidth: 2 }) as unknown as DrawingElement

/** Lets Svelte run its effects after an event, and this many milliseconds pass. */
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

function mounted(elements: DrawingElement[] = [], options: { grid?: boolean; collapseTools?: boolean; menusOnHover?: boolean } = {}, host: object = {}) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const saved: ParsedDrawing[] = []
	const session = {
		host: { renderText: () => () => {}, openLink: () => {}, activeView: () => target, ...host },
		onChange: (drawing: ParsedDrawing) => saved.push(drawing),
		drawing: { version: 1, elements },
		file: 'Drawing.md',
		path: 'Drawing.md',
		values: null,
		valuesVersion: 0,
		chartContext: null,
		pendingFrame: null,
		syncNotice: null,
		live: null,
		options: { grid: false, gridSize: 20, palmRejection: true, shapeSnap: true, menusOnHover: true, showActiveStyle: true, textStyles: true, mapDefaults, comments: true, brushes: [], ...options },
		camera: { x: 0, y: 0, zoom: 1 },
		activeTool: 'select',
		commentTarget: null,
		hostSteps: 0
	} as unknown as DrawingSession
	const unmount = component.mount(target, { session, mode: 'edit' })
	const canvas = target.querySelector<SVGSVGElement>('svg.oxidian-drawing-canvas')!
	canvas.setPointerCapture = () => {}
	const send = (on: Element, type: string, init: object = {}) => {
		on.dispatchEvent(new (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent(type, { pointerId: 1, pointerType: 'mouse', bubbles: type !== 'pointerenter' && type !== 'pointerleave', cancelable: true, ...init }))
	}
	const at = (type: string, x: number, y: number, shiftKey = false) => send(canvas, type, { button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, shiftKey })
	return {
		doc,
		target,
		session,
		saved,
		/** The elements as last saved, by id. */
		now: (id: string) => saved.at(-1)?.elements.find((el) => el.id === id),
		root: target.querySelector<HTMLElement>('.oxidian-drawing-editor')!,
		at,
		send,
		key: (type: 'keydown' | 'keyup', key: string, init: object = {}) => (doc.activeElement ?? doc.body).dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init })),
		done: () => {
			unmount()
			target.remove()
		}
	}
}

/** How many elements the editor shows selected: read by deleting them. */
const deleted = async (m: ReturnType<typeof mounted>) => {
	const before = m.session.drawing.elements.map((el) => el.id)
	m.root.focus()
	m.key('keydown', 'Delete')
	await settle()
	const left = new Set(m.saved.at(-1)?.elements.map((el) => el.id) ?? before)
	return before.filter((id) => !left.has(id))
}

describe('Shift during a drag', () => {
	test('a shape keeps to the line it is dragged along, with the dashed line shown; let go, it follows the pointer again', async () => {
		const m = mounted([rectangle('a', 100, 100)])
		m.at('pointerdown', 120, 120)
		m.at('pointermove', 180, 131, true)
		await settle()
		expect(m.target.querySelector('.oxidian-drawing-axis')).not.toBeNull()
		m.at('pointermove', 190, 131, false)
		await settle()
		expect(m.target.querySelector('.oxidian-drawing-axis')).toBeNull()
		m.at('pointermove', 200, 131, true)
		m.at('pointerup', 200, 131, true)
		await settle()
		expect(m.now('a')).toMatchObject({ x: 180, y: 100 })
		expect(m.target.querySelector('.oxidian-drawing-axis')).toBeNull()
		m.done()
	})

	test('pressed and let go with the pointer still: the drag answers at once', async () => {
		const m = mounted([rectangle('a', 100, 100)])
		m.at('pointerdown', 120, 120)
		m.at('pointermove', 180, 131)
		m.key('keydown', 'Shift', { shiftKey: true })
		await settle()
		expect(m.target.querySelector('.oxidian-drawing-axis')).not.toBeNull()
		m.at('pointerup', 180, 131, true)
		await settle()
		expect(m.now('a')).toMatchObject({ x: 160, y: 100 })

		m.at('pointerdown', 180, 120)
		m.at('pointermove', 240, 131, true)
		m.key('keyup', 'Shift')
		m.at('pointerup', 240, 131)
		await settle()
		expect(m.now('a')).toMatchObject({ x: 220, y: 111 })
		m.done()
	})

	test('nothing moves within a click’s reach', async () => {
		const m = mounted([rectangle('a', 100, 100)])
		m.at('pointerdown', 120, 120, true)
		m.at('pointermove', 122, 120, true)
		await settle()
		expect(m.target.querySelector('.oxidian-drawing-axis')).toBeNull()
		m.at('pointerup', 122, 120, true)
		await settle()
		expect(m.saved).toHaveLength(0)
		m.done()
	})

	test('a line drawn keeps to 45° steps from where it starts, on the grid along them', async () => {
		const m = mounted([], { grid: true })
		m.session.setTool!('line')
		m.at('pointerdown', 101, 99)
		m.at('pointermove', 187, 168, true)
		m.at('pointerup', 187, 168, true)
		await settle()
		const drawn = m.saved.at(-1)!.elements[0] as unknown as { x: number; y: number; points: number[][] }
		expect([drawn.x, drawn.y, drawn.points]).toEqual([100, 100, [[0, 0], [80, 80]]])
		m.done()
	})

	test('a line’s end keeps to the lines out of the point before it, its bend to those out of where it was', async () => {
		const m = mounted([line([[0, 0], [50, 60], [100, 0]])])
		m.at('pointerdown', 325, 330)
		m.at('pointerup', 325, 330)
		await settle()
		const end = m.target.querySelector('[data-handle="point-2"]')!
		m.send(end, 'pointerdown', { button: 0, buttons: 1, clientX: 400, clientY: 300 })
		m.at('pointermove', 480, 366, true)
		m.at('pointerup', 480, 366, true)
		await settle()
		// (The bend is at 350, 360: level with it.)
		expect((m.now('line') as unknown as { points: number[][] }).points.at(-1)).toEqual([180, 60])

		const bend = m.target.querySelector('[data-handle="point-1"]')!
		m.send(bend, 'pointerdown', { button: 0, buttons: 1, clientX: 350, clientY: 360 })
		m.at('pointermove', 353, 420, true)
		m.at('pointerup', 353, 420, true)
		await settle()
		expect((m.now('line') as unknown as { points: number[][] }).points[1]).toEqual([50, 120])
		m.done()
	})
})

describe('Shift on a press', () => {
	test('a click adds to the selection, or takes away, on release', async () => {
		const m = mounted([rectangle('a', 100, 100), rectangle('b', 300, 100)])
		m.at('pointerdown', 120, 120)
		m.at('pointerup', 120, 120)
		m.at('pointerdown', 320, 120, true)
		m.at('pointerup', 320, 120, true)
		await settle()
		expect(await deleted(m)).toEqual(['a', 'b'])
		m.done()

		const n = mounted([rectangle('a', 100, 100), rectangle('b', 300, 100)])
		n.at('pointerdown', 120, 120)
		n.at('pointerup', 120, 120)
		for (let i = 0; i < 2; i++) {
			n.at('pointerdown', 320, 120, true)
			n.at('pointerup', 320, 120, true)
		}
		await settle()
		expect(await deleted(n)).toEqual(['a'])
		n.done()
	})

	test('a drag from something selected moves the selection; from something else, that alone, which is selected then', async () => {
		const m = mounted([rectangle('a', 100, 100), rectangle('b', 100, 300), rectangle('c', 500, 500)])
		m.session.select!(['a', 'b'])
		m.at('pointerdown', 120, 120, true)
		m.at('pointermove', 220, 125, true)
		m.at('pointerup', 220, 125, true)
		await settle()
		expect([m.now('a')!.x, m.now('b')!.x, m.now('b')!.y]).toEqual([200, 200, 300])

		m.at('pointerdown', 520, 520, true)
		m.at('pointermove', 523, 620, true)
		m.at('pointerup', 523, 620, true)
		await settle()
		expect([m.now('c')!.x, m.now('c')!.y, m.now('a')!.y]).toEqual([500, 600, 100])
		expect(await deleted(m)).toEqual(['c'])
		m.done()
	})
})

describe('the toolbar’s menus', () => {
	const menuOf = (m: ReturnType<typeof mounted>) => m.target.querySelector('.oxidian-drawing-tool-menu')?.getAttribute('aria-labelledby')?.split('-menu-')[1] ?? null
	const groups = (m: ReturnType<typeof mounted>) => [...m.target.querySelectorAll<HTMLElement>('[data-tool-group]')]
	const caret = (group: HTMLElement) => group.querySelector<HTMLElement>('.oxidian-drawing-tool-caret')!
	const press = (m: ReturnType<typeof mounted>, el: HTMLElement) => {
		m.send(el, 'pointerdown', { button: 0, buttons: 1 })
		el.dispatchEvent(new (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
	}

	test('another group’s arrow opens its menu in place of the open one, the collapsing toolbar staying open', async () => {
		const m = mounted([], { collapseTools: true })
		press(m, m.target.querySelector<HTMLElement>('.oxidian-drawing-tools-toggle')!)
		await settle()
		const [first, second] = groups(m)
		press(m, caret(first))
		await settle()
		expect(menuOf(m)).toBe(first.dataset.toolGroup!)
		// (The toolbar is over the backdrop, so the press reaches it: `.has-menu` in styles.css.)
		expect(m.target.querySelector('.oxidian-drawing-tool-backdrop')).not.toBeNull()
		expect(m.target.querySelector('.oxidian-drawing-toolbar')!.classList.contains('has-menu')).toBe(true)
		expect((await Bun.file(new URL('../../../styles.css', import.meta.url)).text()).replace(/\r\n/g, '\n')).toMatch(/\.oxidian-drawing-tool-backdrop \{[^}]*z-index: 4;\n\}(?:(?!\n\.).)*\n\.oxidian-drawing-toolbar\.has-menu \{\n\tz-index: 5;/s)
		press(m, caret(second))
		await settle()
		expect(menuOf(m)).toBe(second.dataset.toolGroup!)
		expect(caret(second).getAttribute('aria-expanded')).toBe('true')
		press(m, caret(second))
		await settle()
		expect(menuOf(m)).toBeNull()
		expect(groups(m).length).toBeGreaterThan(1)
		m.done()
	})

	test('pointing at a group opens its menu, with nothing over the canvas; a click on its arrow keeps it', async () => {
		const m = mounted()
		const [group] = groups(m)
		m.send(group, 'pointerenter')
		await settle(200)
		expect(menuOf(m)).toBe(group.dataset.toolGroup!)
		expect(m.target.querySelector('.oxidian-drawing-tool-backdrop')).toBeNull()
		press(m, caret(group))
		await settle()
		expect(menuOf(m)).toBe(group.dataset.toolGroup!)
		m.send(group, 'pointerleave')
		await settle(450)
		expect(menuOf(m)).toBe(group.dataset.toolGroup!)
		m.done()
	})

	test('left by the pointer it closes, a press on the canvas closes it at once, and with the setting off it never opens', async () => {
		const m = mounted()
		const [group] = groups(m)
		m.send(group, 'pointerenter')
		await settle(200)
		m.send(group, 'pointerleave')
		await settle(450)
		expect(menuOf(m)).toBeNull()
		m.send(group, 'pointerenter')
		await settle(200)
		expect(menuOf(m)).not.toBeNull()
		m.at('pointerdown', 10, 10)
		m.at('pointerup', 10, 10)
		await settle()
		expect(menuOf(m)).toBeNull()
		m.done()

		const off = mounted([], { menusOnHover: false })
		off.send(groups(off)[0], 'pointerenter')
		await settle(200)
		expect(menuOf(off)).toBeNull()
		off.done()
	})
})

describe('keys', () => {
	test('undone to the end, the Undo button turns off and drops the focus: T still picks the Text tool', async () => {
		const m = mounted([rectangle('a', 100, 100)])
		m.at('pointerdown', 120, 120)
		m.at('pointermove', 220, 120)
		m.at('pointerup', 220, 120)
		await settle()
		const undo = m.target.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!
		undo.focus()
		undo.click()
		await settle()
		expect(undo.disabled).toBe(true)
		// (What the browser does with a focused button turned off; happy-dom leaves the focus on it.)
		m.root.focus()
		m.root.blur()
		expect(m.doc.activeElement).toBe(m.doc.body)
		m.key('keydown', 't')
		await settle()
		expect(m.root.classList.contains('is-tool-text')).toBe(true)
		m.done()
	})

	test('a frame’s name: its field has the focus from the start, and gives the keys back', async () => {
		const m = mounted([{ ...rectangle('f', 100, 100), type: 'frame', name: 'Frame 1' } as DrawingElement])
		m.session.select!(['f'])
		m.root.focus()
		m.key('keydown', 'Enter')
		await settle()
		const field = m.target.querySelector('.oxidian-drawing-rename')
		expect(field).not.toBeNull()
		expect(m.doc.activeElement).toBe(field)
		m.key('keydown', 'Enter')
		await settle()
		expect(m.doc.activeElement).toBe(m.root)
		m.key('keydown', 't')
		await settle()
		expect(m.root.classList.contains('is-tool-text')).toBe(true)
		m.done()
	})
})

describe('the size new text starts at', () => {
	const placed = async (host: object) => {
		const m = mounted([], {}, host)
		m.root.focus()
		m.key('keydown', 't')
		await settle()
		m.at('pointerdown', 100, 100)
		m.at('pointerup', 100, 100)
		await settle()
		const area = m.target.querySelector('textarea')!
		const size = area.style.fontSize
		m.done()
		return size
	}

	test("a drawing's 20, or what the host says (a PDF's 12, near what forms are printed in)", async () => {
		expect(await placed({})).toBe('20px')
		expect(await placed({ newTextSize: 12 })).toBe('12px')
	})
})
