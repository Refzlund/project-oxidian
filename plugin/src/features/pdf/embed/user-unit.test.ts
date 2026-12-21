import { afterEach, beforeEach, expect, test } from 'bun:test'
import { PDFDocument, PDFName, PDFNumber } from '@cantoo/pdf-lib'
import { doc, installDomGlobals } from '../../../testing/obsidian-dom'
import { regionPng } from '../region/save-image'
import type { PageViewport, PdfDocument, PdfPage, RenderParams } from '../render/pdfjs-types'
import { drawPictureMask } from '../render/picture-outline'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { PagePicture } from './picture'

/*
	A page whose `/UserUnit` is 2 (large drawings) is read by the real PDF.js, which makes its viewports twice as
	large. An embed, a saved region and the pictures' mask cut their part of the page by its size in points, so each
	must ask for a viewport of that size, or it shows another part of the page. Only the drawing itself is a stand-in.
*/

const canvasProto = Object.getPrototypeOf(doc.createElement('canvas')) as Record<string, unknown>
const own = { getContext: canvasProto.getContext, toBlob: canvasProto.toBlob }
beforeEach(() => {
	installDomGlobals()
	canvasProto.getContext = () => ({ getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} })
	canvasProto.toBlob = (done: (blob: Blob) => void) => done(new Blob(['png']))
})
afterEach(() => void Object.assign(canvasProto, own))

/** A 400 × 300 page with a unit of 2, and the viewports it was drawn with. */
async function largePage() {
	const made = await PDFDocument.create({ updateMetadata: false })
	made.addPage([400, 300]).node.set(PDFName.of('UserUnit'), PDFNumber.of(2))
	const page = (await (await readWithPdfjs(await made.save())).getPage(1)) as unknown as PdfPage
	const drawn: PageViewport[] = []
	page.render = (params: RenderParams) => {
		drawn.push(params.viewport)
		return { promise: Promise.resolve(), cancel() {} } as ReturnType<PdfPage['render']>
	}
	return { page, pdf: { getPage: async () => page } as unknown as PdfDocument, drawn }
}

test('an embedded region of a page with a /UserUnit is cut from the page at its size in points', async () => {
	const { pdf, drawn } = await largePage()
	const look = { mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false } as never
	const picture = new PagePicture(doc.createElement('div'), { OPS: {} } as never, pdf, { page: 1, region: [40, 30, 140, 80], maxPixels: 1e6, filter: () => 'none', imageUrl: () => null })
	expect(await picture.load()).toEqual({ w: 100, h: 50 })
	await picture.render(2, look)
	expect([drawn[0].width, drawn[0].height]).toEqual([800, 600])
})

test('a region saved as a picture, too', async () => {
	const { pdf, drawn } = await largePage()
	await regionPng(pdf, 1, [40, 30, 140, 80])
	// (Two pixels a point.)
	expect([drawn[0].width, drawn[0].height]).toEqual([800, 600])
})

test("and the mask of the page's pictures lies over them", async () => {
	const { page } = await largePage()
	const mask = (await drawPictureMask(page, [[40, 30, 140, 80]], undefined, doc))!
	// The picture is 100 × 50 points from (40, 220), y down, at two pixels a point, with the mask's margin of 2.
	expect([mask.scale, mask.region]).toEqual([2, { x: 78, y: 438, w: 204, h: 104 }])
})
