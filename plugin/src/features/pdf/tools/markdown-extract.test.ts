import { describe, expect, test } from 'bun:test'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfToMarkdown } from '../convert/markdown'
import type { PdfDocument } from '../render/pdfjs-types'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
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
})
