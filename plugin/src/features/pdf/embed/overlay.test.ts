import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import type { DrawingElement } from '@oxidian/drawing/model'
import { arcPathD } from '../../drawings/ellipse-arc'
import { closedPathD } from '../../drawings/polygon'
import { drawMarks, type OverlayOptions } from './overlay'

/*
	A text box in a PDF embed: its source as plain text, at its saved box. A text box sized to its text was
	measured as the editor renders it (Markdown, maths typeset, another font), so its source isn't wrapped or cut
	at that size; a fixed-width one still wraps and is cut at its box, unless it shows a value: its box was made for
	what was typed, so it gets the height of its text as laid out, as in the view.
*/

const options: OverlayOptions = { view: { x: 0, y: 0, w: 600, h: 800 }, page: { w: 600, h: 800 }, paperClass: 'oxidian-on-paper theme-light', filter: 'none', imageUrl: () => null }

/** The foreign object and text of the one text box drawn. */
function drawn(el: DrawingElement) {
	const doc = new Window().document as unknown as Document
	const svg = drawMarks(doc, { highlights: [], covers: [], elements: [el], bookmarks: [] }, options)!
	const object = svg.querySelector('foreignObject')!
	return { object, div: object.querySelector('div')! }
}

describe('lines and faded texts in an embed', () => {
	/** The element's first line, as the overlay's SVG has it. */
	const attributes = (el: object, ...names: string[]) => {
		const doc = new Window().document as unknown as Document
		const svg = drawMarks(doc, { highlights: [], covers: [], elements: [{ id: 'l', x: 0, y: 0, w: 10, h: 0, points: [[0, 0], [10, 0]], ...el } as unknown as DrawingElement], bookmarks: [] }, options)!
		const drawn = svg.querySelector('.oxidian-pdf-embed-elements > g > *')!
		return names.map((name) => drawn.getAttribute(name))
	}

	test('their width, dashes, ends and corners are the editor\'s', () => {
		const names = ['stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray']
		expect(attributes({ type: 'line', strokeWidth: 0.25 }, ...names)).toEqual(['0.25', 'round', 'round', null])
		expect(attributes({ type: 'line', strokeWidth: 4, strokeEdges: 'square', strokeStyle: 'dotted' }, ...names)).toEqual(['4', 'butt', 'miter', '4.1 6'])
		expect(attributes({ type: 'diamond', strokeEdges: 'square' }, ...names)).toEqual(['2', 'butt', 'miter', null])
	})

	test('an arrow\'s head is round on a square-ended line too, so its tip stops where the line does', () => {
		const doc = new Window().document as unknown as Document
		const arrow = { id: 'a', type: 'arrow', x: 0, y: 0, w: 10, h: 0, points: [[0, 0], [10, 0]], strokeEdges: 'square' } as unknown as DrawingElement
		const drawn = [...drawMarks(doc, { highlights: [], covers: [], elements: [arrow], bookmarks: [] }, options)!.querySelectorAll('polyline')]
		expect(drawn.map((el) => [el.getAttribute('stroke-linecap'), el.getAttribute('stroke-linejoin')])).toEqual([['butt', 'miter'], ['round', 'round']])
	})

	test('a faded text is faded as a whole, and a faded shape\'s label isn\'t', () => {
		const style = (el: object) => drawn({ id: 't', x: 0, y: 0, w: 10, h: 10, text: 'a', ...el } as DrawingElement).div.style
		expect([style({ type: 'text', stroke: '#112233/40' }).opacity, style({ type: 'rectangle', stroke: '#112233/40' }).opacity]).toEqual(['0.4', ''])
	})
})

describe('a picture in an embed', () => {
	/** The picture drawn, and what clips it. */
	function picture(more: object) {
		const doc = new Window().document as unknown as Document
		const el = { id: 'p', type: 'image', src: 'Cat.png', x: 100, y: 200, w: 60, h: 40, ...more } as unknown as DrawingElement
		const image = drawMarks(doc, { highlights: [], covers: [], elements: [el], bookmarks: [] }, { ...options, imageUrl: (src) => `url:${src}` })!.querySelector('image')!
		const place = (of: Element) => ['x', 'y', 'width', 'height'].map((name) => Number(of.getAttribute(name)))
		const group = image.closest('g')!
		return { image, place: place(image), box: image.parentElement!.tagName === group.tagName ? null : place(image.parentElement!), clips: image.parentElement!.tagName, turned: group.getAttribute('transform'), opacity: group.getAttribute('opacity') }
	}

	test('a cropped one shows its part alone, unstretched: the whole picture where it lies, seen through its box', () => {
		const shown = picture({ crop: [0.5, 0.25, 0.25, 0.5] })
		expect([shown.clips.toLowerCase(), shown.box, shown.place]).toEqual(['svg', [100, 200, 60, 40], [-120, -20, 240, 80]])
		expect(shown.image.getAttribute('href')).toBe('url:Cat.png')
	})

	test('turned and see-through, box and picture are so together, and one that is ink stays ink', () => {
		const { box, turned, opacity, image } = picture({ crop: [0, 0, 0.5, 1], angle: 30, opacity: 0.4, ink: true })
		expect([box, turned, opacity, image.getAttribute('class')]).toEqual([[100, 200, 60, 40], 'rotate(30 130 220)', '0.4', 'oxidian-ink-picture'])
	})

	test('one that isn’t cropped, or whose crop makes no sense, fills its box', () => {
		for (const crop of [undefined, [0, 0, 1, 1], [0, 0, 0, 1]]) {
			const { box, place } = picture({ crop })
			expect([box, place]).toEqual([null, [100, 200, 60, 40]])
		}
	})
})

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

	/** The box showing a value, laid out at a size, and given it. */
	function valued(el: DrawingElement, laidOut: { w: number; h: number }, shown = 'A value of more words than were typed') {
		const doc = new Window().document as unknown as Document
		const svg = drawMarks(doc, { highlights: [], covers: [], elements: [el], bookmarks: [] }, {
			...options,
			text: () => shown,
			fits: (div, fit) => {
				Object.defineProperties(div, { offsetWidth: { value: laidOut.w }, offsetHeight: { value: laidOut.h } })
				fit()
			}
		})!
		const object = svg.querySelector('foreignObject')!
		const at = (...names: string[]) => names.map((name) => object.getAttribute(name))
		return { div: object.querySelector('div')!, overflow: object.getAttribute('overflow'), box: at('x', 'y', 'width', 'height').map(Number), turned: object.parentElement!.getAttribute('transform') }
	}

	test('with a fixed width and a value: never cut, as tall as its lines, its top left and width kept', () => {
		const { div, overflow, box: size, turned } = valued(box, { w: 60, h: 112 })
		expect([div.classList.contains('is-tall'), overflow, turned]).toEqual([true, 'visible', null])
		expect(size).toEqual([10, 20, 60, 112])
		// (A shorter value's box is as short as it, but never under one line.)
		expect(valued({ ...box, h: 112 } as DrawingElement, { w: 60, h: 10 }).box).toEqual([10, 20, 60, 28])
	})

	test('a turned one turns about the middle of the size it is given, as in the view', () => {
		expect(valued({ ...box, angle: 30 } as DrawingElement, { w: 60, h: 112 }).turned).toBe('rotate(30 40 76)')
		expect(valued({ ...box, angle: 30, autoSize: true } as DrawingElement, { w: 199, h: 28 }).turned).toBe('rotate(30 110 34)')
		// (Not laid out yet: about its stored one.)
		expect(valued({ ...box, h: 56, angle: 30 } as DrawingElement, { w: 0, h: 0 }).turned).toBe('rotate(30 40 48)')
	})

	test('one whose Markdown marks alone are taken away keeps the size the view gave it', () => {
		const { div, box: size, turned } = valued({ ...box, h: 64, angle: 180, text: '**First**\n\nSecond' } as DrawingElement, { w: 60, h: 84 }, 'First\n\nSecond')
		expect([div.textContent, div.classList.contains('is-tall')]).toEqual(['First\n\nSecond', false])
		expect([size, turned]).toEqual([[10, 20, 60, 64], 'rotate(180 40 52)'])
		// (Nor does an `=` make it one that shows a value.)
		expect(valued({ ...box, angle: 180, text: '**a = b**' } as DrawingElement, { w: 60, h: 56 }, 'a = b').turned).toBe('rotate(180 40 34)')
	})

	test('a shape’s label with a value stays cut at its shape', () => {
		const { div, overflow } = valued({ ...box, type: 'rectangle' } as DrawingElement, { w: 60, h: 112 })
		expect([div.classList.contains('is-tall'), overflow]).toEqual([false, null])
	})

	test('the stylesheet lets one with a value grow, its lines as far apart as the view’s', async () => {
		const css = (await Bun.file(join(import.meta.dir, '../../../../styles.css')).text()).replace(/\r\n/g, '\n')
		const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split('}')[0]
		for (const line of ['height: auto;', 'overflow: visible;']) expect(rule('.oxidian-pdf-embed-text.is-tall')).toContain(line)
		const lineHeight = /line-height: [\d.]+/.exec(rule('.oxidian-drawing-text,\n.oxidian-drawing-label'))![0]
		expect(rule('.oxidian-pdf-embed-text')).toContain(lineHeight)
	})

	test('the stylesheet lays one sized to its text out a line per line, as wide as its longest, uncut', async () => {
		const css = (await Bun.file(join(import.meta.dir, '../../../../styles.css')).text()).replace(/\r\n/g, '\n')
		const rule = css.slice(css.indexOf('.oxidian-pdf-embed-text.is-auto {'))
		const body = rule.slice(0, rule.indexOf('}'))
		for (const line of ['width: max-content;', 'overflow: visible;', 'white-space: pre;']) expect(body).toContain(line)
	})
})

/*
	The drawing editor's newer shapes in an embed, drawn with the editor's own path data (`drawings/ellipse-arc.ts`,
	`drawings/polygon.ts`), so what an embed shows is what the view shows.
*/
describe('slices, closed lines and sticky notes in an embed', () => {
	/** The one element drawn, as the overlay's SVG has it. */
	function shape(el: DrawingElement) {
		const doc = new Window().document as unknown as Document
		const svg = drawMarks(doc, { highlights: [], covers: [], elements: [el], bookmarks: [] }, options)!
		return svg.querySelector('.oxidian-pdf-embed-elements > g > *')!
	}

	test('a wedge: the editor’s outline at its box, filled', () => {
		const path = shape({ id: 'w', type: 'ellipse', x: 10, y: 20, w: 100, h: 50, arcFrom: 300, arcSweep: 200, fill: 'red' } as DrawingElement)
		expect(path.tagName.toLowerCase()).toBe('path')
		expect(path.getAttribute('d')).toBe(arcPathD(100, 50, 300, 200, false))
		expect(path.getAttribute('transform')).toBe('translate(10 20)')
		expect(path.getAttribute('fill')).not.toBe('none')
	})

	test('an arc: only the curve, never filled', () => {
		const path = shape({ id: 'a', type: 'ellipse', x: 10, y: 20, w: 100, h: 50, arcFrom: 0, arcSweep: 90, arcOpen: true, fill: 'red' } as DrawingElement)
		expect(path.getAttribute('d')).toBe(arcPathD(100, 50, 0, 90, true))
		expect(path.getAttribute('fill')).toBe('none')
	})

	test('a whole ellipse is still an ellipse', () => {
		expect(shape({ id: 'e', type: 'ellipse', x: 10, y: 20, w: 100, h: 50, arcSweep: 360 } as DrawingElement).tagName.toLowerCase()).toBe('ellipse')
	})

	test('a closed line: the editor’s polygon, filled by the even-odd rule', () => {
		const path = shape({ id: 'p', type: 'line', x: 10, y: 20, w: 80, h: 60, closed: true, points: [[0, 0], [80, 0], [40, 60]], fill: 'blue' } as unknown as DrawingElement)
		expect(path.tagName.toLowerCase()).toBe('path')
		expect(path.getAttribute('d')).toBe(closedPathD([{ x: 10, y: 20 }, { x: 90, y: 20 }, { x: 50, y: 80 }]))
		expect(path.getAttribute('fill-rule')).toBe('evenodd')
		expect(path.getAttribute('fill')).not.toBe('none')
	})

	test('a sticky note: filled, with no outline', () => {
		const rect = shape({ id: 'n', type: 'rectangle', sticky: true, x: 0, y: 0, w: 200, h: 200, fill: 'yellow', strokeWidth: 0 } as DrawingElement)
		expect(rect.getAttribute('stroke-width')).toBe('0')
		expect(rect.getAttribute('fill')).not.toBe('none')
	})
})

test('highlights are drawn over the moved parts of pages, whose paper may hide them, and under the drawings after those', () => {
	const box = { x: 0, y: 0, w: 10, h: 10 }
	const part = { id: 'p', type: 'piece', ...box, from: { page: 1, map: 0, rect: [0, 0, 10, 10] }, paper: '#1b4f8a' } as unknown as DrawingElement
	const shape = (id: string) => ({ id, type: 'rectangle', ...box }) as DrawingElement
	const doc = new Window().document as unknown as Document
	const svg = drawMarks(doc, { highlights: [{ id: 'h', box, color: 'yellow', style: 'highlight' }], covers: [], elements: [shape('under'), part, shape('over')], bookmarks: [] }, { ...options, piece: () => {} })!
	// (A part is two elements: its paper, and what's over that.)
	expect([...svg.children].map((el) => [el.getAttribute('class'), el.children.length])).toEqual([
		['oxidian-pdf-embed-elements', 3],
		['oxidian-pdf-embed-highlight', 0],
		['oxidian-pdf-embed-elements', 1]
	])
})
