/*
	──────────────────────────────
	  Oxidian's annotations in pictures
	──────────────────────────────
	How the `AnnotationPainter` (`painter.ts`) draws a PDF's companion-note annotations over a page PDF.js
	rendered: *PDF to images* with annotations, and the tools' previews. It reuses the embeds' overlay
	(`embed/layers.ts` places the marks, `embed/overlay.ts` draws them as an SVG), turned into pixels.

	→ KEY: an SVG drawn into a canvas as a picture can't see the page's styles, so the overlay is first laid
	  out in the document, off screen, and every colour, width and opacity it gets from the theme's CSS
	  (named colours are CSS variables) is written onto its elements before it is serialised.
	→ GOTCHA: an SVG picture holding `<foreignObject>` (the overlay's text boxes) would taint the canvas, and a
	  tainted canvas can't be saved: text boxes are redrawn as SVG text, their lines wrapped
	  here. And it loads nothing from outside itself, so placed pictures (a photographed signature) are written
	  into it as `data:` addresses.
	→ KEY: parts of pages moved elsewhere aren't marks: they're drawn from the PDF itself, onto the page
	  (`render/piece-picture.ts`).
	→ NOTE: pictures use light paper, whatever the theme: a saved page is white like a printed one.
*/

import { arrayBufferToBase64, type App } from 'obsidian'
import { imageFile } from '../../drawings/media'
import type { Annotation } from '../core/types'
import { readCompanionFiles } from '../store/companion-files'
import { displayMatrix, multiplyMatrix, type Matrix } from '../core/coords'
import { coversOriginal, mappedRect, placedPieces } from '../core/pieces'
import { hasMarks, pageMarks, placedAnnotations, type PageMarks } from '../embed/layers'
import { drawMarks } from '../embed/overlay'
import { factsOf } from '../embed/picture'
import { loadPdfLib } from '../render/pdfjs'
import type { PdfDocument } from '../render/pdfjs-types'
import { drawPiecesOnto, PiecePicture } from '../render/piece-picture'
import type { ShownText } from '../save/save-context'
import { mayShowValue } from '../text-values/note'
import type { TextElement } from '../text-values/shown'
import { wrapLines } from '../write/wrap'
import { paintedLayers, paintPasses, shownBox, viewportGeometry, type ViewportShape } from './annotation-marks'
import type { ReadMarks } from './pdfjs-pages'

/** What a page's marks hold, by the element. */
interface MarkContent {
	/** The placed pictures among them (`imageData`). */
	images: ReadonlyMap<string, string>
	/** What a text box or shape label says; as typed when missing. */
	text?: ReadMarks['text']
}

/** Computed styles copied onto each element of the overlay before it becomes a picture. */
const copiedStyles = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'fill-opacity', 'stroke-opacity'] as const

/**
 * Paints the companion note's annotations of one page over it.
 *
 * @param context - the canvas the page was rendered into, at `viewport`
 * @param target - `doc` is the PDF, for the parts of its pages moved onto this one (without it they're left out);
 *   `marks` its annotations, when they are read already
 * @param textsOf - what the texts among annotations read here say; without it they are drawn as typed
 */
export async function paintAnnotations(
	app: App,
	context: CanvasRenderingContext2D,
	target: { path: string; page: number; viewport: ViewportShape; doc?: PdfDocument; marks?: ReadMarks },
	textsOf?: (annotations: readonly Annotation[]) => Promise<(element: TextElement) => ShownText>
): Promise<void> {
	const annotations = target.marks?.annotations ?? (await storedAnnotations(app, target.path))
	if (!annotations.length) return
	const marks = pageMarks(annotations, target.page, viewportGeometry(target.viewport), paintedLayers)
	let text = target.marks?.text
	if (!text && textsOf) {
		// (A page without a value on it needs none worked out, whatever the other pages hold.)
		const shown = await textsOf(marks.elements.some((el) => mayShowValue((el as { text?: unknown }).text)) ? annotations : [])
		text = (element) => shown(element).text
	}
	await paintMarks(context, marks, annotations, target, { images: await imageData(app, marks, target.path), text })
}

/** The placed annotations of a PDF's companion note, as far as the note is on this device; none without one. */
export async function storedAnnotations(app: App, path: string): Promise<Annotation[]> {
	const { companion } = await readCompanionFiles(app.vault, path, (file) => app.vault.cachedRead(file), 'skip')
	return companion ? placedAnnotations(companion) : []
}

/**
 * Paints only the parts of the PDF's pages that were moved: those on this page, and paper over the originals of those
 * taken from it. For a picture of a page that isn't to show the annotations on it, but its content where it is now.
 * @param annotations - the companion's
 */
export async function paintMovedParts(context: CanvasRenderingContext2D, annotations: readonly Annotation[], target: { page: number; viewport: ViewportShape; doc: PdfDocument }): Promise<void> {
	const toCanvas = canvasMatrix(target.viewport)
	for (const { from, paper } of placedPieces(annotations).filter((piece) => piece.from.page === target.page && coversOriginal(piece))) {
		const [left, top, right, bottom] = mappedRect(toCanvas, from.rect)
		context.save()
		context.fillStyle = paper
		context.fillRect(left, top, right - left, bottom - top)
		context.restore()
	}
	await paintPieces(context, annotations, target)
}

/** A page's user space to the pixels of the canvas it was drawn on. */
function canvasMatrix(viewport: ViewportShape): Matrix {
	const scale = viewport.width / shownBox(viewport).w
	return multiplyMatrix({ a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 }, displayMatrix(viewportGeometry(viewport)))
}

/**
 * Paints a page's marks onto the picture of it, in their passes.
 */
async function paintMarks(context: CanvasRenderingContext2D, marks: PageMarks, annotations: readonly Annotation[], target: { page: number; viewport: ViewportShape; doc?: PdfDocument }, content: MarkContent): Promise<void> {
	if (!hasMarks(marks)) return

	const { under, pieces, blended, over } = paintPasses(marks)
	const passes: [PageMarks, GlobalCompositeOperation][] = [
		[under, 'source-over'],
		[blended, 'multiply'],
		[over, 'source-over']
	]
	for (const [pass, blend] of passes) {
		// (Moved parts go on the page once its originals are covered, under what's drawn over it.)
		if (pass === blended && pieces.length && target.doc) await paintPieces(context, annotations, { ...target, doc: target.doc })
		if (!hasMarks(pass)) continue
		const picture = await pictureOf(pass, target.viewport, context.canvas.ownerDocument, content)
		context.save()
		context.globalCompositeOperation = blend
		context.drawImage(picture, 0, 0, context.canvas.width, context.canvas.height)
		context.restore()
	}
}

/** The parts of the PDF's pages moved onto one page, drawn from the PDF onto the picture of it. */
async function paintPieces(context: CanvasRenderingContext2D, annotations: readonly Annotation[], target: { page: number; viewport: ViewportShape; doc: PdfDocument }): Promise<void> {
	const pieces = placedPieces(annotations).filter((piece) => piece.page === target.page)
	if (!pieces.length) return
	const lib = await loadPdfLib()
	await drawPiecesOnto(
		context,
		pieces,
		annotations,
		canvasMatrix(target.viewport),
		async (source) => {
			const page = await target.doc.getPage(source.page)
			return new PiecePicture(page, source, () => factsOf(lib, page), context.canvas.ownerDocument)
		},
		{ on: 'light', filter: 'none', pictures: 'none' }
	)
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
async function pictureOf(marks: PageMarks, viewport: ViewportShape, doc: Document, { images, text }: MarkContent): Promise<HTMLImageElement> {
	const view = shownBox(viewport)
	const fits: (() => void)[] = []
	const svg = drawMarks(doc, marks, { view, page: { w: view.w, h: view.h }, paperClass: 'oxidian-on-paper theme-light', filter: 'none', imageUrl: (src) => images.get(src) ?? null, text, fits: (_, fit) => fits.push(fit) })
	if (!svg) throw new Error('The overlay drew nothing for marks it was given')
	svg.setAttribute('width', String(viewport.width))
	svg.setAttribute('height', String(viewport.height))

	// Laid out off screen so the theme's styles apply, then made self-contained.
	const host = doc.body.createDiv({ attr: { 'aria-hidden': 'true', style: 'position: fixed; left: -100000px; top: 0; pointer-events: none;' } })
	host.appendChild(svg)
	try {
		inlineStyles(svg)
		for (const fit of fits) fit()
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

/**
 * The lines of an overlay's text, wrapped to a width in its font as the overlay's box wraps them; as written for one laid
 * out a line per line (`is-auto`).
 */
function linesOf(shown: HTMLElement | null, width: number, font: string): string[] {
	const text = shown?.textContent ?? ''
	if (shown?.classList.contains('is-auto')) return text.split('\n')
	const ruler = createEl('canvas').getContext('2d')
	if (!ruler) throw new Error('No canvas to measure text on')
	ruler.font = font
	return wrapLines(text, width, (line) => ruler.measureText(line).width, true)
}

/** Puts SVG text in place of each text box (`foreignObject`), its lines wrapped to the box as they are in it, aligned as the box was. */
function replaceTextBoxes(svg: SVGSVGElement, doc: Document): void {
	const view = doc.defaultView
	for (const box of Array.from(svg.querySelectorAll('foreignObject'))) {
		const div = box.firstElementChild as HTMLElement | null
		const computed = div && view ? view.getComputedStyle(div) : null
		const size = Number.parseFloat(computed?.fontSize ?? '') || 16
		const align = div?.classList.contains('is-center') ? 'middle' : div?.classList.contains('is-right') ? 'end' : 'start'
		const x = Number(box.getAttribute('x'))
		const w = Number(box.getAttribute('width'))
		const family = computed?.fontFamily || 'sans-serif'
		const lines = linesOf(div, w, `${size}px ${family}`)
		const text = doc.createElementNS('http://www.w3.org/2000/svg', 'text')
		text.setAttribute('x', String(align === 'middle' ? x + w / 2 : align === 'end' ? x + w : x))
		text.setAttribute('y', String(Number(box.getAttribute('y')) + size))
		text.setAttribute('text-anchor', align)
		text.setAttribute('style', `fill: ${computed?.color ?? '#000'}; opacity: ${computed?.opacity || '1'}; font-size: ${size}px; font-family: ${family}`)
		for (const [i, line] of lines.entries()) {
			const span = doc.createElementNS('http://www.w3.org/2000/svg', 'tspan')
			span.setAttribute('x', text.getAttribute('x') ?? '0')
			if (i) span.setAttribute('dy', String(size * 1.4))
			span.textContent = line
			text.appendChild(span)
		}
		box.replaceWith(text)
	}
}
