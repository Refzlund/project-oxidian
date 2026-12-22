import { expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { onPages } from './on-pages'

/*
	The pages or a control over them (`on-pages.ts`), on an editor element laid out as the PDF view lays it out:
	the canvas and the background with the pages in it, and the controls beside them.
*/

/** A PDF view's editor element: the pages, the controls over them, and a layer added over the canvas later. */
function view() {
	const el = doc.body.createDiv({ cls: 'oxidian-pdf-editor' })
	const editor = el.createDiv({ cls: 'oxidian-drawing-editor' })
	const background = editor.createDiv({ cls: 'oxidian-drawing-background' })
	const page = background.createDiv({ cls: 'oxidian-pdf-pages' }).createDiv({ cls: 'oxidian-pdf-page' })
	const text = page.createDiv({ cls: 'oxidian-pdf-text' }).createSpan({ text: 'Energy' })
	const field = page.createDiv({ cls: 'annotationLayer' }).createEl('input')
	const canvas = editor.createDiv({ cls: 'oxidian-drawing-canvas' })
	const drawn = canvas.createDiv({ cls: 'oxidian-drawing-shape' })
	const typing = canvas.createDiv({ cls: 'oxidian-drawing-textbox' })
	const toolbar = editor.createDiv({ cls: 'oxidian-drawing-toolbar', attr: { role: 'toolbar' } })
	const tool = toolbar.createEl('button')
	const pill = editor.createDiv({ cls: 'oxidian-drawing-corner' }).createDiv({ cls: 'oxidian-pdf-page-label' })
	const swatch = el.createDiv({ cls: 'oxidian-pdf-popup' }).createDiv()
	const knob = el.createDiv({ cls: 'oxidian-pdf-handles' }).createDiv({ cls: 'oxidian-pdf-handle' }).createDiv({ cls: 'oxidian-pdf-handle-knob' })
	const pin = editor.createDiv({ cls: 'oxidian-comments-layer' }).createDiv({ cls: 'oxidian-comment-pin' })
	return { el, background, text, field, canvas, drawn, typing, tool, toolbar, pill, swatch, knob, pin }
}

test('the canvas, what it draws, the pages and their text are the pages', () => {
	const { background, text, canvas, drawn, el } = view()
	for (const target of [background, text, canvas, drawn]) expect(onPages(target)).toBe(true)
	el.remove()
})

test('a control is not: a tool, the toolbar between its tools, the page pill, the pop-up, a handle, a form’s field, a text box being typed', () => {
	const { tool, toolbar, pill, swatch, knob, field, typing, el } = view()
	for (const target of [tool, toolbar, pill, swatch, knob, field, typing]) expect(onPages(target)).toBe(false)
	el.remove()
})

test('nor is a layer over the canvas no list names (comment pins), nor no element at all', () => {
	const { pin, el } = view()
	expect(onPages(pin)).toBe(false)
	expect(onPages(null)).toBe(false)
	expect(onPages(doc.defaultView as unknown as EventTarget)).toBe(false)
	el.remove()
})
