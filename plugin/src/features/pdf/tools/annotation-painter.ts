/*
	──────────────────────────────
	  Oxidian's annotations in pictures
	──────────────────────────────
	The `AnnotationPainter` (`pdfjs-pages.ts`) that draws a PDF's companion-note annotations over a page PDF.js
	rendered: *PDF to images* with annotations, and the tools' previews. It reuses the embeds' overlay
	(`embed/layers.ts` places the marks, `embed/overlay.ts` draws them as an SVG), turned into pixels.

	→ KEY: an SVG drawn into a canvas as a picture can't see the page's styles, so the overlay is first laid
	  out in the document, off screen, and every colour, width and opacity it gets from the theme's CSS
	  (named colours are CSS variables) is written onto its elements before it is serialised.
	→ GOTCHA: an SVG picture holding `<foreignObject>` (the overlay's text boxes) would taint the canvas, and a
	  tainted canvas can't be saved: text boxes are redrawn as SVG text, one line per line of text with no
	  wrapping. And it loads nothing from outside itself, so placed pictures (a photographed signature) are
	  written into it as `data:` addresses.
	→ NOTE: pictures use light paper, whatever the theme: a saved page is white like a printed one.
*/

import { arrayBufferToBase64, type App } from 'obsidian'
import { imageFile } from '../../drawings/media'
import { readCompanionFiles } from '../store/companion-files'
import { hasMarks, pageMarks, placedAnnotations, type PageMarks } from '../embed/layers'
import { drawMarks } from '../embed/overlay'
import { paintedLayers, paintPasses, shownBox, viewportGeometry, type ViewportShape } from './annotation-marks'

/** Computed styles copied onto each element of the overlay before it becomes a picture. */
const copiedStyles = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'fill-opacity', 'stroke-opacity'] as const

/**
 * Paints the companion note's annotations of one page over it.
 *
 * @param context - the canvas the page was rendered into, at `viewport`
 */
export async function paintAnnotations(app: App, context: CanvasRenderingContext2D, target: { path: string; page: number; viewport: ViewportShape }): Promise<void> {
	const { companion } = await readCompanionFiles(app.vault, target.path, (file) => app.vault.cachedRead(file), 'skip')
	if (!companion) return
	const marks = pageMarks(placedAnnotations(companion), target.page, viewportGeometry(target.viewport), paintedLayers)
	if (!hasMarks(marks)) return

	const images = await imageData(app, marks, target.path)
	const { under, blended, over } = paintPasses(marks)
	const passes: [PageMarks, GlobalCompositeOperation][] = [
		[under, 'source-over'],
		[blended, 'multiply'],
		[over, 'source-over']
	]
	for (const [pass, blend] of passes) {
		if (!hasMarks(pass)) continue
		const picture = await pictureOf(pass, target.viewport, context.canvas.ownerDocument, images)
		context.save()
		context.globalCompositeOperation = blend
		context.drawImage(picture, 0, 0, context.canvas.width, context.canvas.height)
		context.restore()
	}
}

/** The pictures among the marks as `data:` addresses, by their `src`; one whose file isn't in the vault is left out. */
async function imageData(app: App, marks: PageMarks, pdfPath: string): Promise<Map<string, string>> {
	const sources = new Set(marks.elements.flatMap((el) => (el.type === 'image' && typeof el.src === 'string' ? [el.src] : [])))
	const data = new Map<string, string>()
	for (const src of sources) {
		const file = imageFile(app, src, pdfPath)
		if (!file) continue
		const extension = file.extension.toLowerCase()
		const type = extension === 'svg' ? 'svg+xml' : extension === 'jpg' ? 'jpeg' : extension
		data.set(src, `data:image/${type};base64,${arrayBufferToBase64(await app.vault.readBinary(file))}`)
	}
	return data
}

/** Marks drawn by the embeds' overlay and turned into a picture the size of the rendered page. */
async function pictureOf(marks: PageMarks, viewport: ViewportShape, doc: Document, images: ReadonlyMap<string, string>): Promise<HTMLImageElement> {
	const view = shownBox(viewport)
	const svg = drawMarks(doc, marks, { view, page: { w: view.w, h: view.h }, paperClass: 'oxidian-on-paper theme-light', filter: 'none', imageUrl: (src) => images.get(src) ?? null })
	if (!svg) throw new Error('The overlay drew nothing for marks it was given')
	svg.setAttribute('width', String(viewport.width))
	svg.setAttribute('height', String(viewport.height))

	// Laid out off screen so the theme's styles apply, then made self-contained.
	const host = doc.body.createDiv({ attr: { 'aria-hidden': 'true', style: 'position: fixed; left: -100000px; top: 0; pointer-events: none;' } })
	host.appendChild(svg)
	try {
		inlineStyles(svg)
		replaceTextBoxes(svg, doc)
	} finally {
		host.remove()
	}

	const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }))
	try {
		const picture = new Image()
		picture.src = url
		await picture.decode()
		return picture
	} finally {
		URL.revokeObjectURL(url)
	}
}

/** Writes each element's computed colours, widths and opacity onto it, and drops blending (the canvas blends). */
function inlineStyles(svg: SVGSVGElement): void {
	const view = svg.ownerDocument.defaultView
	if (!view) return
	for (const el of [svg, ...Array.from(svg.querySelectorAll<SVGElement>('*'))]) {
		if (el.closest('foreignObject')) continue
		const computed = view.getComputedStyle(el)
		const inline = copiedStyles.map((name) => `${name}: ${computed.getPropertyValue(name)}`)
		el.setAttribute('style', `${inline.join('; ')}; mix-blend-mode: normal; filter: none`)
	}
}

/** Puts SVG text in place of each text box (`foreignObject`), one line per line, aligned as the box was. */
function replaceTextBoxes(svg: SVGSVGElement, doc: Document): void {
	const view = doc.defaultView
	for (const box of Array.from(svg.querySelectorAll('foreignObject'))) {
		const div = box.firstElementChild as HTMLElement | null
		const lines = (div?.textContent ?? '').split('\n')
		const computed = div && view ? view.getComputedStyle(div) : null
		const size = Number.parseFloat(computed?.fontSize ?? '') || 16
		const align = div?.classList.contains('is-center') ? 'middle' : div?.classList.contains('is-right') ? 'end' : 'start'
		const x = Number(box.getAttribute('x'))
		const w = Number(box.getAttribute('width'))
		const text = doc.createElementNS('http://www.w3.org/2000/svg', 'text')
		text.setAttribute('x', String(align === 'middle' ? x + w / 2 : align === 'end' ? x + w : x))
		text.setAttribute('y', String(Number(box.getAttribute('y')) + size))
		text.setAttribute('text-anchor', align)
		text.setAttribute('style', `fill: ${computed?.color ?? '#000'}; opacity: ${computed?.opacity || '1'}; font-size: ${size}px; font-family: ${computed?.fontFamily ?? 'sans-serif'}`)
		for (const [i, line] of lines.entries()) {
			const span = doc.createElementNS('http://www.w3.org/2000/svg', 'tspan')
			span.setAttribute('x', text.getAttribute('x') ?? '0')
			if (i) span.setAttribute('dy', String(size * 1.3))
			span.textContent = line
			text.appendChild(span)
		}
		box.replaceWith(text)
	}
}
