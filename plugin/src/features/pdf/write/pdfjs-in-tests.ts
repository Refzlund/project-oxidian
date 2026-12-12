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
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfjsRenderer, type CanvasAndContext, type PdfjsLike } from './render'

/** Where `pdfjs-dist` keeps the 14 standard fonts' data, as the folder path its Node build reads. */
const standardFontDataUrl = join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts') + '/'

/** `getDocument` parameters every test read uses. */
export const testDocumentParams = { standardFontDataUrl, verbosity: 0, isEvalSupported: false, enableXfa: false }

/** Opens a PDF with PDF.js, as the plugin's view would (a copy of the bytes, the safety settings). */
export const readWithPdfjs = (bytes: Uint8Array, password?: string) => pdfjs.getDocument({ ...testDocumentParams, data: bytes.slice(), password }).promise

/** The text of one page (1-based), items joined by spaces. */
export async function pageText(bytes: Uint8Array, page: number, password?: string): Promise<string> {
	const pdf = await readWithPdfjs(bytes, password)
	const content = await (await pdf.getPage(page)).getTextContent()
	await pdf.destroy()
	return content.items.map((item) => ('str' in item ? item.str : '')).join(' ')
}

/** Renderers built on `pdfjs-dist` and its Node canvas. */
export const testRenderer = () =>
	pdfjsRenderer({
		pdfjs: pdfjs as unknown as PdfjsLike,
		makeCanvas: (width, height, pdf) => (pdf as { canvasFactory: { create(w: number, h: number): CanvasAndContext } }).canvasFactory.create(width, height),
		documentParams: { standardFontDataUrl }
	})
