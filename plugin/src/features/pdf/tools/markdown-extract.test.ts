import { describe, expect, test } from 'bun:test'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfToMarkdown } from '../convert/markdown'
import type { PdfDocument } from '../render/pdfjs-types'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { placeWords, textItemsOf } from '../ocr/placement'
import type { OcrWord } from '../ocr/words'
import { markdownOutcome } from './actions'
import { extractPdf, fontStyleOf, maxPictures, savedOnce } from './markdown-extract'

describe('font styles', () => {
	test('weight and slant come from the real name, or PDF.js’s own flags', () => {
		expect(fontStyleOf({ name: 'ABCDEF+Arial-BoldItalicMT' })).toEqual({ name: 'ABCDEF+Arial-BoldItalicMT', bold: true, italic: true })
		expect(fontStyleOf({ name: 'Times-Roman', bold: true })).toEqual({ name: 'Times-Roman', bold: true, italic: false })
		expect(fontStyleOf(undefined, 'sans-serif')).toEqual({ name: 'sans-serif', bold: false, italic: false })
		// A subset prefix that happens to spell a style word doesn't count.
		expect(fontStyleOf({ name: 'BOLDXX+Garamond' })).toMatchObject({ bold: false })
	})
})

describe('reading a PDF for its note', () => {
	test('every page’s text items, fonts and links reach the converter, and the note holds the text', async () => {
		const file = await corpusFile('text')
		const pdf = (await readWithPdfjs(file.bytes)) as unknown as PdfDocument
		const extracted = await extractPdf(pdf, pdfjs.OPS as Record<string, number>)
		expect(extracted.pages).toHaveLength(file.pages)
		expect(extracted.textless).toEqual([])
		expect(Object.keys(extracted.fonts).length).toBeGreaterThan(0)
		const note = pdfToMarkdown(extracted.pages, { file: 'Paper.pdf', fonts: extracted.fonts })
		for (const [i, words] of file.pageText.entries()) {
			expect(note).toContain(`[[Paper.pdf#page=${i + 1}|p. ${i + 1}]]`)
			// Every word, not runs of them: a sentence running on across a page break is joined by design.
			for (const word of words.split(' ').filter(Boolean)) expect(note).toContain(word)
		}
		await pdf.destroy()
	})

	test('a scan’s pages have no text, and each becomes one picture when pictures are saved', async () => {
		const file = await corpusFile('scanned')
		const pdf = (await readWithPdfjs(file.bytes)) as unknown as PdfDocument
		const saved: (string | null)[] = []
		const extracted = await extractPdf(pdf, pdfjs.OPS as Record<string, number>, async (page, rect) => {
			saved.push(rect ? `${page}:part` : `${page}:whole`)
			return `Scan p${page}.jpg`
		})
		expect(extracted.textless).toEqual([1, 2])
		expect(saved).toEqual(['1:whole', '2:whole'])
		expect(pdfToMarkdown(extracted.pages)).toContain('![[Scan p1.jpg]]')
		await pdf.destroy()
	})

	test('a scan’s page read by OCR becomes text instead of a picture; one OCR reads nothing on stays a picture', async () => {
		const file = await corpusFile('scanned')
		const pdf = (await readWithPdfjs(file.bytes)) as unknown as PdfDocument
		const geometry = { mediaBox: [0, 0, 612, 792] as [number, number, number, number], cropBox: [0, 0, 612, 792] as [number, number, number, number], rotate: 0 as const }
		// What OCR would read on page 1 of a 300 dpi picture: a heading line, then a sentence.
		const line = (texts: string[], baseline: number, lineHeight: number, line: number): OcrWord[] =>
			texts.map((text, i) => ({ text, box: { x0: 300 + i * 260, y0: baseline - lineHeight * 0.8, x1: 300 + i * 260 + 220, y1: baseline + lineHeight * 0.2 }, baseline, lineHeight, confidence: 90, line }))
		const words = [...line(['Scanned', 'heading'], 400, 120, 0), ...line(['Body', 'text', 'read', 'back.'], 700, 60, 1)]
		const asked: number[] = []
		const saved: string[] = []
		const extracted = await extractPdf(
			pdf,
			pdfjs.OPS as Record<string, number>,
			async (page, rect) => (saved.push(`${page}:${rect ? 'part' : 'whole'}`), `Scan p${page}.jpg`),
			undefined,
			async (page) => (asked.push(page), page === 1 ? textItemsOf(placeWords(words, { width: 2550, height: 3300 }, geometry)) : [])
		)
		expect(asked).toEqual([1, 2])
		expect({ recognised: extracted.recognised, textless: extracted.textless, saved }).toEqual({ recognised: [1], textless: [2], saved: ['2:whole'] })
		const note = pdfToMarkdown(extracted.pages, { fonts: extracted.fonts })
		expect(note).toContain('Body text read back.')
		expect(note).toContain('Scanned heading')
		expect(note).toContain('![[Scan p2.jpg]]')
		expect(note).not.toContain('Scan p1.jpg')
		await pdf.destroy()
	})
})

describe('pictures', () => {
	const ops = pdfjs.OPS as Record<string, number>

	/**
	 * A PDF of `pages` pages with text, each painting one image `paints` times: a 30 pt picture at each of
	 * `places` positions in turn (`paintImageXObjectRepeat`, as a tiled background is drawn).
	 */
	function paintingPdf(pages: number, paints: number, places: number): PdfDocument {
		const positions = Array.from({ length: paints }, (_, i) => [(i % places) * 40, 100]).flat()
		const page = {
			view: [0, 0, 612, 792],
			getTextContent: async () => ({ items: [{ str: 'Text', transform: [12, 0, 0, 12, 72, 700], width: 24, height: 12, fontName: 'f' }], styles: {} }),
			getOperatorList: async () => ({ fnArray: [ops.paintImageXObjectRepeat], argsArray: [['img', 30, 30, positions]] }),
			getAnnotations: async () => [],
			cleanup: () => {}
		}
		return { numPages: pages, getPage: async () => page } as unknown as PdfDocument
	}

	test('a picture painted many times at one place is saved once', async () => {
		const saved: string[] = []
		const extracted = await extractPdf(paintingPdf(1, 500, 1), ops, async (page, rect, index) => (saved.push(`${page}:${index}`), `p${page} ${index}.png`))
		expect(saved).toEqual(['1:0'])
		expect(extracted.pages[0].images).toHaveLength(1)
	})

	test('past the most a page or a PDF keeps, pictures are left out and counted for the notice', async () => {
		const saves: number[] = []
		// 10,000 places on one page: every one would render the page and write a file.
		const one = await extractPdf(paintingPdf(1, 10_000, 10_000), ops, async (page) => (saves.push(page), 'x.png'))
		expect(saves.length).toBe(maxPictures.perPage)
		expect(one.picturesLeftOut).toBe(10_000 - maxPictures.perPage)
		// Many pages, each under the page's limit, reach the PDF's.
		saves.length = 0
		const many = await extractPdf(paintingPdf(100, maxPictures.perPage, maxPictures.perPage), ops, async (page) => (saves.push(page), 'x.png'))
		expect(saves.length).toBe(maxPictures.perPdf)
		expect(many.picturesLeftOut).toBe(100 * maxPictures.perPage - maxPictures.perPdf)
	})

	test('past the most page pictures a PDF keeps, pages without text are left out and counted for the notice', async () => {
		// Every page without text, as a PDF of drawn shapes is: each would be a whole-page picture.
		const blank = { view: [0, 0, 612, 792], getTextContent: async () => ({ items: [], styles: {} }), getOperatorList: async () => ({ fnArray: [], argsArray: [] }), getAnnotations: async () => [], cleanup: () => {} }
		const pages = maxPictures.wholePages + 40
		const doc = { numPages: pages, getPage: async () => blank } as unknown as PdfDocument
		const saved: number[] = []
		const extracted = await extractPdf(doc, ops, async (page, rect) => (rect ? null : (saved.push(page), `p${page}.jpg`)))
		expect(saved).toEqual(Array.from({ length: maxPictures.wholePages }, (_, i) => i + 1))
		expect(extracted.pagePicturesLeftOut).toBe(40)
		// Every one is still a page without text.
		expect(extracted.textless).toHaveLength(pages)
	})

	test('the notice says how many page pictures and pictures were left out', () => {
		const said = markdownOutcome('Paper.md', { textless: Array.from({ length: 540 }, (_, i) => i + 1), recognised: [], picturesLeftOut: 3, pagePicturesLeftOut: 40 }, undefined)
		expect(said).toBe(
			`Saved Paper.md. 500 pages have no text and are included as pictures. 40 more pages without text were left out: a note keeps at most ${maxPictures.wholePages} page pictures. 3 pictures were left out: a note keeps at most ${maxPictures.perPage} a page and ${maxPictures.perPdf} in all.`
		)
	})

	test('pictures with the same bytes are written once, and embedded under the one name', async () => {
		const written: string[] = []
		const save = savedOnce(async (bytes, name) => (written.push(name), name), async (bytes) => [...bytes].join(','))
		const names = [await save(new Uint8Array([1, 2]), 'a.png'), await save(new Uint8Array([3]), 'b.png'), await save(new Uint8Array([1, 2]), 'c.png')]
		expect(names).toEqual(['a.png', 'b.png', 'a.png'])
		expect(written).toEqual(['a.png', 'b.png'])
	})
})
