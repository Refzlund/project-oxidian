import { Notice, type App, type Component, type TFile } from 'obsidian'
import { mount, unmount } from 'svelte'
import type { DrawingElement } from '../../drawings/model'
import { boundsOf, elementAt } from '../../drawings/geometry'
import type { DrawingSession } from '../../drawings/session.svelte'
import type { DisplayBox, DisplayPoint } from '../core/coords'
import type { UserPoint, UserRect } from '../core/types'
import { assetsNeeded, ocrAvailable, readLanguages, wasmSimd } from '../ocr/assets'
import { missingAssets, ocrFolder } from '../ocr/download'
import { keptText, type KeptPdf } from '../ocr/kept-text'
import { placeOf } from '../ocr/kept-text-files'
import { letterRows, letterScale, type LetterRow } from '../ocr/letters'
import { pictureOnPage } from '../ocr/placement'
import { ocrPlace } from '../ocr/place'
import type { RecognisedText } from '../ocr/text-content'
import type { PdfDocument, PdfPage } from '../render/pdfjs-types'
import type { PdfFingerprint } from '../store/fingerprint'
import type { OpenedPdf } from './opened-pdf.svelte'
import { Recognition, type RecognitionHost } from './recognition.svelte'
import RecognitionBar from './RecognitionBar.svelte'
import { TextAsks } from './text-asks'
import { forgetTextBoxes } from './text-hover'

/*
	Text recognition as a PDF view has it (`recognition.svelte.ts` holds the rules): its bar over the pages, what
	the person does that asks for text (`text-asks.ts`), and the engine, the pages' pictures and the device's kept
	text behind it. The view itself only says when a PDF opens and closes, and asks for a page's recognised words.
*/

/** What it needs from the view. */
export interface RecognitionViewHost {
	app: App
	/** The element around the editor: presses are heard on it, and the bar goes in it. */
	el: HTMLElement
	session: DrawingSession
	opened(): OpenedPdf | null
	pageInView(): number
	worldAt(clientX: number, clientY: number): DisplayPoint | null
	pageAt(world: DisplayPoint): { page: number; point: UserPoint } | null
	worldBox(page: number, rect: UserRect): DisplayBox | null
	/** The editor's elements as it shows them (world units). */
	elements(): readonly DrawingElement[]
	fingersOnlyMove(): boolean
	/** A page has other text: what else the view keeps of its old one is let go. */
	textRead(page: number): void
}

/** How near a shape a press is still the shape's (screen pixels), as `text-hover.ts` has it. */
const shapeReach = 14

/** Whether two world boxes overlap. */
const overlap = (a: DisplayBox, b: DisplayBox) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

/** The languages the *Languages* setting names; none while it can't be read (starting then says why). */
const languagesNow = () => readLanguages(ocrPlace()?.languages ?? '').value ?? []

/**
 * What a run would download, in words; null when every file it needs is in this vault's plugin folder, each the pinned
 * one (hashed: the engine would download any other again).
 */
async function toDownload(app: App): Promise<string | null> {
	const place = ocrPlace()
	if (!place) return null
	const missing = await missingAssets(app.vault.adapter, ocrFolder(place.pluginDir), assetsNeeded(languagesNow(), wasmSimd()))
	if (!missing.length) return null
	const { formatSize } = await import('../tools/options')
	return formatSize(missing.reduce((sum, asset) => sum + asset.size, 0))
}

/** The rows of letters a page shows, their boxes in its user space (`letterRows` on a small picture of it). */
async function rowsShown(doc: PdfDocument, page: number): Promise<LetterRow[]> {
	const { renderPage } = await import('../tools/pdfjs-pages')
	const { canvas } = await renderPage(doc, page, { scale: letterScale, annotations: false })
	const { width, height } = canvas
	const context = canvas.getContext('2d')
	if (!context) throw new Error('No canvas to look at the page on')
	const rows = letterRows(context.getImageData(0, 0, width, height), letterScale)
	canvas.width = canvas.height = 0

	const { at } = pictureOnPage({ width, height }, geometryOf(await doc.getPage(page)))
	return rows.map((row) => {
		const [a, b] = [at(row.x0, row.y0), at(row.x1, row.y1)]
		return { letters: row.letters, x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) }
	})
}

/** A page's boxes and turn as PDF.js shows it (`view`: its crop box within its media box). */
export function geometryOf(page: Pick<PdfPage, 'view' | 'rotate'>) {
	const box = page.view as [number, number, number, number]
	return { mediaBox: box, cropBox: box, rotate: (((page.rotate % 360) + 360) % 360) as 0 | 90 | 180 | 270 }
}

/** Text recognition in one view (see the file's notes). */
export class RecognitionView {
	readonly #recognition: Recognition
	readonly #asks: TextAsks

	constructor(private host: RecognitionViewHost) {
		const { app } = host
		const recognitionHost: RecognitionHost = {
			pageInView: () => host.pageInView(),
			available: () => ocrAvailable() && !!ocrPlace(),
			toDownload: () => toDownload(app),
			engine: async (progress) => {
				const { settingLanguages, startOcr } = await import('../ocr/run')
				return startOcr(app, settingLanguages(), progress)
			},
			picture: async (doc, page) => (await import('../ocr/run')).pagePicture(doc, page),
			rows: rowsShown,
			textRead: (page) => {
				const pdf = host.opened()
				if (!pdf) return
				pdf.texts.forget(page)
				forgetTextBoxes(pdf, page)
				host.textRead(page)
			},
			say: (message) => new Notice(message)
		}
		this.#recognition = new Recognition(recognitionHost, keptText)
		this.#asks = new TextAsks(host.el, {
			tool: () => host.session.activeTool,
			worldAt: (x, y) => host.worldAt(x, y),
			pageAt: (world) => host.pageAt(world),
			onShape: (world) => !!elementAt(host.elements(), world, shapeReach / host.session.camera.zoom),
			touchesShape: (box) => this.#touchesShape(box),
			fingersOnlyMove: () => host.fingersOnlyMove(),
			tried: (page, area) => this.#report(this.#recognition.tried(page, area))
		})
	}

	/** Shows the bar and starts listening, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		const bar = mount(RecognitionBar, { target: this.host.el, props: { recognition: this.#recognition } })
		owner.register(() => void unmount(bar))
		this.#asks.listen(owner)
	}

	/**
	 * A PDF opened: what its page layer asks for a page's recognised words (`PageLayerOptions.recognised`). Made
	 * before the PDF is shown, as the layer is.
	 * @param fingerprint - its bytes' fingerprint, as the companion store has it; null when it isn't here
	 * @param locked - whether a password was typed for it: its text is then kept for the session only
	 */
	prepare(file: TFile, fingerprint: () => Promise<PdfFingerprint | null>, locked: boolean): PreparedRecognition {
		const { size, mtime } = file.stat
		const kept = async (): Promise<KeptPdf | null> => {
			const found = await fingerprint()
			// (The file changed under the open document: the hash is the new file's, the pages shown the old one's.)
			if (!found || file.stat.size !== size || file.stat.mtime !== mtime) return null
			return { sha256: found.sha256, size, languages: languagesNow(), place: placeOf(this.host.app, file.path), ...(locked ? { sessionOnly: true } : {}) }
		}
		return { size, kept, recognised: (page, pdfPage) => this.#recognition.recognised({ size, kept }, page, geometryOf(pdfPage)) }
	}

	/** The PDF prepared is shown now. */
	opened(pdf: OpenedPdf, prepared: PreparedRecognition): void {
		this.#recognition.opened({ path: pdf.file.path, doc: pdf.doc, layer: pdf.layer, size: prepared.size, kept: prepared.kept })
	}

	/** The PDF is let go of. */
	closed(): void {
		this.#recognition.closed()
	}

	/** Select's marquee ended over a world box. */
	marqueed(box: DisplayBox): void {
		this.#asks.marqueed(box)
	}

	/** Find went through the PDF, and these pages had no text to search. */
	foundTextless(pages: readonly number[]): void {
		this.#report(this.#recognition.searched(pages))
	}

	/** Whether a marquee's box touches a shape or a cleared area. */
	#touchesShape(box: DisplayBox): boolean {
		if (this.host.elements().some((el) => overlap(boundsOf(el), box))) return true
		const annotations = this.host.opened()?.store.companion.annotations ?? []
		return annotations.some((a) => {
			const rect = a.type === 'cover' && !a.unplaced ? this.host.worldBox(a.page, (a as unknown as { rect: UserRect }).rect) : null
			return !!rect && overlap(rect, box)
		})
	}

	/** Looking whether to offer failed: nothing is offered, and why is logged. */
	#report(work: Promise<void>): void {
		work.catch((error: unknown) => console.error('[Oxidian] PDFs: couldn’t tell whether a page’s text can be recognised', error))
	}
}

/** What a PDF being opened gets from recognition (`RecognitionView.prepare`). */
export interface PreparedRecognition {
	/** Its length in bytes. */
	size: number
	/** What its kept text is found by; null once the file has changed. */
	kept: () => Promise<KeptPdf | null>
	recognised(page: number, pdfPage: PdfPage): Promise<RecognisedText | null>
}
