import { describe, expect, test } from 'bun:test'
import { degrees, PDFDocument } from '@cantoo/pdf-lib'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { placeWords, textItemsOf } from './placement'
import { wordsFromBlocks, type OcrWord, type TesseractBlock } from './words'

/** A word at a box in the picture, on a line of the given baseline and height. */
const word = (text: string, x0: number, x1: number, baseline: number, line = 0, lineHeight = 30): OcrWord => ({
	text,
	box: { x0, y0: baseline - 22, x1, y1: baseline + 6 },
	baseline,
	lineHeight,
	confidence: 90,
	line
})

/** A page with an offset media box, a smaller crop box and a turn, as PDF.js shows it. */
async function turnedPage(turn: number) {
	const doc = await PDFDocument.create()
	const page = doc.addPage([612, 792])
	page.setMediaBox(-20, 30, 632, 762)
	page.setCropBox(10, 50, 480, 700)
	page.setRotation(degrees(turn))
	const pdf = await readWithPdfjs(await doc.save())
	return { pdf, page: await pdf.getPage(1), geometry: { mediaBox: [-20, 30, 612, 792] as [number, number, number, number], cropBox: [10, 50, 490, 750] as [number, number, number, number], rotate: turn as 0 | 90 | 180 | 270 } }
}

describe('recognised words on the page', () => {
	for (const turn of [0, 90, 180, 270]) {
		test(`land where PDF.js says the picture's pixels are, on a page turned ${turn}°`, async () => {
			const { pdf, page, geometry } = await turnedPage(turn)
			// The picture as `renderPage` draws it: PDF.js's viewport at 300 dpi.
			const viewport = page.getViewport({ scale: 300 / 72, rotation: page.rotate })
			const picture = { width: Math.round(viewport.width), height: Math.round(viewport.height) }
			const words = [word('Searchable', 400, 900, 500), word('scans', 940, 1180, 500), word('below', 400, 640, 620, 1)]
			const placed = placeWords(words, picture, geometry)

			expect(placed.map((p) => [p.word, p.endsLine])).toEqual([
				['Searchable', false],
				['scans', true],
				['below', true]
			])
			for (const [i, p] of placed.entries()) {
				const w = words[i]
				const [ox, oy] = viewport.convertToPdfPoint(w.box.x0, w.baseline)
				const [ex, ey] = viewport.convertToPdfPoint(w.box.x1, w.baseline)
				const [tx, ty] = viewport.convertToPdfPoint(w.box.x0, w.baseline - w.lineHeight)
				expect(p.origin.x).toBeCloseTo(ox, 1)
				expect(p.origin.y).toBeCloseTo(oy, 1)
				expect(p.origin.x + p.along.x * p.width).toBeCloseTo(ex, 1)
				expect(p.origin.y + p.along.y * p.width).toBeCloseTo(ey, 1)
				expect(p.origin.x + p.up.x * p.size).toBeCloseTo(tx, 1)
				expect(p.origin.y + p.up.y * p.size).toBeCloseTo(ty, 1)
			}
			await pdf.destroy()
		})
	}

	test('leave out words with no width or height', () => {
		const geometry = { mediaBox: [0, 0, 612, 792] as [number, number, number, number], cropBox: [0, 0, 612, 792] as [number, number, number, number], rotate: 0 as const }
		const flat = { ...word('flat', 10, 10, 50), lineHeight: 0 }
		expect(placeWords([word('ok', 10, 40, 50), word('thin', 50, 50, 50), flat], { width: 612, height: 792 }, geometry).map((p) => p.word)).toEqual(['ok'])
	})

	test('scale each direction by the picture’s own size', () => {
		const geometry = { mediaBox: [0, 0, 612, 792] as [number, number, number, number], cropBox: [0, 0, 612, 792] as [number, number, number, number], rotate: 0 as const }
		// A picture squeezed to half the page's width: each pixel across is two points, each pixel down one.
		const [placed] = placeWords([word('Wide', 100, 300, 100, 0, 40)], { width: 306, height: 792 }, geometry)
		expect({ origin: placed.origin, width: placed.width, size: placed.size }).toEqual({ origin: { x: 200, y: 692 }, width: 400, size: 40 })
	})

	test('give PDF to Markdown text items as PDF.js reports a word drawn there', () => {
		const geometry = { mediaBox: [0, 0, 612, 792] as [number, number, number, number], cropBox: [0, 0, 612, 792] as [number, number, number, number], rotate: 0 as const }
		const [item] = textItemsOf(placeWords([word('Title', 100, 300, 100, 0, 40)], { width: 1224, height: 1584 }, geometry))
		expect(item).toEqual({ str: 'Title', transform: [20, 0, 0, 20, 50, 742], width: 100, height: 20, fontName: 'oxidian-ocr', hasEOL: true })
	})
})

describe('Tesseract’s blocks', () => {
	const block = (lines: TesseractBlock['paragraphs'][number]['lines']): TesseractBlock => ({ paragraphs: [{ lines }] })

	test('become words in reading order, numbered by line, on their line’s baseline', () => {
		const blocks = [
			block([
				{
					bbox: { x0: 100, y0: 80, x1: 500, y1: 120 },
					baseline: { x0: 100, y0: 110, x1: 500, y1: 114 },
					words: [
						{ text: 'Hello', confidence: 95, bbox: { x0: 100, y0: 82, x1: 200, y1: 111 } },
						{ text: ' ', confidence: 0, bbox: { x0: 210, y0: 82, x1: 220, y1: 111 } },
						{ text: 'world', confidence: 88, bbox: { x0: 300, y0: 82, x1: 500, y1: 118 } }
					]
				}
			]),
			block([{ bbox: { x0: 100, y0: 200, x1: 300, y1: 250 }, baseline: null, words: [{ text: 'Next', confidence: 70, bbox: { x0: 100, y0: 200, x1: 300, y1: 240 } }] }])
		]
		const words = wordsFromBlocks(blocks)
		expect(words.map((w) => [w.text, w.line, w.lineHeight, w.confidence])).toEqual([
			['Hello', 0, 40, 95],
			['world', 0, 40, 88],
			['Next', 1, 50, 70]
		])
		// The baseline at each word's middle (150 and 400 along a line from y 110 to 114), else a fifth of the line up from its bottom.
		expect(words.map((w) => w.baseline)).toEqual([110.5, 113, 240])
		expect(wordsFromBlocks(null)).toEqual([])
	})
})

describe('where a word’s characters are', () => {
	const box = (x0: number, x1: number) => ({ x0, y0: 80, x1, y1: 100 })
	const edgesOf = (text: string, symbols: { text: string; bbox: ReturnType<typeof box> }[] | null) =>
		wordsFromBlocks([{ paragraphs: [{ lines: [{ bbox: box(100, 200), words: [{ text, confidence: 90, bbox: box(100, 200), symbols }] }] }] }])[0].edges

	test('letters meet halfway between their boxes; the word begins and ends where its own does', () => {
		expect(edgesOf('Hij', [{ text: 'H', bbox: box(101, 140) }, { text: 'i', bbox: box(150, 154) }, { text: 'j', bbox: box(160, 199) }])).toEqual([100, 145, 157, 200])
		// Boxes that overlap (a kerned pair) never run backwards.
		expect(edgesOf('AV', [{ text: 'A', bbox: box(100, 160) }, { text: 'V', bbox: box(150, 200) }])).toEqual([100, 155, 200])
	})

	test('a symbol of two characters shares its width; symbols that don’t spell the word say nothing', () => {
		expect(edgesOf('fin', [{ text: 'fi', bbox: box(100, 140) }, { text: 'n', bbox: box(160, 200) }])).toEqual([100, 125, 150, 200])
		expect(edgesOf('Hi', [{ text: 'H', bbox: box(100, 140) }])).toBeUndefined()
		expect(edgesOf('Hi', null)).toBeUndefined()
	})
})
