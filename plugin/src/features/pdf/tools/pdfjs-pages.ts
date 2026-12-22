/*
	──────────────────────────────
	   Pages as pictures, for tools
	──────────────────────────────
	Thumbnails, previews and page pictures for the tools, drawn by Obsidian's PDF.js opened safely
	(`render/pdfjs.ts`: eval off, no XFA, no scripting). A dialog opens its own document and closes it
	when it closes: the documents are throwaway copies of bytes the tool is about to change.

	→ KEY: Oxidian's own annotations (the companion note's) are drawn by the `AnnotationPainter` registered
	  here (`annotation-painter.ts`, from `registerPdfTools`); without one, *With annotations* draws the
	  PDF's own annotations only (Acrobat's comments and stamps), and the dialogs say so.
	→ GOTCHA: PDF.js takes over the buffer it is given, so it always gets a copy of the bytes.
*/

import { loadPdfLib, openPdf } from '../render/pdfjs'
import type { PdfDocument, PdfPage, PageViewport } from '../render/pdfjs-types'

/** A PDF opened for a dialog's previews. */
export interface PreviewDocument {
	doc: PdfDocument
	/** Frees it; call when the dialog closes. */
	close(): void
}

/**
 * Opens a PDF's bytes with Obsidian's PDF.js for previews.
 *
 * @param password - its open password, when it has one
 * @throws PDF.js's errors for a broken file; `PdfPasswordCancelled` when it needs a password not given
 */
export async function openPreview(bytes: Uint8Array, password?: string): Promise<PreviewDocument> {
	const doc = await openPdf(await loadPdfLib(), bytes.slice(), { known: password })
	return {
		doc,
		close() {
			doc.destroy().catch((error: unknown) => console.error('[Oxidian] PDF tools: closing a preview failed', error))
		}
	}
}

/**
 * Draws Oxidian's annotations for a page onto a rendered picture of it.
 *
 * @param context - the canvas the page was rendered into
 * @param viewport - PDF.js's viewport the page was rendered with (user space to the canvas)
 * @param doc - the PDF it's a page of, for the parts of its pages moved onto this one
 */
export type AnnotationPainter = (context: CanvasRenderingContext2D, page: { path: string; page: number; viewport: PageViewport; doc: PdfDocument }) => Promise<void>

let painter: AnnotationPainter | null = null

/**
 * Lets the annotation layer draw Oxidian's annotations into tool outputs (*PDF to images*).
 *
 * @returns a function that removes it again
 */
export function registerAnnotationPainter(paint: AnnotationPainter): () => void {
	painter = paint
	return () => {
		if (painter === paint) painter = null
	}
}

/** Whether Oxidian's own annotations can be drawn into pictures yet. */
export const canPaintAnnotations = () => painter !== null

/** PDF.js's `AnnotationMode`: annotations' appearances off, or drawn as a reader shows them. */
const annotationMode = { off: 0, shown: 1 } as const

/** What `renderPage` draws. */
export interface RenderOptions {
	/** Canvas pixels per point. */
	scale: number
	/** Turned clockwise beyond the page's own `/Rotate`, in degrees. */
	turn?: number
	/** Draw the PDF's own annotations (and Oxidian's, when a painter is registered and `path` is given). */
	annotations?: boolean
	/** The PDF's vault path, for Oxidian's annotations. */
	path?: string
	/** The paper colour under transparent pages; white by default (what a printed page shows). */
	background?: string
}

/** A rendered page and the viewport it was drawn with. */
export interface RenderedPage {
	canvas: HTMLCanvasElement
	viewport: PageViewport
}

/**
 * Renders a page as it is shown (its `/Rotate`, plus `turn`) into a new canvas.
 *
 * @param pageNumber - 1-based
 */
export async function renderPage(doc: PdfDocument, pageNumber: number, options: RenderOptions): Promise<RenderedPage> {
	const page: PdfPage = await doc.getPage(pageNumber)
	const viewport = page.getViewport({ scale: options.scale, rotation: (page.rotate + (options.turn ?? 0)) % 360 })
	const canvas = createEl('canvas')
	canvas.width = Math.max(1, Math.round(viewport.width))
	canvas.height = Math.max(1, Math.round(viewport.height))
	const context = canvas.getContext('2d')
	if (!context) throw new Error('No canvas to draw the page on')
	context.fillStyle = options.background ?? '#ffffff'
	context.fillRect(0, 0, canvas.width, canvas.height)
	// `annotationMode` isn't in the hand-written params type: PDF.js reads it from the render parameters.
	const params = { canvasContext: context, viewport, annotationMode: options.annotations ? annotationMode.shown : annotationMode.off }
	try {
		await page.render(params as Parameters<PdfPage['render']>[0]).promise
		if (options.annotations && options.path && painter) await painter(context, { path: options.path, page: pageNumber, viewport, doc })
	} catch (error) {
		// (Its memory is given back now, not when it's collected: a page that can't be drawn may be a huge one.)
		canvas.width = canvas.height = 0
		throw error
	}
	page.cleanup()
	return { canvas, viewport }
}

/**
 * The scale that fits a page's shown size into a box (a thumbnail, a preview).
 *
 * @param size - the page as shown, in points
 */
export const fitScale = (size: { w: number; h: number }, box: { width: number; height: number }) => Math.min(box.width / size.w, box.height / size.h)

/**
 * A canvas encoded as a PNG or JPEG file.
 *
 * @param quality - JPEG quality, 0–1
 */
export function canvasBytes(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality = 0.9): Promise<Uint8Array> {
	return new Promise((resolve, reject) => {
		canvas.toBlob(
			(blob) => {
				if (!blob) return reject(new Error(`The picture couldn’t be encoded as ${type}`))
				blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject)
			},
			type,
			quality
		)
	})
}
