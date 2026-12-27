/*
	──────────────────────────────
	   PDF.js for the write tests
	──────────────────────────────
	Tests run in Bun, where Obsidian's PDF.js (5.3.34, not on npm) isn't available, so they read and
	render with `pdfjs-dist` 5.3.31, the nearest published version, as a dev dependency only. Its Node
	build draws on `@napi-rs/canvas`, which arrives as its optional dependency.

	→ NOTE: imported by tests only; nothing in the plugin imports this file.
*/

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument } from '@cantoo/pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pageEdges } from '../render/glyph-edges'
import { pageText as textOfPage, PageTexts } from '../render/page-text'
import type { PdfPage, TextContent } from '../render/pdfjs-types'
import type { ReencodeImage } from './compress'
import { pdfjsRenderer, type CanvasAndContext, type PdfjsLike } from './render'

/** Where `pdfjs-dist` keeps the 14 standard fonts' data, as the folder path its Node build reads. */
const standardFontDataUrl = join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts') + '/'

/** `getDocument` parameters every test read uses. */
export const testDocumentParams = { standardFontDataUrl, verbosity: 0, isEvalSupported: false, enableXfa: false }

/** Opens a PDF with PDF.js, as the plugin's view would (a copy of the bytes, the safety settings). */
export const readWithPdfjs = (bytes: Uint8Array, password?: string) => pdfjs.getDocument({ ...testDocumentParams, data: bytes.slice(), password }).promise

/** One widget or field node of PDF.js's `getFieldObjects` (the parts tests read). */
export interface PdfjsField {
	value?: unknown
	type?: string
	page?: number
}

/** PDF.js's form fields by full name, or null when the file has no form. */
export const fieldsOf = async (pdf: Awaited<ReturnType<typeof readWithPdfjs>>) => (await pdf.getFieldObjects()) as Record<string, PdfjsField[]> | null

/** The text of one page (1-based), items joined by spaces. */
export async function pageText(bytes: Uint8Array, page: number, password?: string): Promise<string> {
	const pdf = await readWithPdfjs(bytes, password)
	const content = await (await pdf.getPage(page)).getTextContent()
	await pdf.destroy()
	return content.items.map((item) => ('str' in item ? item.str : '')).join(' ')
}

/** A PDF's page texts as the view has them, their letters placed where they're drawn when that's asked for. */
export async function pageTextsOf(bytes: Uint8Array): Promise<PageTexts> {
	const pdf = await readWithPdfjs(bytes)
	const { numPages } = pdf
	await pdf.destroy()
	/** Reads something of a page (1-based). */
	const read = async <T>(number: number, of: (page: PdfPage, content: TextContent) => Promise<T> | T): Promise<T> => {
		const pdf = await readWithPdfjs(bytes)
		const page = await pdf.getPage(number)
		return Promise.resolve(of(page as unknown as PdfPage, (await page.getTextContent()) as unknown as TextContent)).finally(() => pdf.destroy())
	}
	return new PageTexts(numPages, (page) => read(page, (_, content) => textOfPage(content)), (number) => read(number, (page, content) => pageEdges(page, content, pdfjs.OPS as unknown as Record<string, number>)))
}

/** Renderers built on `pdfjs-dist` and its Node canvas. */
export const testRenderer = () =>
	pdfjsRenderer({
		pdfjs: pdfjs as unknown as PdfjsLike,
		makeCanvas: (width, height, pdf) => (pdf as { canvasFactory: { create(w: number, h: number): CanvasAndContext } }).canvasFactory.create(width, height),
		documentParams: { standardFontDataUrl }
	})

/**
 * A page as a reader shows it, its annotations drawn too (the renderers above leave them out, as the redaction check
 * does): unturned, one pixel a point.
 */
export async function pixelsWithAnnotations(bytes: Uint8Array, number: number): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
	const pdf = await readWithPdfjs(bytes)
	const page = await pdf.getPage(number)
	const viewport = page.getViewport({ scale: 1, rotation: 0 })
	const [width, height] = [Math.ceil(viewport.width), Math.ceil(viewport.height)]
	const { context } = (pdf as unknown as { canvasFactory: { create(w: number, h: number): CanvasAndContext } }).canvasFactory.create(width, height)
	await page.render({ canvasContext: context as never, viewport, background: 'white', annotationMode: pdfjs.AnnotationMode.ENABLE }).promise
	const { data } = context.getImageData(0, 0, width, height)
	await pdf.destroy()
	return { width, height, data }
}

/** A canvas made by PDF.js's Node factory (`@napi-rs/canvas`), which can encode JPEG. */
interface NodeCanvas {
	canvas: { toBuffer(mime: 'image/jpeg', quality: number): Uint8Array }
	context: {
		createImageData(w: number, h: number): { data: Uint8ClampedArray }
		putImageData(data: unknown, x: number, y: number): void
		drawImage(source: unknown, x: number, y: number, w: number, h: number): void
	}
}

/**
 * A canvas re-encoder for `compress.ts`, as the plugin's will be but on the Node canvas: draws the
 * samples, scales them to the target size and encodes JPEG. JPEG input is declined (the plugin decodes
 * it with `createImageBitmap`, which Bun lacks).
 */
export async function testReencoder(): Promise<ReencodeImage> {
	const blank = await PDFDocument.create()
	blank.addPage([10, 10])
	const pdf = await readWithPdfjs(await blank.save())
	const factory = (pdf as unknown as { canvasFactory: { create(w: number, h: number): NodeCanvas } }).canvasFactory
	return async (image, target) => {
		if (image.kind !== 'pixels') return undefined
		const source = factory.create(image.width, image.height)
		const pixels = source.context.createImageData(image.width, image.height)
		for (let i = 0, j = 0; i < image.width * image.height; i++, j += image.components) {
			pixels.data[i * 4] = image.bytes[j]
			pixels.data[i * 4 + 1] = image.bytes[image.components === 3 ? j + 1 : j]
			pixels.data[i * 4 + 2] = image.bytes[image.components === 3 ? j + 2 : j]
			pixels.data[i * 4 + 3] = 255
		}
		source.context.putImageData(pixels, 0, 0)
		const out = factory.create(target.width, target.height)
		out.context.drawImage(source.canvas, 0, 0, target.width, target.height)
		return new Uint8Array(out.canvas.toBuffer('image/jpeg', Math.round(target.quality * 100)))
	}
}
