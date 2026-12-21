import { describe, expect, test } from 'bun:test'
import type { DrawingElement } from '@oxidian/drawing/model'
import type { HighlightAnnotation, UserRect } from '../core/types'
import { pageMarks, type PageMarks } from '../embed/layers'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { paintedLayers, paintPasses, shownBox, viewportGeometry } from './annotation-marks'

/** A highlight over a user-space rectangle on a page. */
const highlight = (page: number, quad: UserRect): HighlightAnnotation => ({ id: `h${page}`, type: 'highlight', page, map: 0, color: 'yellow', quads: [quad], quote: { exact: 'x' } }) as HighlightAnnotation

describe('marks placed where PDF.js drew the page', () => {
	// Each corpus file's marks are where PDF.js itself puts those rectangles on the canvas: offset crop
	// boxes, pages with their own /Rotate, and an extra turn.
	for (const [name, turn] of [
		['offsetBoxes', 0],
		['offsetBoxes', 90],
		['rotated', 0],
		['rotated', 270]
	] as const) {
		test(`${name}, turned ${turn}°`, async () => {
			const file = await corpusFile(name)
			const pdf = await readWithPdfjs(file.bytes)
			for (let page = 1; page <= pdf.numPages; page++) {
				const pdfPage = await pdf.getPage(page)
				const viewport = pdfPage.getViewport({ scale: 1.5, rotation: (pdfPage.rotate + turn) % 360 })
				const [x1, y1, x2, y2] = pdfPage.view
				const quad: UserRect = [x1 + 40, y1 + 60, x1 + 140, y1 + 90]
				const [box] = pageMarks([highlight(page, quad)], page, viewportGeometry(viewport), paintedLayers).highlights.map((mark) => mark.box)
				const [ax, ay, bx, by] = viewport.convertToViewportRectangle(quad)
				const expected = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) }
				for (const key of ['x', 'y', 'w', 'h'] as const) expect(box[key] * viewport.scale).toBeCloseTo(expected[key], 3)
				expect(shownBox(viewport).w * viewport.scale).toBeCloseTo(viewport.width, 6)
				expect(x2 > x1 && y2 > y1).toBe(true)
			}
			await pdf.destroy()
		})
	}
})

describe('paint passes', () => {
	test('covers first, then highlights and highlighter strokes to multiply, then the rest; no bookmarks', () => {
		const stroke = { id: 's', type: 'stroke', x: 0, y: 0, w: 1, h: 1, points: [] } as unknown as DrawingElement
		const marker = { ...stroke, id: 'm', highlighter: true } as unknown as DrawingElement
		const box = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 1, h: 1 } as unknown as DrawingElement
		const part = { id: 'p', type: 'piece', x: 0, y: 0, w: 1, h: 1, from: { page: 1, map: 0, rect: [0, 0, 1, 1] }, paper: '#ffffff' } as unknown as DrawingElement
		const marks: PageMarks = {
			highlights: [{ id: 'h', box: { x: 0, y: 0, w: 1, h: 1 }, color: 'yellow', style: 'highlight' }],
			covers: [{ id: 'c', box: { x: 0, y: 0, w: 1, h: 1 }, paper: '#fff' }],
			elements: [stroke, marker, part, box],
			bookmarks: [{ id: 'b', name: 'B', edge: 'right', at: 3 }]
		}
		const passes = paintPasses(marks)
		// (A moved part is drawn from the PDF, so it's no mark in any pass.)
		expect(passes.pieces as DrawingElement[]).toEqual([part])
		expect(passes.under).toEqual({ highlights: [], covers: marks.covers, elements: [], bookmarks: [] })
		expect(passes.blended).toEqual({ highlights: marks.highlights, covers: [], elements: [marker], bookmarks: [] })
		expect(passes.over).toEqual({ highlights: [], covers: [], elements: [stroke, box], bookmarks: [] })
	})
})
