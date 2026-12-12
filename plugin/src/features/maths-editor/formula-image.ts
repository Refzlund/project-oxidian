/*
	──────────────────────────────
	     A formula as an image
	──────────────────────────────
	"Copy as image" in a field's menu: the formula as a PNG, for pasting into a document, a chat or a
	slide. It is MathLive's static drawing, the one Live Preview shows, put into an SVG's `foreignObject`
	with the stylesheets it needs, then drawn onto a canvas at twice the screen's scale or more.

	→ KEY: an SVG used as an image loads nothing from outside itself, so the fonts must be inside it: the
	  runtime's `staticStyles` has them as `data:` URLs (`virtual:mathlive-css`). Every MathLive font goes in,
	  not only those the formula uses; the SVG is drawn and thrown away at once, so its size costs a moment.
	→ NOTE: black on white, whatever the theme: the image goes to pages whose background isn't known, and
	  black on white reads on any of them. `\text{…}` is drawn in the system's serif font, not the note's.
*/

import type { MathRuntime } from './mathlive-runtime'

/** The XHTML namespace, which a `foreignObject`'s content must be in. */
const xhtml = 'http://www.w3.org/1999/xhtml'

/** An SVG drawing of a formula, and its size in CSS pixels. */
export interface FormulaSvg {
	/** The SVG's text. */
	svg: string
	width: number
	height: number
}

/**
 * @description The style of the box a formula is drawn in, the same for measuring it and in the image.
 * @param fontSize - the formula's font size, as CSS (the field's own, so the image is the size it shows)
 */
const boxStyle = (fontSize: string) =>
	`display:inline-block;box-sizing:border-box;padding:0.3em 0.4em;font-size:${fontSize};line-height:normal;color:#000;background:#fff;white-space:nowrap`

/**
 * @description An SVG holding a drawing in a `foreignObject`, with the stylesheet it needs.
 * @param drawing - the box with the drawn formula (its markup is copied, not moved)
 * @param css - the stylesheet the drawing needs, fonts included
 * @param width - the SVG's width in CSS pixels
 * @param height - its height
 * @returns the SVG's text: well-formed XML
 */
export function svgAround(drawing: Element, css: string, width: number, height: number): string {
	const markup = new (drawing.ownerDocument.defaultView as Window & typeof globalThis).XMLSerializer().serializeToString(drawing)
	// Escaped here, not by the serializer: a serializer may write a `<style>`'s text raw, as HTML does
	// (happy-dom's does), and in XML a `<` or `&` there would end the SVG.
	const style = css.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${height}"><div xmlns="${xhtml}"><style>${style}</style>${markup}</div></foreignObject></svg>`
}

/**
 * @description Draws a formula as an SVG (see the file note). Side effect: the drawing is put on the page,
 * out of sight, for as long as measuring it takes.
 * @param runtime - MathLive's static drawing and its stylesheets
 * @param doc - the document of the window the formula is in (its fonts are loaded there)
 * @param latex - the formula, as the note writes it
 * @param display - whether it is display maths
 * @param fontSize - the size to draw it at, as CSS
 */
export async function formulaSvg(runtime: Pick<MathRuntime, 'renderStatic' | 'staticStyles'>, doc: Document, latex: string, display: boolean, fontSize: string): Promise<FormulaSvg> {
	const box = doc.createElement('div')
	box.setAttribute('style', boxStyle(fontSize))
	box.append(runtime.renderStatic(doc, latex, display))
	// Measured where the fonts are already loaded: the image is laid out exactly as here.
	const measured = doc.createElement('div')
	measured.setAttribute('style', 'position:fixed;left:-100000px;top:0;visibility:hidden')
	measured.append(box)
	doc.body.append(measured)
	try {
		await doc.fonts?.ready
		const bounds = box.getBoundingClientRect()
		const width = Math.ceil(bounds.width)
		const height = Math.ceil(bounds.height)
		return { svg: svgAround(box, runtime.staticStyles, width, height), width, height }
	} finally {
		measured.remove()
	}
}

/**
 * @description Draws an SVG onto a canvas, as a PNG.
 * @param image - the SVG and its size
 * @param win - the window to draw in
 * @returns the PNG
 * @throws Error when the SVG can't be decoded, or the canvas gives no PNG
 */
export async function pngOf(image: FormulaSvg, win: Window & typeof globalThis): Promise<Blob> {
	const scale = Math.max(2, win.devicePixelRatio)
	const drawn = new win.Image()
	drawn.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(image.svg)}`
	await drawn.decode()
	const canvas = win.document.createElement('canvas')
	canvas.width = Math.ceil(image.width * scale)
	canvas.height = Math.ceil(image.height * scale)
	const context = canvas.getContext('2d')
	if (!context) throw new Error('No 2D canvas to draw the formula on')
	context.scale(scale, scale)
	context.drawImage(drawn, 0, 0)
	return new Promise((resolve, reject) => canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('The canvas gave no PNG'))), 'image/png'))
}
