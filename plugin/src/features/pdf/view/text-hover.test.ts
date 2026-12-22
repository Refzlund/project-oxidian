import { describe, expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import type { DrawingElement } from '../../drawings/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import type { PageText } from '../render/page-text'
import type { OpenedPdf } from './opened-pdf.svelte'
import { forgetTextBoxes, TextHover } from './text-hover'

const view = doc.defaultView as unknown as typeof globalThis

/** Listens as Obsidian's `Component.registerDomEvent` does. */
const owner = { registerDomEvent: (target: EventTarget, type: string, fn: EventListener, options?: AddEventListenerOptions) => target.addEventListener(type, fn, options) } as unknown as Component

/** "Energy" on page 1 at (100, 700), 12 pt type: its run covers x 100–136, y 697–712. */
const energy: PageText = { text: 'Energy', runs: [{ start: 0, end: 6, item: { str: 'Energy', dir: 'ltr', transform: [12, 0, 0, 12, 100, 700], width: 36, height: 12, fontName: 'f', hasEOL: false } }] }

/**
 * A PDF view's editor element with a page's text layer and the editor's canvas in it, the hover listening; the
 * world is page 1's display space (y down from its top, 792 pt high), and client pixels are world points.
 */
function setup() {
	const el = doc.body.createDiv({ cls: 'oxidian-pdf-editor' })
	const span = el.createDiv({ cls: 'textLayer oxidian-pdf-text' }).createSpan({ text: 'Energy' })
	const canvas = el.createDiv({ cls: 'oxidian-drawing-canvas' })
	const selected: string[][] = []
	const session = { activeTool: 'select', camera: { x: 0, y: 0, zoom: 1 }, select: (ids: string[]) => selected.push(ids) }
	let elements: DrawingElement[] = []
	const opened = { texts: { text: async () => energy } } as unknown as OpenedPdf
	new TextHover(el, {
		opened: () => opened,
		session: session as unknown as DrawingSession,
		worldAt: (x, y) => ({ x, y }),
		pageAt: (world) => ({ page: 1, point: { x: world.x, y: 792 - world.y } }),
		elements: () => elements
	}).listen(owner)
	const move = (x: number, y: number) => canvas.dispatchEvent(new view.PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }))
	const press = (target: Element) => target.dispatchEvent(new view.PointerEvent('pointerdown', { bubbles: true }))
	return { el, span, canvas, session, selected, move, press, opened, setElements: (list: DrawingElement[]) => (elements = list) }
}

test('the pointer over text, away from shapes, lets presses through to it; elsewhere it does not', async () => {
	const { el, move, session, setElements } = setup()
	move(110, 87)
	// (The page's text is read on the first hover.)
	await Promise.resolve()
	move(110, 87)
	expect(el.hasClass('is-over-text')).toBe(true)
	move(300, 87)
	expect(el.hasClass('is-over-text')).toBe(false)
	// A shape near the words keeps its presses (its edges can be grabbed).
	setElements([{ id: 's', type: 'rectangle', x: 112, y: 80, w: 40, h: 20 } as DrawingElement])
	move(110, 87)
	expect(el.hasClass('is-over-text')).toBe(false)
	setElements([])
	// Another tool than the pointer: the editor's.
	session.activeTool = 'pen'
	move(110, 87)
	expect(el.hasClass('is-over-text')).toBe(false)
	el.remove()
})

test('words recognised on a page the pointer was over before are found once its old boxes are forgotten', async () => {
	const { el, move, opened } = setup()
	const read = opened as unknown as { texts: { text(): Promise<PageText> } }
	read.texts.text = async () => ({ text: '', runs: [] })
	move(110, 87)
	await Promise.resolve()
	move(110, 87)
	expect(el.hasClass('is-over-text')).toBe(false)
	read.texts.text = async () => energy
	forgetTextBoxes(opened, 1)
	move(110, 87)
	await Promise.resolve()
	move(110, 87)
	expect(el.hasClass('is-over-text')).toBe(true)
	el.remove()
})

test('a control over the text (the selection pop-up) is no text: its presses stay its own', async () => {
	const { el, move } = setup()
	const swatch = el.createDiv({ cls: 'oxidian-pdf-popup' }).createDiv()
	move(110, 87)
	await Promise.resolve()
	swatch.dispatchEvent(new view.PointerEvent('pointermove', { bubbles: true, clientX: 110, clientY: 87 }))
	expect(el.hasClass('is-over-text')).toBe(false)
	el.remove()
})

test('a press let through to the text lets go of the shapes selected in the editor', () => {
	const { el, span, canvas, selected, press } = setup()
	el.addClass('is-over-text')
	press(span)
	expect(selected).toEqual([[]])
	// A press on the canvas (on shapes), or on the text while the canvas takes presses, is the editor's.
	press(canvas)
	el.removeClass('is-over-text')
	press(span)
	expect(selected).toEqual([[]])
	el.remove()
})

describe('Alt held: the canvas takes every press, so Alt and the middle button zoom over text too', () => {
	const key = (type: 'keydown' | 'keyup', init: KeyboardEventInit = {}) => view.dispatchEvent(new view.KeyboardEvent(type, { key: 'Alt', altKey: type === 'keydown', ...init }))

	test('Alt pressed where the pointer rests over text takes the text’s presses back; let go, they go to the text again', async () => {
		const { el, move } = setup()
		move(110, 87)
		await Promise.resolve()
		move(110, 87)
		expect(el.hasClass('is-over-text')).toBe(true)
		key('keydown')
		expect(el.hasClass('is-over-text')).toBe(false)
		expect(el.hasClass('is-alt-held')).toBe(true)
		// (Held down, the key repeats: nothing changes.)
		key('keydown', { repeat: true })
		expect(el.hasClass('is-alt-held')).toBe(true)
		key('keyup')
		expect(el.hasClass('is-over-text')).toBe(true)
		expect(el.hasClass('is-alt-held')).toBe(false)
		el.remove()
	})

	test('moving over text with Alt down keeps presses in the canvas; another key changes nothing', async () => {
		const { el, canvas, move } = setup()
		move(110, 87)
		await Promise.resolve()
		canvas.dispatchEvent(new view.PointerEvent('pointermove', { bubbles: true, clientX: 110, clientY: 87, altKey: true }))
		expect(el.hasClass('is-over-text')).toBe(false)
		expect(el.hasClass('is-alt-held')).toBe(true)
		move(110, 87)
		expect(el.hasClass('is-over-text')).toBe(true)
		expect(el.hasClass('is-alt-held')).toBe(false)
		view.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }))
		expect(el.hasClass('is-over-text')).toBe(true)
		el.remove()
	})

	test('while a button is held, Alt leaves the press with what it started; on release it counts again', async () => {
		const { el, span, move } = setup()
		move(110, 87)
		await Promise.resolve()
		move(110, 87)
		span.dispatchEvent(new view.PointerEvent('pointerdown', { bubbles: true, buttons: 1 }))
		key('keydown')
		expect(el.hasClass('is-over-text')).toBe(true)
		view.dispatchEvent(new view.PointerEvent('pointerup', { bubbles: true, buttons: 0, altKey: true }))
		expect(el.hasClass('is-over-text')).toBe(false)
		expect(el.hasClass('is-alt-held')).toBe(true)
		key('keyup')
		el.remove()
	})

	test('the window losing the focus lets Alt go (its release is heard elsewhere)', async () => {
		const { el, move } = setup()
		move(110, 87)
		await Promise.resolve()
		move(110, 87)
		key('keydown')
		view.dispatchEvent(new view.Event('blur'))
		expect(el.hasClass('is-alt-held')).toBe(false)
		expect(el.hasClass('is-over-text')).toBe(true)
		el.remove()
	})

	test('the wiring: the CSS hands Alt’s presses to the canvas, the view listens, and the canvas zooms on them, under a text tool too', async () => {
		const css = (await Bun.file(new URL('../../../../styles.css', import.meta.url)).text()).replace(/\s+/g, ' ')
		expect(css).toContain('.oxidian-pdf-editor.is-alt-held .oxidian-drawing-editor.is-pass-through > .oxidian-drawing-canvas { pointer-events: auto; }')
		expect(css).toContain('.oxidian-pdf-editor.is-alt-held .oxidian-pdf-text { pointer-events: none; }')
		// (Later in the file than the rule that lets a text tool's presses through to the text, which it overrides.)
		expect(css.indexOf('.oxidian-pdf-editor.is-alt-held .oxidian-pdf-text')).toBeGreaterThan(css.indexOf('.oxidian-pdf-pages.is-selecting-text .oxidian-pdf-text'))
		// The PDF view listens on its editor element, and the canvas zooms on Alt and the middle button.
		const viewSource = await Bun.file(new URL('./pdf-view.ts', import.meta.url)).text()
		expect(viewSource).toMatch(/this\.#textHover = new TextHover\(this\.#editor,/)
		expect(viewSource).toContain('this.#textHover.listen(this)')
		const drawing = await Bun.file(new URL('../../drawings/Drawing.svelte', import.meta.url)).text()
		expect(drawing).toContain("const zoomsByDrag = (e: PointerEvent) => e.button === 1 && e.altKey && e.pointerType === 'mouse'")
		expect(drawing).toContain('if (zoomsByDrag(e)) {')
		// (Under a text tool, whose presses pass through, the canvas still zooms on the ones Alt hands it.)
		expect(drawing).toContain('if (hostTool?.passThrough && !zoomsByDrag(e)) return')
	})
})
