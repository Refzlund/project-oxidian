import { describe, expect, test } from 'bun:test'
import { useTestDom, window } from './test-dom'

/*
	The SVG "Copy as image" draws. happy-dom lays nothing out and has no canvas, so the drawing itself (its
	size, its fonts, the PNG) was checked in Chromium: three formulas drawn through `formulaSvg` and
	`pngOf`, each beside a control without the fonts, whose integral and root fell back to the system's
	serif font. Here: what the SVG holds, and that measuring leaves nothing behind.
*/

useTestDom()
const { formulaSvg, svgAround } = await import('./formula-image')

/** The test page's document. */
const doc = () => window.document as unknown as Document

/** A stand-in for the runtime's static drawing: a span holding the LaTeX, and a stylesheet naming itself. */
const drawing = {
	renderStatic: (into: Document, latex: string) => Object.assign(into.createElement('span'), { className: 'ML__latex', textContent: latex }),
	staticStyles: '@font-face{font-family:KaTeX_Main;src:url(data:font/woff2;base64,AAAA)} .ML__latex{content:"<&>"}'
}

/** The SVG's text parsed as XML, failing the test when it isn't well-formed. */
function parsed(svg: string) {
	const xml = new window.DOMParser().parseFromString(svg, 'image/svg+xml')
	expect(xml.querySelector('parsererror')).toBeNull()
	return xml
}

describe('the SVG of a formula', () => {
	test('holds the drawing and its stylesheet in a foreignObject the size given', () => {
		const box = doc().createElement('div')
		box.append(drawing.renderStatic(doc(), 'a<b'))
		const svg = parsed(svgAround(box, drawing.staticStyles, 120, 40))
		const root = svg.documentElement
		expect([root.getAttribute('width'), root.getAttribute('height'), root.getAttribute('viewBox')]).toEqual(['120', '40', '0 0 120 40'])
		const object = root.querySelector('foreignObject')!
		expect([object.getAttribute('width'), object.getAttribute('height')]).toEqual(['120', '40'])
		// The CSS and the maths come back as written: the serializer escaped what XML would misread.
		expect(object.querySelector('style')!.textContent).toBe(drawing.staticStyles)
		expect(object.querySelector('.ML__latex')!.textContent).toBe('a<b')
		expect(object.firstElementChild!.namespaceURI).toBe('http://www.w3.org/1999/xhtml')
		// The drawing on the page stays where it was.
		expect(box.querySelector('.ML__latex')).not.toBeNull()
	})

	test('is drawn at the size asked for, black on white, and leaves nothing on the page', async () => {
		const before = doc().body.childElementCount
		const { svg } = await formulaSvg(drawing, doc(), 'x^2', false, '23px')
		expect(doc().body.childElementCount).toBe(before)
		const xml = parsed(svg)
		expect(xml.querySelector('foreignObject style')!.textContent).toBe(drawing.staticStyles)
		const box = xml.querySelector('foreignObject .ML__latex')!.parentElement!
		const style = box.getAttribute('style')!
		expect(style).toContain('font-size:23px')
		expect(style).toContain('color:#000')
		expect(style).toContain('background:#fff')
		expect(box.textContent).toBe('x^2')
	})

	test('a display formula is drawn as display maths', async () => {
		const asked: boolean[] = []
		const recording = { ...drawing, renderStatic: (into: Document, latex: string, display: boolean) => (asked.push(display), drawing.renderStatic(into, latex)) }
		await formulaSvg(recording, doc(), 'x', true, '16px')
		await formulaSvg(recording, doc(), 'x', false, '16px')
		expect(asked).toEqual([true, false])
	})
})
