/*
	──────────────────────────────
	   Starting OCR in Obsidian
	──────────────────────────────
	What every OCR entry point does first (*Make searchable*, *Scan to PDF*, *PDF to Markdown*): read the
	languages, make sure the files are in the plugin's folder (asking first on a metered connection on
	Android), start the engine, and picture pages for it.

	→ KEY: OCR is offered only while its release is pinned whole (`assets.ts`): callers check `ocrAvailable()`
	  before offering it, and `startOcr` refuses with `OcrUnavailable('not-published')` otherwise.
	→ KEY: the engine (`engine.ts`, which pulls in tesseract.js) is reached through `import()`.
*/

import { Platform, requestUrl, type App } from 'obsidian'
import { confirmChoice } from '../../../shared/confirm-choice'
import type { PageNumber } from '../core/types'
import type { PdfDocument } from '../render/pdfjs-types'
import { canvasBytes, renderPage } from '../tools/pdfjs-pages'
import { formatSize } from '../tools/options'
import { assetsNeeded, ocrAvailable, readLanguages, wasmSimd } from './assets'
import { missingAssets, ocrFiles, ocrFolder, OcrUnavailable, onMeteredConnection } from './download'
import { ocrPlace } from './place'
import type { PagePicture } from './searchable'
import type { Recognise } from './words'

/** Pictures are read at 300 dpi: Tesseract's own advice for text of ordinary size. */
export const ocrDpi = 300

/**
 * The most pixels a page's picture may have: what every canvas may hold on a computer (and a page of A3 at `ocrDpi`),
 * and on a phone no more than the view's own canvases (`render/page-layer.ts`), as whole PDFs are read beside it.
 * There a page of A4 is read at about 210 dpi, where ordinary type is still over 20 pixels tall, which Tesseract asks for.
 */
const mostPixels = { computer: 16_777_216, phone: 4_194_304 }

/** The scale (pixels a point) a page is pictured at: `ocrDpi`, less for one too large to be drawn so (`mostPixels`). */
export function pictureScale(size: { width: number; height: number }, phone: boolean): number {
	return Math.min(ocrDpi / 72, Math.sqrt((phone ? mostPixels.phone : mostPixels.computer) / (size.width * size.height)))
}

/** A started OCR session: reads pictures until it is stopped. */
export interface OcrSession {
	/** The languages it reads. */
	languages: string[]
	recognise: Recognise
	stop(): Promise<void>
}

/**
 * The languages the *Languages* setting names.
 *
 * @throws Error naming the languages Oxidian can't read, or when the setting names none
 */
export function settingLanguages(): string[] {
	const read = readLanguages(ocrPlace()?.languages ?? '')
	if (read.error !== undefined) throw new Error(`${read.error} (Settings → PDFs → Text recognition)`)
	return read.value
}

/** Downloads a release asset through Obsidian (no CORS limits, and a failed status throws). */
async function fetchAsset(url: string): Promise<Uint8Array> {
	return new Uint8Array((await requestUrl({ url, throw: true })).arrayBuffer)
}

/**
 * Starts OCR: the files made ready (downloaded once, each checked) and the engine started.
 *
 * @param languages - Tesseract codes Oxidian has models for (`readLanguages`, `settingLanguages`)
 * @param progress - told each stage, in words for the person
 * @returns null when the person declined the download (on a metered connection)
 * @throws {OcrUnavailable} when OCR isn't published yet, a download fails or a file isn't the pinned one
 * @throws Error when the plugin hasn't registered its folder
 */
export async function startOcr(app: App, languages: readonly string[], progress: (text: string) => void): Promise<OcrSession | null> {
	if (!ocrAvailable()) throw new OcrUnavailable('not-published', 'Text recognition isn’t available yet.')
	const place = ocrPlace()
	if (!place) throw new Error('Text recognition isn’t set up: Oxidian’s PDF tools haven’t started.')
	const needed = assetsNeeded(languages, wasmSimd())
	const folder = ocrFolder(place.pluginDir)

	// Only a metered connection asks, so only then is what's missing worked out (it reads every file).
	const missing = Platform.isAndroidApp && onMeteredConnection() ? await missingAssets(app.vault.adapter, folder, needed) : []
	if (missing.length) {
		const size = formatSize(missing.reduce((sum, asset) => sum + asset.size, 0))
		const go = await confirmChoice(app, {
			title: 'Download text recognition?',
			message: `Text recognition needs ${size} of files once, and this connection may be paid for by the byte. They are kept in Oxidian’s folder afterwards.`,
			confirm: 'Download'
		})
		if (!go) return null
	}

	const files = await ocrFiles(app.vault.adapter, folder, needed, fetchAsset, (asset) => progress(`Downloading ${asset.name} (${formatSize(asset.size)})`))
	progress('Starting text recognition')
	const { startEngine } = await import('./engine')
	const engine = await startEngine(files, languages, (status, done) => progress(`${status.charAt(0).toUpperCase()}${status.slice(1)} ${Math.round(done * 100)}%`))
	return { languages: [...languages], recognise: engine.recognise, stop: engine.stop }
}

/**
 * A page as a reader shows it, for the recogniser: PDF.js's picture of it at `ocrDpi`, white under
 * transparent parts, without annotations (their text isn't the page's); smaller where that is too large
 * (`pictureScale`).
 */
export async function pagePicture(doc: PdfDocument, page: PageNumber): Promise<PagePicture> {
	const scale = pictureScale((await doc.getPage(page)).getViewport({ scale: 1 }), Platform.isMobile)
	const { canvas } = await renderPage(doc, page, { scale, annotations: false })
	const { width, height } = canvas
	try {
		return { png: await canvasBytes(canvas, 'image/png'), width, height }
	} finally {
		// (Tens of megabytes a page, given back now rather than when it's collected: a whole PDF is read in a row.)
		canvas.width = canvas.height = 0
	}
}

/** Whether a page already has text a reader can find (PDF.js's text content isn't empty). */
export async function pageHasText(doc: PdfDocument, page: PageNumber): Promise<boolean> {
	const content = await (await doc.getPage(page)).getTextContent()
	return content.items.some((item) => 'str' in item && item.str.trim() !== '')
}
