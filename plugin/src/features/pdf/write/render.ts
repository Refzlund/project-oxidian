/*
	──────────────────────────────
	   Rendering pages to pixels
	──────────────────────────────
	Turns PDF.js into the two renderers the writing layer takes as arguments: `renderArea` for the
	redaction check's "nothing visible" step, and `renderPage` for the redaction fallback that replaces a
	page with its picture. The plugin passes Obsidian's PDF.js (`loadPdfJs()`) and a canvas from the
	document; the tests pass `pdfjs-dist` and its Node canvas factory.

	→ KEY: pages are rendered UNROTATED (`rotation: 0`): pixels line up with user space, which is what
	  marks and stored annotations are written in. A page's own `/Rotate` is kept on the page, not baked
	  into its picture.
	→ GOTCHA: `getDocument` takes ownership of the bytes it is given (it may detach the buffer), so it is
	  always handed a copy.
*/

import type { UserRect } from '../core/types'
import type { AreaPixels, RenderArea } from './redact-check'

/** The parts of PDF.js's page proxy used here. */
interface PdfjsPage {
	view: number[]
	getViewport(options: { scale: number; rotation?: number; offsetX?: number; offsetY?: number }): { width: number; height: number; transform: number[] }
	render(options: { canvasContext: unknown; viewport: unknown; canvas?: unknown; annotationMode?: number }): { promise: Promise<void> }
	cleanup(): void
}

/** The parts of PDF.js's document proxy used here. */
interface PdfjsDocument {
	numPages: number
	getPage(page: number): Promise<PdfjsPage>
	destroy(): Promise<void>
}

/** The parts of the PDF.js module used here. */
export interface PdfjsLike {
	getDocument(params: Record<string, unknown>): { promise: Promise<PdfjsDocument> }
}

/** A canvas with a 2D context: a DOM canvas in the plugin, a Node canvas in tests. */
export interface CanvasAndContext {
	canvas: unknown
	context: { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray }; fillStyle: unknown; fillRect(x: number, y: number, w: number, h: number): void }
}

/** A page rendered to pixels: RGBA rows from the top, covering the page's crop box, unrotated. */
export interface PagePixels extends AreaPixels {
	/** The user-space box the pixels cover. */
	box: UserRect
}

/** Renders a whole page (1-based) at `dpi`, unrotated, over the crop box. */
export type RenderPage = (bytes: Uint8Array, page: number, dpi: number) => Promise<PagePixels>

/** What `pdfjsRenderer` needs. */
export interface PdfjsRendererOptions {
	pdfjs: PdfjsLike
	/** Makes a canvas of a size (whole pixels); `pdf` is the PDF.js document, whose canvas factory Node needs. */
	makeCanvas: (width: number, height: number, pdf: unknown) => CanvasAndContext
	/** Extra `getDocument` parameters (standard font data, cMaps…). Safety settings are always added. */
	documentParams?: Record<string, unknown>
	/** Resolution of `renderArea`, in dots per inch; 144 by default. */
	areaDpi?: number
}

/** PDF.js's `AnnotationMode.DISABLE`: the check looks at page content only (annotations are stripped). */
const annotationsOff = 0

/**
 * PDF.js as the two renderers. Documents are opened once per bytes object and kept until `close`.
 *
 * @example const { renderArea, close } = pdfjsRenderer({ pdfjs: await loadPdfJs(), makeCanvas })
 */
export function pdfjsRenderer(options: PdfjsRendererOptions): { renderArea: RenderArea; renderPage: RenderPage; close: () => Promise<void> } {
	const open = new Map<Uint8Array, Promise<PdfjsDocument>>()
	const documentFor = (bytes: Uint8Array) => {
		let doc = open.get(bytes)
		if (!doc) {
			// The same safety settings the view uses (Docs/PDFs (design).md → Opening untrusted files safely).
			doc = options.pdfjs.getDocument({ ...options.documentParams, data: bytes.slice(), isEvalSupported: false, enableXfa: false, verbosity: 0 }).promise
			open.set(bytes, doc)
		}
		return doc
	}

	/** Renders the unrotated page at `scale` and returns the pixels with the page's user-space box. */
	const renderWhole = async (bytes: Uint8Array, pageNumber: number, scale: number): Promise<PagePixels> => {
		const pdf = await documentFor(bytes)
		const page = await pdf.getPage(pageNumber)
		const viewport = page.getViewport({ scale, rotation: 0 })
		const width = Math.max(1, Math.ceil(viewport.width))
		const height = Math.max(1, Math.ceil(viewport.height))
		const { canvas, context } = options.makeCanvas(width, height, pdf)
		context.fillStyle = '#ffffff'
		context.fillRect(0, 0, width, height)
		await page.render({ canvasContext: context, viewport, canvas, annotationMode: annotationsOff }).promise
		const data = context.getImageData(0, 0, width, height).data
		page.cleanup()
		const [l, b, r, t] = page.view
		return { width, height, data, box: [l, b, r, t] }
	}

	const renderArea: RenderArea = async (bytes, pageNumber, rect) => {
		const page = await renderWhole(bytes, pageNumber, (options.areaDpi ?? 144) / 72)
		const [left, , right, top] = page.box
		// Pixels per user-space unit, from what was drawn: PDF.js also scales by the page's /UserUnit.
		const scale = page.width / (right - left)
		// User space → pixels: x from the box's left, y down from its top.
		const x0 = Math.max(0, Math.floor((rect[0] - left) * scale))
		const x1 = Math.min(page.width, Math.ceil((rect[2] - left) * scale))
		const y0 = Math.max(0, Math.floor((top - rect[3]) * scale))
		const y1 = Math.min(page.height, Math.ceil((top - rect[1]) * scale))
		const width = Math.max(0, x1 - x0)
		const height = Math.max(0, y1 - y0)
		const data = new Uint8ClampedArray(width * height * 4)
		for (let y = 0; y < height; y++) data.set(page.data.subarray(((y0 + y) * page.width + x0) * 4, ((y0 + y) * page.width + x0 + width) * 4), y * width * 4)
		return { width, height, data }
	}

	const renderPage: RenderPage = (bytes, pageNumber, dpi) => renderWhole(bytes, pageNumber, dpi / 72)

	const close = async () => {
		for (const doc of open.values()) await (await doc).destroy()
		open.clear()
	}
	return { renderArea, renderPage, close }
}
