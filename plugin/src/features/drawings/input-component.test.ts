import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { editorPage } from '../../testing/editor-page'
import { MenuStandIn } from '../../testing/menu-stand-in'
import { browserPath, compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'
import type { ParsedDrawing } from './format'
import type { HostStep } from './edit'
import { mapDefaults } from './mindmap'
import type { DrawingElement } from './model'
import type { DrawingSession } from './session.svelte'

/*
	The editor's input, on the editor itself (`Drawing.svelte` compiled for bun, on happy-dom, as
	`live-wiring-component.test.ts`): what Shift does to a press and a drag, the toolbar's menus, and keys that lost it.
	→ GOTCHA: nothing is laid out: the canvas is at the page's origin, where client pixels are world units at zoom 1.
*/

useTestDom()
// (Bun shares module stand-ins between test files: every other name keeps the value it had.)
const standIns = { ...(await import('obsidian')) }
mock.module('obsidian', () => ({ ...standIns, Menu: MenuStandIn }))

let component: CompiledComponent<Record<string, unknown>>
/** Svelte's `createSubscriber`, of the runtime the editor is compiled for. */
let createSubscriber: typeof import('svelte/reactivity').createSubscriber
beforeAll(async () => {
	editorPage()
	createSubscriber = (await import(browserPath('svelte/reactivity', import.meta.dir))).createSubscriber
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
	// (Followed by the editor, as the session's own `$state` is: a test sets it as a change from elsewhere arrives.)
	let drawing = session.drawing
	let arrived = () => {}
	const follow = createSubscriber((update) => {
		arrived = update
		return () => (arrived = () => {})
	})
	Object.defineProperty(session, 'drawing', {
		get: () => (follow(), drawing),
		set: (next: ParsedDrawing) => {
			drawing = next
			arrived()
		}
	})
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

	test('moved to a pop-out window as it is, it hears Shift there, and no longer in the window it left', async () => {
		const m = mounted([rectangle('a', 100, 100)])
		// (Obsidian moves the view's elements over; here only what says which window they are in.)
		const popOut = new Window()
		Object.defineProperty(m.root, 'ownerDocument', { configurable: true, value: popOut.document })
		m.send(m.root, 'pointerover')
		m.at('pointerdown', 120, 120)
		m.at('pointermove', 180, 131)
		m.key('keydown', 'Shift', { shiftKey: true })
		await settle()
		expect(m.target.querySelector('.oxidian-drawing-axis')).toBeNull()
		popOut.dispatchEvent(new popOut.KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }))
		await settle()
		expect(m.target.querySelector('.oxidian-drawing-axis')).not.toBeNull()
		m.at('pointerup', 180, 131, true)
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

	test('collapsed, the tool in use offers its group beside it: a pen’s has the eraser, picked with the toolbar still collapsed', async () => {
		const m = mounted([], { collapseTools: true })
		m.session.setTool!('pen')
		await settle()
		const [group] = groups(m)
		const tools = () => m.target.querySelectorAll('.oxidian-drawing-toolbar button').length
		expect(tools()).toBe(3)
		press(m, caret(group))
		await settle()
		expect(menuOf(m)).toBe('pen')
		expect(caret(group).getAttribute('aria-expanded')).toBe('true')
		press(m, [...m.target.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent?.includes('Eraser'))!)
		await settle()
		expect(menuOf(m)).toBeNull()
		expect(m.target.querySelector('.oxidian-drawing-toolbar button')!.getAttribute('aria-label')).toStartWith('Eraser')
		expect(tools()).toBe(3)
		// (Frame is in no group: no arrow for one.)
		m.session.setTool!('frame')
		await settle()
		expect(tools()).toBe(2)
		m.done()
	})

	test('collapsed, a mouse on the group’s arrow opens the group’s menu, not every tool; on the tool beside it, every tool', async () => {
		const m = mounted([], { collapseTools: true })
		m.session.setTool!('pen')
		await settle()
		const bar = m.target.querySelector<HTMLElement>('.oxidian-drawing-toolbar')!
		const [group] = groups(m)
		// (Nothing is laid out here: the arrow is given a place, 40 to 64 across.)
		caret(group).getBoundingClientRect = () => ({ left: 40, right: 64, top: 0, bottom: 36, width: 24, height: 36 }) as DOMRect
		m.send(bar, 'pointerover', { clientX: 50, clientY: 1 })
		m.send(bar, 'pointerenter', { clientX: 50, clientY: 1 })
		m.send(caret(group), 'pointerover', { clientX: 50, clientY: 18 })
		m.send(caret(group), 'pointerenter', { clientX: 50, clientY: 18 })
		await settle(200)
		expect(caret(groups(m)[0])).toBe(caret(group))
		expect(menuOf(m)).toBe('pen')
		press(m, caret(group))
		await settle()
		expect(menuOf(m)).toBe('pen')
		expect(groups(m)).toHaveLength(1)
		// On to the tool: every tool, and no menu left where the arrow was.
		m.send(group.querySelector('.oxidian-drawing-tool')!, 'pointerover', { clientX: 20, clientY: 18 })
		await settle()
		expect(groups(m).length).toBeGreaterThan(1)
		expect(menuOf(m)).toBeNull()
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

describe('the style bar', () => {
	const globals = globalThis as { activeDocument?: unknown }
	const had = globals.activeDocument
	beforeAll(() => void (globals.activeDocument = window.document))
	afterAll(() => void (globals.activeDocument = had))
	afterEach(() => {
		for (const menu of [...MenuStandIn.shown]) menu.hide()
	})

	type Mounted = ReturnType<typeof mounted>
	const mouse = (el: Element, type: 'click' | 'contextmenu') => el.dispatchEvent(new (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent(type, { bubbles: true, cancelable: true }))
	const button = (m: Mounted, label: string) => m.target.querySelector(`.oxidian-drawing-style-bar button[aria-label="${label}"]`)!
	/** Opens a style button's menu; returns a part of it by its label. */
	const opened = async (m: Mounted, label: string) => {
		for (const menu of [...MenuStandIn.shown]) menu.hide()
		// (A button's menu closed a moment ago doesn't open again on a click: `StyleMenus`.)
		await settle(310)
		mouse(button(m, label), 'click')
		return MenuStandIn.shown.at(-1)!.items[0].dom
	}
	/** Picks a choice in a style button's menu. */
	const pick = async (m: Mounted, label: string, choice: string) => {
		mouse((await opened(m, label)).querySelector(`[aria-label="${choice}"]`)!, 'click')
		await settle()
	}
	/** Goes into a style menu's number field: types a number, presses a key, leaves it. */
	const visit = async (m: Mounted, label: string) => {
		const input = (await opened(m, label)).querySelector('input')!
		input.focus()
		return {
			type: (text: string) => {
				input.value = text
				input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input'))
			},
			press: (key: string) => MenuStandIn.shown.at(-1)!.press(key),
			leave: async () => {
				input.blur()
				await settle()
			}
		}
	}
	const undo = async (m: Mounted) => {
		m.root.focus()
		m.key('keydown', 'z', { ctrlKey: true, code: 'KeyZ' })
		await settle()
	}
	const shape = (id: string, over: object = {}) => ({ ...rectangle(id, 100, 100), stroke: 'blue', ...over }) as DrawingElement
	const text = (id: string, over: object = {}) => ({ id, type: 'text', x: 100, y: 300, w: 80, h: 28, text: 'Words', fontSize: 20, stroke: 'default', ...over }) as unknown as DrawingElement

	/** Places a text with the text tool, and types in it. */
	const write = async (m: Mounted, words: string) => {
		m.session.setTool!('text')
		await settle()
		m.at('pointerdown', 500, 500)
		m.at('pointerup', 500, 500)
		await settle()
		const area = m.target.querySelector('textarea')!
		area.value = words
		area.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
		area.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
		await settle()
		return m.saved.at(-1)!.elements.find((el) => el.text === words)!
	}

	test('the pen’s style: opacity follows pressure and the pencil, each drawn as it is saved, its samples with the pencil’s grain', async () => {
		const m = mounted()
		m.session.setTool!('pen')
		await settle()
		await pick(m, 'Pen style', 'Pencil')
		await pick(m, 'Pen style', 'Pressure: fainter where the pen presses lightly (pens only)')
		const menu = await opened(m, 'Pen style')
		const masked = menu.querySelector('[aria-label="Pencil"] [mask]')!
		expect(menu.querySelector(`mask[id="${masked.getAttribute('mask')!.slice(5, -1)}"]`)).not.toBeNull()
		expect(menu.querySelector('[aria-label="Clean"] [mask], [aria-label="Ink"] [mask]')).toBeNull()

		const layers = () => [...m.target.querySelectorAll('.oxidian-drawing-canvas g[mask] path')].map((path) => path.getAttribute('fill-opacity'))
		const pen = (type: string, i: number) => m.send(m.target.querySelector('.oxidian-drawing-canvas')!, type, { pointerType: 'pen', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: 100 + i * 4, clientY: 100 + i, pressure: type === 'pointerup' ? 0 : i / 30 + 0.02 })
		pen('pointerdown', 0)
		for (let i = 1; i <= 30; i++) pen('pointermove', i)
		await settle()
		const live = layers()
		expect(live.length).toBeGreaterThan(10)
		pen('pointerup', 30)
		await settle()
		expect(layers()).toEqual(live)
		const stroke = m.saved.at(-1)!.elements[0] as unknown as { points: number[][] }
		expect(stroke).toMatchObject({ brush: 'pencil', fadeBy: 'pressure', grain: 1, pressure: true })
		expect(stroke.points[0][2]).toBeLessThan(0.3)
		expect(stroke.points.at(-1)![2]).toBeGreaterThan(0.8)

		// Switched off for the stroke, nothing of it is left behind.
		m.session.setTool!('select')
		m.session.select!([(stroke as unknown as { id: string }).id])
		await settle()
		await pick(m, 'Pen style', 'Pressure: fainter where the pen presses lightly (pens only)')
		expect('fadeBy' in m.saved.at(-1)!.elements[0]).toBe(false)
		expect(layers()).toHaveLength(2)
		m.done()
	})

	test('opacity by pressure and width by speed take each other’s place; a stroke without pressure keeps the look it has', async () => {
		const stroke = (id: string, over: object) => ({ id, type: 'stroke', x: 0, y: 0, w: 40, h: 0, points: [[0, 0, 0.2], [40, 0, 0.8]], size: 4, stroke: 'default', ...over }) as unknown as DrawingElement
		const m = mounted([stroke('pen', { pressure: true, widthBy: ['pressure'] }), stroke('fast', { pressure: true, widthBy: ['speed'] }), stroke('finger', { widthBy: ['varied'] })])
		const opacity = 'Pressure: fainter where the pen presses lightly (pens only)'
		m.session.select!(['pen', 'fast', 'finger'])
		await settle()
		await pick(m, 'Pen style', opacity)
		expect(m.now('pen')).toMatchObject({ fadeBy: 'pressure', widthBy: ['pressure'] })
		expect(m.now('fast')).toEqual(stroke('fast', { pressure: true, widthBy: ['speed'] }))
		expect(m.now('finger')).toEqual(stroke('finger', { widthBy: ['varied'] }))
		// The pen's own: speed ticked, the opacity is let go; the opacity ticked, the speed is.
		m.session.select!([])
		m.session.setTool!('pen')
		await settle()
		const on = async (label: string) => (await opened(m, 'Pen style')).querySelector(`[aria-label="${label}"]`)!.getAttribute('aria-checked')
		const speed = 'Speed: thinner where you draw fast'
		if ((await on(opacity)) !== 'true') await pick(m, 'Pen style', opacity)
		await pick(m, 'Pen style', speed)
		expect([await on(opacity), await on(speed)]).toEqual(['false', 'true'])
		await pick(m, 'Pen style', opacity)
		expect([await on(opacity), await on(speed)]).toEqual(['true', 'false'])
		m.done()
	})

	test('a line faded: the text written next is solid, and one selected with it stays as it was', async () => {
		const m = mounted([line([[0, 0], [100, 60]]), text('t')])
		m.session.select!(['line', 't'])
		await settle()
		await pick(m, 'Line colour', 'Red')
		await pick(m, 'Line colour', '40% opacity')
		expect([m.now('line')!.stroke, m.now('t')!.stroke]).toEqual(['red/40', 'default'])
		m.session.select!([])
		expect((await write(m, 'Solid')).stroke).toBe('default')
		m.done()
	})

	test('a text faded: the shape drawn next is solid, and the next text is as faded as it', async () => {
		const m = mounted([text('t')])
		m.session.select!(['t'])
		await settle()
		await pick(m, 'Text colour', '40% opacity')
		expect(m.now('t')!.stroke).toBe('default/40')
		m.session.setTool!('rectangle')
		await settle()
		m.at('pointerdown', 300, 100)
		m.at('pointermove', 380, 180)
		m.at('pointerup', 380, 180)
		await settle()
		expect(m.saved.at(-1)!.elements.at(-1)).toMatchObject({ type: 'rectangle', stroke: 'default' })
		expect((await write(m, 'Faded')).stroke).toBe('default/40')
		m.done()
	})

	test('several faded at once keep their own colours, an icon too', async () => {
		const m = mounted([shape('a'), shape('i', { type: 'icon', icon: 'lucide-star', x: 200, stroke: 'red' }), shape('b', { x: 300, stroke: 'green/80' })])
		m.session.select!(['a', 'i', 'b'])
		await settle()
		await pick(m, 'Line colour', '40% opacity')
		expect(['a', 'i', 'b'].map((id) => m.now(id)!.stroke)).toEqual(['blue/40', 'red/40', 'green/40'])
		m.done()
	})

	test('the text size cleared: each text back to where its kind starts, and nothing left marked as changed', async () => {
		const m = mounted([shape('a', { text: 'A', fontSize: 30 }), shape('b', { x: 200, text: 'B', fontSize: 9 }), text('t', { fontSize: 30 })], {}, { newTextSize: 12 })
		m.session.select!(['a', 'b', 't'])
		await settle()
		expect(button(m, 'Text size').classList.contains('is-active')).toBe(true)
		mouse(button(m, 'Text size'), 'contextmenu')
		await settle()
		expect(['a', 'b', 't'].map((id) => m.now(id)!.fontSize)).toEqual([16, 16, 12])
		expect(button(m, 'Text size').classList.contains('is-active')).toBe(false)

		// One label: the next text still starts at the host's size, not at the label's.
		m.session.select!(['a'])
		await settle()
		mouse(button(m, 'Text size'), 'contextmenu')
		await settle()
		m.session.select!([])
		expect((await write(m, 'Next')).fontSize).toBe(12)
		m.done()
	})

	test('a width typed goes to the shapes and lines selected; with pen strokes alone, it is their pen’s size', async () => {
		const pen = (id: string, over: object = {}) => ({ id, type: 'stroke', x: 100, y: 300, w: 50, h: 1, points: [[0, 0, 0.5], [50, 0, 0.5]], size: 4, stroke: 'default', ...over }) as unknown as DrawingElement
		const m = mounted([shape('a'), pen('p'), pen('h', { y: 400, size: 16, highlighter: true })])
		m.session.select!(['a'])
		await settle()
		let field = await visit(m, 'Line width')
		field.type('0,75')
		field.press('Enter')
		await settle()
		expect(m.now('a')!.strokeWidth).toBe(0.75)
		expect(MenuStandIn.shown).toHaveLength(0)

		m.session.select!(['p', 'h'])
		await settle()
		field = await visit(m, 'Pen size')
		field.type('1.5')
		await field.leave()
		expect([m.now('p')!.size, m.now('h')!.size, m.now('p')!.strokeWidth, m.now('a')!.strokeWidth]).toEqual([1.5, 6, undefined, 0.75])
		m.done()
	})

	test('an arrow’s head is drawn round on a square-ended line too: its tip stops where the line does', () => {
		const m = mounted([{ ...line([[0, 0], [100, 60]]), type: 'arrow', endHead: 'arrow', strokeEdges: 'square' } as DrawingElement])
		const drawn = m.target.querySelector('[data-id="line"] > g')!
		const looks = [drawn, drawn.querySelector('g[transform]')!].map((el) => [el.getAttribute('stroke-linecap'), el.getAttribute('stroke-linejoin')])
		expect(looks).toEqual([['butt', 'miter'], ['round', 'round']])
		m.done()
	})

	test('a size stepped with the arrows, however often, is undone in one step', async () => {
		const m = mounted([text('t')])
		m.session.select!(['t'])
		await settle()
		const field = await visit(m, 'Text size')
		for (let i = 0; i < 3; i++) field.press('ArrowUp')
		await field.leave()
		expect(m.now('t')!.fontSize).toBe(23)
		// (The next visit is its own step.)
		const next = await visit(m, 'Text size')
		next.press('ArrowUp')
		await next.leave()
		expect(m.now('t')!.fontSize).toBe(24)
		MenuStandIn.shown.at(-1)?.hide()
		await undo(m)
		expect(m.now('t')!.fontSize).toBe(23)
		await undo(m)
		expect(m.now('t')!.fontSize).toBe(20)
		m.done()
	})

	test('someone else’s change, an undo or the host’s step between two arrow presses ends the step: undone alone, what came between stays', async () => {
		const between: [string, (m: Mounted) => void, sizes: (number | undefined)[]][] = [
			// (Their 30 is stepped to 31, and comes back with one undo.)
			['theirs', (m) => (m.session.drawing = { ...m.saved.at(-1)!, elements: [text('t', { fontSize: 30 })] }), [31, 30]],
			['undo', (m) => m.target.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!.click(), [21, 20]],
			// (The host's own step is after the first press: undo takes the second press back, not both.)
			['host', (m) => m.session.recordStep!({ undo: () => 'done', redo: () => 'done' } as unknown as HostStep), [22, 21]]
		]
		for (const [name, happens, sizes] of between) {
			const m = mounted([text('t')])
			m.session.select!(['t'])
			await settle()
			const field = await visit(m, 'Text size')
			field.press('ArrowUp')
			await settle()
			happens(m)
			await settle()
			field.press('ArrowUp')
			await field.leave()
			const after = m.now('t')!.fontSize
			MenuStandIn.shown.at(-1)?.hide()
			await undo(m)
			expect([name, after, m.now('t')!.fontSize]).toEqual([name, ...sizes])
			m.done()
		}
	})
})
