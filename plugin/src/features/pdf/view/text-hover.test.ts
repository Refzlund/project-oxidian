import { expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import type { DrawingElement } from '../../drawings/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import type { PageText } from '../render/page-text'
import type { OpenedPdf } from './opened-pdf.svelte'
import { TextHover } from './text-hover'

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
	return { el, span, canvas, session, selected, move, press, setElements: (list: DrawingElement[]) => (elements = list) }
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
