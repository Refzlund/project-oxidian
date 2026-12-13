import { describe, expect, test } from 'bun:test'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfToMarkdown } from '../convert/markdown'
import type { PdfDocument } from '../render/pdfjs-types'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { placeWords, textItemsOf } from '../ocr/placement'
import type { OcrWord } from '../ocr/words'
import { extractPdf, fontStyleOf } from './markdown-extract'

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
