import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import type { DrawingElement } from '@oxidian/drawing/model'
import { drawMarks, type OverlayOptions } from './overlay'

/*
	A text box in a PDF embed: its source as plain text, at its saved box. A text box sized to its text was
	measured as the editor renders it (Markdown, maths typeset, another font), so its source isn't wrapped or cut
	at that size; a fixed-width one still wraps and is cut at its box.
*/

const options: OverlayOptions = { view: { x: 0, y: 0, w: 600, h: 800 }, page: { w: 600, h: 800 }, paperClass: 'oxidian-on-paper theme-light', filter: 'none', imageUrl: () => null }

/** The foreign object and text of the one text box drawn. */
function drawn(el: DrawingElement) {
	const doc = new Window().document as unknown as Document
	const svg = drawMarks(doc, { highlights: [], covers: [], elements: [el], bookmarks: [] }, options)!
	const object = svg.querySelector('foreignObject')!
	return { object, div: object.querySelector('div')! }
}

describe('a text box in an embed', () => {
	const box = { id: 't', type: 'text', x: 10, y: 20, w: 60, h: 28, text: '$\\frac{a}{b} + c =$', fontSize: 20 } as DrawingElement

	test('sized to its text: laid out unwrapped and shown past its box, never cut', () => {
		const { object, div } = drawn({ ...box, autoSize: true })
		expect(div.classList.contains('is-auto')).toBe(true)
		expect(object.getAttribute('overflow')).toBe('visible')
		expect(div.textContent).toBe('$\\frac{a}{b} + c =$')
	})

	test('with a fixed width: wrapped and cut at its box, as before', () => {
		const { object, div } = drawn(box)
		expect(div.classList.contains('is-auto')).toBe(false)
		expect(object.getAttribute('overflow')).toBeNull()
		expect([object.getAttribute('width'), object.getAttribute('height')]).toEqual(['60', '28'])
	})

	test('the stylesheet lays such a box out a line per line, as wide as its longest, uncut', async () => {
		const css = (await Bun.file(join(import.meta.dir, '../../../../styles.css')).text()).replace(/\r\n/g, '\n')
		const rule = css.slice(css.indexOf('.oxidian-pdf-embed-text.is-auto {'))
		const body = rule.slice(0, rule.indexOf('}'))
		for (const line of ['width: max-content;', 'overflow: visible;', 'white-space: pre;']) expect(body).toContain(line)
	})
})
