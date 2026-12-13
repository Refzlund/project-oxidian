/*
	──────────────────────────────
	          Scan to PDF
	──────────────────────────────
	The scan pipeline after the person placed the corners: each photo straightened (`convert/
	perspective.ts`), filtered, turned, and the pages written as a PDF, one picture per page sized like a
	sheet of A4 (Docs/PDFs (design).md → Scan to PDF). *Add scanned page* in Organise inserts the same
	PDF's pages into an existing one.

	→ KEY: pure apart from pdf-lib (through `pdfLib()`), so the straightening, turning and page building
	  are tested in Bun; decoding photos and encoding JPEGs needs a canvas (`scan-capture.ts`).
*/

import { applyScanFilter, outputSize, warpImage, type Corners, type RgbaImage, type ScanFilter } from '../convert/perspective'
import { pdfLib } from '../write/load'

/** One photo as the scan screen holds it. */
export interface ScanPage {
	image: RgbaImage
	/** The paper's corners on the photo: top-left, top-right, bottom-right, bottom-left. */
	corners: Corners
	filter: ScanFilter
	/** Turned clockwise after straightening, in degrees. */
	turn: 0 | 90 | 180 | 270
}

/** The longer side of a scanned page, in points: A4's height, so a scanned sheet prints at its size. */
export const scanLongSide = 842

/** A scanned page's size in points: the picture's shape, its longer side as long as A4's. */
export function scanPageSize(width: number, height: number): [number, number] {
	const long = Math.max(width, height)
	const k = scanLongSide / Math.max(1, long)
	return [Math.round(width * k * 100) / 100, Math.round(height * k * 100) / 100]
}

/** A picture turned clockwise by a quarter turn (or two, or three). */
export function turnImage(image: RgbaImage, turn: 0 | 90 | 180 | 270): RgbaImage {
	if (turn === 0) return image
	const { width, height, data } = image
	const sideways = turn !== 180
	const out = { width: sideways ? height : width, height: sideways ? width : height, data: new Uint8ClampedArray(data.length) }
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			// Where (x, y) lands after the turn, clockwise.
			const [nx, ny] = turn === 90 ? [height - 1 - y, x] : turn === 180 ? [width - 1 - x, height - 1 - y] : [y, width - 1 - x]
			out.data.set(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4), (ny * out.width + nx) * 4)
		}
	}
	return out
}

/** The largest straightened page, in pixels on its longer side: enough for 300 dpi on A4, and memory-safe on phones. */
export const maxScanPixels = 3508

/**
 * A photo straightened by its corners, filtered and turned: the page as it goes into the PDF.
 *
 * @returns the page's pixels
 */
export function processScan(page: ScanPage): RgbaImage {
	const size = outputSize(page.corners)
	const k = Math.min(1, maxScanPixels / Math.max(size.width, size.height))
	const straight = warpImage(page.image, page.corners, { width: Math.max(1, Math.round(size.width * k)), height: Math.max(1, Math.round(size.height * k)) })
	return turnImage(applyScanFilter(straight, page.filter), page.turn)
}

/** One encoded page picture for `buildScanPdf`. */
export interface EncodedPage {
	bytes: Uint8Array
	kind: 'jpeg' | 'png'
	width: number
	height: number
}

/**
 * Writes scanned pages as a PDF: one page per picture, the picture filling it.
 *
 * @throws when there are no pages
 */
export async function buildScanPdf(pages: readonly EncodedPage[], title?: string): Promise<Uint8Array> {
	if (!pages.length) throw new Error('A scan needs at least one page')
	const { PDFDocument } = await pdfLib()
	const doc = await PDFDocument.create()
	if (title) doc.setTitle(title)
	for (const picture of pages) {
		const image = picture.kind === 'jpeg' ? await doc.embedJpg(picture.bytes) : await doc.embedPng(picture.bytes)
		const [width, height] = scanPageSize(picture.width, picture.height)
		doc.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height })
	}
	return doc.save()
}
