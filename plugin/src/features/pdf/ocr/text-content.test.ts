import { describe, expect, test } from 'bun:test'
import { degrees, PDFDocument, StandardFonts } from '@cantoo/pdf-lib'
import type { PageGeometry } from '../core/types'
import { matchRects, pageText, placeRuns } from '../render/page-text'
import { isTextItem, type TextContent, type TextItem } from '../render/pdfjs-types'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { recognisedFont, recognisedText } from './text-content'
import type { OcrWord } from './words'

/*
	What a page's recognised words become, held to what PDF.js gives for the same words written as text: the page is
	written with Helvetica, PDF.js reads it, and the "recogniser" is given each word's place in a 300 dpi picture of
	it, worked out through PDF.js's own viewport.
*/

/** The lines on the page: each a list of [x, words] from its left, `y` down the page as shown, 12 pt type. */
const lines: { y: number; parts: [number, string][] }[] = [
	{ y: 80, parts: [[60, 'Reminder about the test']] },
	{ y: 100, parts: [[60, 'Please answer (all) before Friday.']] },
	{ y: 200, parts: [[60, 'Date'], [180, 'Signature']] }
]
const size = 12

/** The page turned by `turn`, the lines upright as it is shown, with a crop box off the origin. */
async function writtenPage(turn: 0 | 90 | 180 | 270) {
	const doc = await PDFDocument.create()
	const page = doc.addPage([640, 760])
	page.setCropBox(20, 40, 600, 700)
	page.setRotation(degrees(turn))
	const font = await doc.embedFont(StandardFonts.Helvetica)
	// Where the page's text goes is asked of PDF.js, so nothing here leans on the code tested.
	const blank = await readWithPdfjs(await doc.save())
	const shown = (await blank.getPage(1)).getViewport({ scale: 1, rotation: turn })
	for (const { y, parts } of lines) for (const [x, text] of parts) {
		const [ux, uy] = shown.convertToPdfPoint(x, y)
		page.drawText(text, { x: ux, y: uy, size, font, rotate: degrees(turn) })
	}
	const pdf = await readWithPdfjs(await doc.save())
	const pdfPage = await pdf.getPage(1)
	const viewport = pdfPage.getViewport({ scale: 300 / 72, rotation: turn })
	const picture = { width: Math.round(viewport.width), height: Math.round(viewport.height) }

	// The recogniser's words: letters' boxes in the picture, from Helvetica's own widths and heights.
	const px = 300 / 72
	const words: OcrWord[] = []
	for (const [line, { y, parts }] of lines.entries()) for (const [x, text] of parts) {
		for (const match of text.matchAll(/\S+/g)) {
			// (Letter by letter: pdf-lib counts kerning in a text's width, and draws it without.)
			const at = (count: number) => (x + [...text.slice(0, count)].reduce((sum, letter) => sum + font.widthOfTextAtSize(letter, size), 0)) * px
			const edges = Array.from({ length: match[0].length + 1 }, (_, k) => at(match.index + k))
			const drop = /[(),gjpqy]/.test(match[0]) ? 0.21 : 0
			words.push({ text: match[0], box: { x0: edges[0], x1: edges.at(-1)!, y0: (y - 0.72 * size) * px, y1: (y + drop * size) * px }, baseline: y * px, lineHeight: size * px, confidence: 95, line, edges })
		}
	}
	const geometry: PageGeometry = { mediaBox: [0, 0, 640, 760], cropBox: [20, 40, 620, 740], rotate: turn }
	return { pdf, own: (await pdfPage.getTextContent()) as unknown as TextContent, words, picture, geometry }
}

/**
 * PDF.js marks a line's end on its last run, or (where the next line is a text object of its own, as pdf-lib writes
 * them) on an empty run after it: brought to the first form, which the recognised text always has.
 */
function endsOnRuns(items: readonly TextItem[]): TextItem[] {
	const out: TextItem[] = []
	for (const item of items) {
		if (!item.str && item.hasEOL && out.length) out[out.length - 1] = { ...out[out.length - 1], hasEOL: true }
		else out.push(item)
	}
	return out
}

describe('recognised words are the text content PDF.js gives for the same words', () => {
	for (const turn of [0, 90, 180, 270] as const) {
		test(`run for run, on a page turned ${turn}° with a crop box`, async () => {
			const { pdf, own, words, picture, geometry } = await writtenPage(turn)
			const { content, edges } = recognisedText(words, picture, geometry)
			const [theirs, ours] = [own, content].map((c) => endsOnRuns(c.items.filter(isTextItem)))
			// The same runs in the same order: words with their spaces, a wide gap as a run of its own, lines' ends.
			const shape = (item: TextItem) => [item.str, item.dir, item.hasEOL]
			expect(ours.map(shape)).toEqual(theirs.map(shape))
			expect(pageText(content).text).toBe(pageText(own).text)
			for (const [i, item] of ours.entries()) {
				if (!item.str.trim()) continue
				expect(Math.abs(item.width - theirs[i].width)).toBeLessThan(0.5)
				expect(Math.abs(item.height - theirs[i].height)).toBeLessThan(1.6)
				for (const k of [4, 5]) expect(Math.abs(item.transform[k] - theirs[i].transform[k])).toBeLessThan(0.3)
				// Turned the way PDF.js's is: each of the four numbers the same share of the type size.
				for (const k of [0, 1, 2, 3]) expect(item.transform[k] / item.height).toBeCloseTo(theirs[i].transform[k] / theirs[i].height, 3)
				// Every field PDF.js gives, and no other.
				expect(Object.keys(item).sort()).toEqual(Object.keys(theirs[i]).sort())
				expect(edges[i]).toHaveLength(item.str.length + 1)
			}
			expect(Object.keys(Object.values(own.styles)[0] as object).sort()).toEqual(Object.keys(content.styles[recognisedFont] as object).sort())

			// A stretch of it covers the letters: "answer" on the second line.
			const page = placeRuns(pageText(content), edges)
			const start = page.text.indexOf('answer')
			const [rect] = matchRects(page, start, start + 6)
			const word = words.find((w) => w.text === 'answer')!
			const shownPage = (await pdf.getPage(1)).getViewport({ scale: 300 / 72, rotation: turn })
			const [ax, ay, bx, by] = shownPage.convertToViewportRectangle(rect)
			expect(Math.min(ax, bx)).toBeCloseTo(word.box.x0, 0)
			expect(Math.max(ax, bx)).toBeCloseTo(word.box.x1, 0)
			expect(Math.min(ay, by)).toBeLessThan(word.box.y0 + 2)
			expect(Math.max(ay, by)).toBeGreaterThan(word.box.y1 - 2)
			await pdf.destroy()
		})
	}
})

describe('what is read badly', () => {
	const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
	const picture = { width: 612, height: 792 }
	const word = (text: string, x0: number, x1: number, extra: Partial<OcrWord> = {}): OcrWord => ({ text, box: { x0, y0: 91, x1, y1: 100 }, baseline: 100, lineHeight: 12, confidence: 90, line: 0, ...extra })
	const strings = (words: OcrWord[]) => recognisedText(words, picture, letter).content.items.map((item) => (item as TextItem).str)

	test('rules and specks seen as letters are left out, a doubtful word is kept', () => {
		expect(strings([word('Name', 72, 100), word('|', 104, 106, { confidence: 50 }), word('___', 110, 200, { confidence: 40 }), word('Hansen', 104, 140, { confidence: 41 }), word('iw', 210, 214, { confidence: 9 })])).toEqual(['Name Hansen'])
		expect(strings([word('~', 72, 74, { confidence: 5 })])).toEqual([])
		expect(recognisedText([], picture, letter).content.items).toEqual([])
	})

	test('a tall rule read into a line doesn’t make its letters bigger, nor does a word touching the line below', () => {
		const heightOf = (words: OcrWord[]) => (recognisedText(words, picture, letter).content.items[0] as TextItem).height
		const plain = heightOf([word('We', 72, 90), word('asked', 94, 120), word('you', 124, 140)])
		expect(plain).toBeCloseTo(9 / 0.8, 5)
		expect(heightOf([word('We', 72, 90), word('asked', 94, 120), word('you', 124, 140), word('I', 142, 144, { box: { x0: 142, y0: 60, x1: 144, y1: 130 }, confidence: 90 })])).toBeCloseTo(plain, 5)
		expect(heightOf([word('We', 72, 90), word('gjp', 94, 120, { box: { x0: 94, y0: 91, x1: 120, y1: 112 } })])).toBeLessThanOrEqual(plain * 1.3)
	})

	test('a leaning scan’s line leans, a level one with uneven words stays level', () => {
		const transformOf = (rise: number) => (recognisedText([word('Leaning', 72, 120, { baseline: 100 }), word('line', 500, 540, { baseline: 100 - rise, box: { x0: 125, y0: 91 - rise, x1: 540, y1: 100 - rise } })], picture, letter).content.items[0] as TextItem).transform
		const [a, b, c, d] = transformOf(20)
		expect(b / a).toBeCloseTo(20 / (540 - 72), 3)
		expect(a * c + b * d).toBeCloseTo(0, 6)
		expect(transformOf(1).slice(1, 3)).toEqual([0, 0])
	})
})
