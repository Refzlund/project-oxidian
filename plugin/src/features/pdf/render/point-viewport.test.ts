import { expect, test } from 'bun:test'
import { PDFDocument, PDFName, PDFNumber } from '@cantoo/pdf-lib'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import type { PdfPage } from './pdfjs-types'
import { pointViewport } from './point-viewport'

/** A 400 × 300 page as PDF.js reads it, with a `/UserUnit` or none. */
async function pageWith(unit: number | null): Promise<PdfPage> {
	const made = await PDFDocument.create({ updateMetadata: false })
	const page = made.addPage([400, 300])
	if (unit !== null) page.node.set(PDFName.of('UserUnit'), PDFNumber.of(unit))
	return (await (await readWithPdfjs(await made.save())).getPage(1)) as unknown as PdfPage
}

test('a page with a /UserUnit gets a viewport of its size in points, as every other page', async () => {
	const large = await pageWith(2)
	// (What PDF.js gives by itself: the page twice its slot.)
	expect(large.getViewport({ scale: 1 }).width).toBe(800)
	const viewport = pointViewport(large, { scale: 1.5 })
	expect([viewport.width, viewport.height]).toEqual([600, 450])
	// (What the text layer is laid out by has no unit in it.)
	expect(large.getViewport({ scale: 1 }).rawDims).toMatchObject({ pageWidth: 400, pageHeight: 300 })
	const turned = pointViewport(large, { scale: 1, rotation: 90 })
	expect([turned.width, turned.height]).toEqual([300, 400])
	const plain = pointViewport(await pageWith(null), { scale: 1.5 })
	expect([plain.width, plain.height]).toEqual([600, 450])
})
