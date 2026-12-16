import { afterAll, expect, test } from 'bun:test'
import { PDFDocument, PDFName, PDFNumber } from '@cantoo/pdf-lib'
import { appendContent } from '../testing/corpus'
import { testRenderer } from './pdfjs-in-tests'

const renderer = testRenderer()
afterAll(() => renderer.close())

/** The mean of an area's red channel: 0 black, 255 white. */
const meanRed = ({ data }: { data: Uint8Array | Uint8ClampedArray }) => {
	let sum = 0
	for (let i = 0; i < data.length; i += 4) sum += data[i]
	return sum / (data.length / 4)
}

test('an area of a page with /UserUnit is cut from where PDF.js drew it', async () => {
	// Review, 2026-12-12: PDF.js scales a page by its /UserUnit; the cut assumed one unit is one point.
	const doc = await PDFDocument.create({ updateMetadata: false })
	const page = doc.addPage([306, 396])
	page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2))
	appendContent(page, '0 g 0 0 153 396 re f')
	const bytes = await doc.save()
	expect(meanRed(await renderer.renderArea(bytes, 1, [10, 10, 140, 380]))).toBeLessThan(10)
	expect(meanRed(await renderer.renderArea(bytes, 1, [166, 10, 296, 380]))).toBeGreaterThan(245)
})
