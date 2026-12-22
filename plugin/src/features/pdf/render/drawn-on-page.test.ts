import { describe, expect, test } from 'bun:test'
import { PDFDocument, PDFName, rgb, StandardFonts, type PDFPage } from '@cantoo/pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { addPath, type Shapes } from '../core/drawn-shapes'
import type { UserRect } from '../core/types'
import { walkPage } from '../write/content'
import { drawOutlined } from '../write/drawn-letters-in-tests'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { drawnOnPage } from './drawn-on-page'

/*
	Where a page draws something that may be letters: read from PDF.js's operations, as the view does, it's what a copy
	reads from the PDF's content (`write/content.ts`), or what's marked in one isn't what's removed in the other.
*/

const OPS = pdfjs.OPS as unknown as Record<string, number>
const whole: UserRect = [0, 0, 600, 800]

/** A page of 600 by 800, read both ways. */
async function read(draw: (page: PDFPage, doc: PDFDocument) => Promise<void> | void) {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const page = doc.addPage([600, 800])
	await draw(page, doc)
	const bytes = await doc.save()

	const inCopy: Shapes = { letters: [], plain: [] }
	walkPage((await PDFDocument.load(bytes)).getPage(0), (event) => {
		if (event.kind === 'image') inCopy.letters.push(event.box)
		if (event.kind === 'path') addPath(inCopy, event.outlines, event)
	})
	const file = await readWithPdfjs(bytes)
	const { fnArray, argsArray } = await (await file.getPage(1)).getOperatorList()
	await file.destroy()
	return { inView: drawnOnPage(fnArray, argsArray, OPS, whole), inCopy }
}

/** Boxes to a tenth of a point, in no order. */
const rounded = (boxes: readonly UserRect[]) => boxes.map((box) => box.map((n) => Math.round(n * 10) / 10).join(' ')).sort()
const about = ({ letters, plain }: Shapes) => ({ letters: rounded(letters), plain: rounded(plain) })
const operators = (page: PDFPage, content: string) => page.node.addContentStream(page.doc.context.register(page.doc.context.flateStream(content)))

describe('what may be letters', () => {
	test('drawn letters are, one by one; so are pictures, and what’s drawn under a turned or shrunk matrix', async () => {
		const { inView, inCopy } = await read(async (page, doc) => {
			await drawOutlined(page, 'Abc 1', { x: 100, y: 700, size: 20 })
			operators(page, 'q 0 0.5 -0.5 0 300 300 cm 2 w 0 0 m 10 40 50 60 80 10 c S Q')
			const inner = await PDFDocument.create()
			await drawOutlined(inner.addPage([50, 20]), 'Q', { x: 5, y: 3, size: 14 })
			page.drawPage((await doc.embedPdf(inner))[0], { x: 400, y: 500, xScale: 2, yScale: 3 })
			const pixel = await doc.embedPng(Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0)))
			page.drawImage(pixel, { x: 50, y: 60, width: 70, height: 80 })
		})
		expect(about(inView)).toEqual(about(inCopy))
		// (A picture, the curve, five outlines of "Abc 1" with their counters, and two of "Q".)
		expect(inView.letters.length).toBeGreaterThanOrEqual(9)
		expect(about(inView).letters).toContain('50 60 120 140')
	})

	test('a page’s text isn’t; nor are a table’s lines, its sides, or the colour behind its rows', async () => {
		const { inView, inCopy } = await read(async (page, doc) => {
			page.drawText('Words', { x: 100, y: 700, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) })
			page.drawRectangle({ x: 60, y: 400, width: 300, height: 14, color: rgb(0.8, 0.8, 0.9) })
			page.drawRectangle({ x: 60, y: 300, width: 40, height: 16, color: rgb(0.8, 0.8, 0.9) })
			page.drawRectangle({ x: 60, y: 200, width: 300, height: 120, borderWidth: 1, borderColor: rgb(0, 0, 0) })
			page.drawLine({ start: { x: 60, y: 500 }, end: { x: 90, y: 500 }, thickness: 0.5 })
			// (A whole grid in one path, as some programs write it.)
			operators(page, '0.5 w 60 600 m 360 600 l 60 620 m 360 620 l 100 500 m 100 700 l S')
		})
		expect(about(inView)).toEqual(about(inCopy))
		expect([inView.letters, inView.plain.length]).toEqual([[], 10])
	})

	test('strokes that may be one are: a short upright one, a dash, a slanted line; and a small box’s sides, but not all that’s in it', async () => {
		const { inView, inCopy } = await read((page) => operators(page, '1 w 100 100 m 100 109 l S 200 100 6 1 re f 300 100 m 340 140 l S 400 100 60 16 re S'))
		expect(about(inView)).toEqual(about(inCopy))
		expect(about(inView).letters).toEqual(rounded([[99.5, 99.5, 100.5, 109.5], [200, 100, 206, 101], [299, 99, 341, 141], [399.5, 99.5, 400.5, 116.5], [459.5, 99.5, 460.5, 116.5]]))
	})

	test('what a form draws is where its own matrix puts it; the lines after it are as thick as before', async () => {
		const { inView, inCopy } = await read((page) => {
			const { context } = page.doc
			const form = context.register(context.flateStream('8 w 0 0 m 10 10 l S', { Type: 'XObject', Subtype: 'Form', BBox: [-20, -20, 50, 50], Matrix: [2, 0, 0, 3, 100, 200] }))
			page.node.set(PDFName.of('Resources'), context.obj({ XObject: { F1: form } }))
			operators(page, '1 w /F1 Do 300 400 m 310 420 l S')
		})
		expect(about(inView)).toEqual({ letters: rounded([[76, 176, 144, 254], [299, 399, 311, 421]]), plain: [] })
		expect(about(inView)).toEqual(about(inCopy))
	})

	test('what a pattern fills is, whatever its shape: there may be letters in it', async () => {
		const { inView, inCopy } = await read((page) => {
			const { context } = page.doc
			const tile = context.register(context.flateStream('0 0 5 5 re f', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 10, 10], XStep: 10, YStep: 10, Resources: {} }))
			page.node.set(PDFName.of('Resources'), context.obj({ Pattern: { P1: tile } }))
			operators(page, 'q /Pattern cs /P1 scn 100 100 300 40 re f 0 g 100 300 300 40 re f /Pattern cs /P1 scn Q 100 200 300 40 re f')
		})
		expect(about(inView)).toEqual(about(inCopy))
		expect(about(inView)).toEqual({ letters: ['100 100 400 140'], plain: ['100 200 400 240', '100 300 400 340'] })
	})

	test('what’s seen through a clip of another shape than a rectangle, or a soft mask, is, whatever its own shape', async () => {
		const { inView, inCopy } = await read(async (page, doc) => {
			const { context } = doc
			const group = context.register(context.flateStream('1 g 150 405 50 9 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 600, 800], Group: { S: 'Transparency', CS: 'DeviceGray' } }))
			const form = context.register(context.flateStream('100 500 300 40 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 600, 800] }))
			page.drawText('Words', { x: 500, y: 20, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) })
			const resources = page.node.normalizedEntries().Resources
			resources.set(PDFName.of('ExtGState'), context.obj({ Masked: { SMask: { S: 'Luminosity', G: group } }, Unmasked: { SMask: 'None' } }))
			resources.set(PDFName.of('XObject'), context.obj({ F1: form }))
			const [font] = [...page.node.normalizedEntries().Font.keys()]
			operators(
				page,
				[
					// (Two rectangles are no rectangle; nor is a triangle, or letters.)
					'q 100 100 40 40 re 200 100 40 40 re W n 100 100 300 40 re f Q',
					'q 0 0 m 600 0 l 300 800 l h W n 100 200 300 40 re f Q',
					`q BT ${font} 40 Tf 7 Tr 100 300 Td (1234) Tj ET 100 300 300 40 re f Q`,
					'q /Masked gs 100 400 300 40 re f /F1 Do /Unmasked gs 100 600 300 40 re f Q',
					'q 0 0 600 800 re W n 100 650 300 40 re f Q 100 700 300 40 re f'
				].join('\n')
			)
		})
		expect(about(inCopy)).toEqual({ letters: [100, 200, 300, 400, 500].map((y) => `100 ${y} 400 ${y + 40}`), plain: [600, 650, 700].map((y) => `100 ${y} 400 ${y + 40}`) })
		// (PDF.js draws the mask as well, in what's seen through it.)
		expect(about(inView)).toEqual({ ...about(inCopy), letters: rounded([...inCopy.letters, [150, 405, 200, 414]]) })
	})

	test('an annotation is, whole, whatever it’s drawn with', async () => {
		const { inView } = await read((page) => {
			const { context } = page.doc
			const look = context.register(context.flateStream('0 0 100 1 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 40] }))
			page.node.set(PDFName.of('Annots'), context.obj([context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [200, 300, 300, 340], AP: { N: look }, F: 4 }))]))
		})
		expect(about(inView)).toEqual({ letters: ['200 300 300 340'], plain: [] })
	})
})

test('a path or a picture handed over in a way this doesn’t know counts as anywhere on the page', () => {
	const drawn = (...calls: [string, unknown[]][]) => drawnOnPage(calls.map(([name]) => OPS[name]), calls.map(([, args]) => args), OPS, whole).letters
	expect(drawn(['constructPath', [[OPS.moveTo, OPS.lineTo], [0, 0, 5, 5], [0, 5, 0, 5]]])).toEqual([whole])
	expect(drawn(['constructPath', [OPS.fill, ['M0 0'], [0, 0, 5, 5]]])).toEqual([whole])
	expect(drawn(['constructPath', [OPS.fill, [Float32Array.of(9, 1, 2)], [0, 0, 5, 5]]])).toEqual([whole])
	expect(drawn(['shadingFill', ['p1']])).toEqual([whole])
	expect(drawn(['paintImageMaskXObjectGroup', [[]]])).toEqual([whole])
	// (Only clipped to, or empty, it paints nothing.)
	expect(drawn(['constructPath', [OPS.endPath, [Float32Array.of(0, 1, 2)], [0, 0, 5, 5]]], ['constructPath', [OPS.fill, [null], null]])).toEqual([])
})
