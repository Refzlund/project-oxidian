import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import * as real from 'obsidian'
import { degrees, PDFDocument } from '@cantoo/pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PieceAnnotation } from '../core/pieces'
import type { Annotation, UserRect } from '../core/types'
import type { PdfDocument } from '../render/pdfjs-types'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs } from '../write/pdfjs-in-tests'

/*
	A region saved as a picture, drawn by the real PDF.js on a real canvas: parts of the pages moved elsewhere are in it
	where they are now, and gone where they were. (So this grades the pixels of a moved part on every canvas it's drawn
	on: a thumbnail's, *PDF to images*', a picture's in *PDF to Markdown*.)
*/

mock.module('obsidian', () => ({ ...real, loadPdfJs: async () => pdfjs }))
const { regionPng } = await import('./save-image')

/** The pixels of the picture last encoded. */
let saved = { width: 0, height: 0, data: new Uint8ClampedArray() }
const outside = globalThis as { createEl?: unknown }
const ownCreateEl = outside.createEl
let factory: { create(width: number, height: number): { canvas: HTMLCanvasElement } }

/** A canvas that draws, as the plugin's own does, and gives its pixels here when it's encoded. */
function canvas(): HTMLCanvasElement {
	const made = factory.create(1, 1).canvas
	return Object.assign(made, {
		ownerDocument: { createElement: canvas },
		remove() {},
		toBlob(done: (blob: Blob) => void) {
			const { width, height } = made
			saved = { width, height, data: made.getContext('2d')!.getImageData(0, 0, width, height).data }
			done(new Blob(['png']))
		}
	})
}

beforeAll(() => (outside.createEl = canvas))
afterAll(() => (outside.createEl = ownCreateEl))

/** The mean of each channel over a region of page 1 as it's saved. */
async function colourOf(bytes: Uint8Array, rect: UserRect, annotations: readonly Annotation[]): Promise<number[]> {
	const doc = await readWithPdfjs(bytes)
	factory = (doc as unknown as { canvasFactory: typeof factory }).canvasFactory
	await regionPng(doc as unknown as PdfDocument, 1, rect, annotations)
	await doc.destroy()
	const sum = [0, 0, 0]
	for (let i = 0; i < saved.data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += saved.data[i + c]
	return sum.map((n) => Math.round((n / (saved.data.length / 4)) * 10) / 10)
}

const line: UserRect = [70, 665, 292, 683]
const place = ([l, b, r, t]: UserRect, x: number, y: number): UserRect => [l + x, b + y, r + x, t + y]
const moved = (extra: Partial<PieceAnnotation> = {}): Annotation[] => [{ id: 'p', type: 'piece', page: 1, map: 0, x: 270, y: 295, w: 222, h: 18, from: { page: 1, map: 0, rect: line }, paper: '#ffffff', ...extra } as unknown as Annotation]

test('a part moved into the region is in the picture as it was, and what it left is paper, on a turned page too', async () => {
	const { bytes: upright } = await corpusFile('text')
	const doc = await PDFDocument.load(upright)
	doc.getPage(0).setRotation(degrees(90))
	for (const bytes of [upright, await doc.save()]) {
		const was = await colourOf(bytes, line, [])
		expect(was[0]).toBeLessThan(250)
		expect(await colourOf(bytes, place(line, 200, -370), [])).toEqual([255, 255, 255])
		const now = await colourOf(bytes, place(line, 200, -370), moved())
		expect(Math.abs(now[0] - was[0])).toBeLessThan(1)
		// A region that begins inside the part shows its own share of it.
		const half: UserRect = [180, 665, 292, 683]
		expect(Math.abs((await colourOf(bytes, place(half, 200, -370), moved()))[0] - (await colourOf(bytes, half, []))[0])).toBeLessThan(1.5)
		expect(await colourOf(bytes, line, moved())).toEqual([255, 255, 255])
		expect(await colourOf(bytes, line, moved({ original: true }))).toEqual(was)
	}
})
