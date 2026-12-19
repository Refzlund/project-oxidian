import { describe, expect, test } from 'bun:test'
import { encode as encodePng } from '@cantoo/pdf-lib/upng'
import { guessCorners, type RgbaImage } from '../convert/perspective'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { buildScanPdf, maxScanPixels, processScan, scanLongSide, scanPageSize, turnImage } from './scan'

/** A `w × h` picture whose pixel (x, y) has red = x and green = y, so a test can see where each went. */
function gradient(w: number, h: number): RgbaImage {
	const data = new Uint8ClampedArray(w * h * 4)
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([x, y, 0, 255], (y * w + x) * 4)
	return { width: w, height: h, data }
}

/** The red and green of pixel (x, y). */
const at = (image: RgbaImage, x: number, y: number) => [image.data[(y * image.width + x) * 4], image.data[(y * image.width + x) * 4 + 1]]

describe('turning a straightened page', () => {
	test('a quarter turn clockwise puts the top-left pixel at the top-right', () => {
		const image = gradient(3, 2)
		const turned = turnImage(image, 90)
		expect([turned.width, turned.height]).toEqual([2, 3])
		expect(at(turned, 1, 0)).toEqual([0, 0])
		expect(at(turned, 0, 0)).toEqual([0, 1])
		expect(at(turned, 1, 2)).toEqual([2, 0])
	})

	test('four quarter turns, or two half turns, give the picture back', () => {
		const image = gradient(4, 3)
		expect(turnImage(turnImage(turnImage(turnImage(image, 90), 90), 90), 90)).toEqual(image)
		expect(turnImage(turnImage(image, 180), 180)).toEqual(image)
		expect(turnImage(turnImage(image, 270), 90)).toEqual(image)
		expect(turnImage(image, 0)).toBe(image)
	})
})

describe('a scanned page', () => {
	test('is the size of A4 on its longer side, its shape kept', () => {
		// A4 at 300 dpi (2480 × 3508 px) comes out within a hundredth of a point of A4 (595.28 × 841.89).
		expect(scanPageSize(2480, 3508)).toEqual([595.26, scanLongSide])
		expect(scanPageSize(3508, 2480)).toEqual([scanLongSide, 595.26])
	})

	test('straightened from corners on the photo’s own edges, it is the photo again', () => {
		const image = gradient(40, 30)
		const page = processScan({ image, corners: guessCorners(40, 30, 0), filter: 'original', turn: 0 })
		expect([page.width, page.height]).toEqual([40, 30])
		expect(at(page, 20, 10)).toEqual(at(image, 20, 10))
	})

	test('a huge photo is straightened to at most the page size a sharp A4 needs', () => {
		const image = gradient(10, 10)
		// Corners far apart on a small picture make a large page; it is held to the limit.
		const corners = [
			{ x: 0, y: 0 },
			{ x: 10_000, y: 0 },
			{ x: 10_000, y: 5000 },
			{ x: 0, y: 5000 }
		] as const
		const page = processScan({ image, corners: [...corners] as never, filter: 'grey', turn: 90 })
		expect(Math.max(page.width, page.height)).toBe(maxScanPixels)
	})
})

describe('the scan PDF', () => {
	test('one page per picture, each filling an A4-sized page of its shape', async () => {
		const png = (w: number, h: number) => new Uint8Array(encodePng([new Uint8Array(w * h * 4).fill(200).buffer], w, h, 0))
		const bytes = await buildScanPdf([
			{ bytes: png(20, 30), kind: 'png', width: 20, height: 30 },
			{ bytes: png(30, 20), kind: 'png', width: 30, height: 20 }
		])
		const pdf = await readWithPdfjs(bytes)
		expect(pdf.numPages).toBe(2)
		expect((await pdf.getPage(1)).view).toEqual([0, 0, 561.33, 842])
		expect((await pdf.getPage(2)).view).toEqual([0, 0, 842, 561.33])
		await pdf.destroy()
	})

	test('a scan needs at least one page', async () => {
		await expect(buildScanPdf([])).rejects.toThrow('at least one page')
	})
})
