import { Platform, type App, type TFile } from 'obsidian'
import { saveImage } from '../../drawings/media'
import type { Annotation, UserRect } from '../core/types'
import { canvasBudget, canvasPlan, regionBox } from '../embed/plan'
import { pageGeometry } from '../render/pdfjs'
import type { PdfDocument } from '../render/pdfjs-types'
import { pointViewport } from '../render/point-viewport'
import type { ViewportShape } from '../tools/annotation-marks'
import { paintMovedParts } from '../tools/annotation-painter'
import { canvasBytes } from '../tools/pdfjs-pages'

/*
	*Save image* on Obsidian's side: a region of a page drawn by PDF.js into a PNG and saved where Obsidian puts
	attachments (design → Quotes → Images: "for when you want a picture that no longer depends on the PDF").

	→ KEY: drawn at 2 device pixels per point (144 dpi): as sharp as the PDF view at 100 % on a high-density
	  screen, and as the region embed it replaces would be. A picture's own pixels would need its image object
	  read out of PDF.js, which gives no pixels for a picture drawn as vectors; one fixed density treats both
	  alike. Only the region is drawn (the page shifted by the render transform, `embed/plan.ts`), and a huge
	  region is drawn smaller rather than past the canvas budget.
	→ NOTE: the PDF's own annotation appearances are drawn, as region embeds draw them; Oxidian's highlights
	  and ink are not (they live in the companion note, and stay with the PDF). Parts of the pages moved elsewhere are
	  the page's own content: drawn where they are now, and gone where they were.
*/

/** Device pixels per point a saved picture is drawn at (see the file's notes). */
export const savedImageDensity = 2

/**
 * A region of a page as PNG bytes.
 * @param page - 1-based
 * @param rect - in the page's user space; clipped to the page
 * @param annotations - the companion's, for the parts moved among them
 * @throws when the region misses the page, PDF.js can't draw it, or the canvas can't be encoded
 */
export async function regionPng(doc: PdfDocument, page: number, rect: UserRect, annotations: readonly Annotation[] = []): Promise<Uint8Array> {
	const pdfPage = await doc.getPage(page)
	const box = regionBox(pageGeometry(pdfPage), rect)
	if (!box) throw new Error(`The region ${rect.join(',')} misses page ${page}`)
	const plan = canvasPlan(box, savedImageDensity, Platform.isMobile ? canvasBudget.mobile : canvasBudget.desktop)
	const canvas = createEl('canvas')
	canvas.width = plan.width
	canvas.height = plan.height
	const context = canvas.getContext('2d', { alpha: false })
	if (!context) throw new Error('No 2D canvas context')
	const viewport = pointViewport(pdfPage, { scale: plan.scale })
	await pdfPage.render({ canvasContext: context, viewport, transform: plan.transform, background: 'white', intent: 'display' }).promise
	try {
		// (Painted as onto a page the size of the region: its corner is the region's.)
		const [, , , , dx, dy] = plan.transform
		const shown: ViewportShape = { rotation: viewport.rotation, width: canvas.width, height: canvas.height, convertToPdfPoint: (x, y) => viewport.convertToPdfPoint(x - dx, y - dy) }
		await paintMovedParts(context, annotations, { page, viewport: shown, doc })
		return await canvasBytes(canvas, 'image/png')
	} finally {
		// (A detached canvas keeps its memory until collected.)
		canvas.width = canvas.height = 0
	}
}

/**
 * Saves a region of a PDF page as a PNG attachment of the PDF (Obsidian's attachment folder setting, as for a
 * file pasted into the PDF's own folder).
 * @param annotations - the companion's, for the parts moved among them
 * @param name - the file name wanted (`copy-text.ts` `imageFileName`); Obsidian numbers it when taken
 * @returns the saved file
 * @throws when it can't be drawn or the vault can't write it (the caller reports it)
 */
export async function saveRegionImage(app: App, doc: PdfDocument, pdf: TFile, page: number, rect: UserRect, annotations: readonly Annotation[], name: string): Promise<TFile> {
	const bytes = await regionPng(doc, page, rect, annotations)
	const path = await saveImage(app, bytes.slice().buffer as ArrayBuffer, name, pdf.path)
	const file = app.vault.getFileByPath(path)
	if (!file) throw new Error(`The saved picture isn’t at ${path}`)
	return file
}
