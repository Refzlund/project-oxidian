import { describe, expect, test } from 'bun:test'
import { PDFDocument } from '@cantoo/pdf-lib'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import { makeSearchable, type SearchableDeps } from './searchable'
import type { OcrWord } from './words'

/** A scanned page followed by a page that has text, then another scan. */
async function scansAroundText(): Promise<Uint8Array> {
	const doc = await PDFDocument.create()
	const scanned = await PDFDocument.load((await corpusFile('scanned')).bytes)
	const text = await PDFDocument.load((await corpusFile('text')).bytes)
	const [first, last] = await doc.copyPages(scanned, [0, 1])
	const [middle] = await doc.copyPages(text, [0])
	for (const page of [first, middle, last]) doc.addPage(page)
	return doc.save()
}

/** A word on line `line` of a 300 dpi picture. */
const word = (text: string, x0: number, line: number): OcrWord => ({ text, box: { x0, y0: 400 + line * 80, x1: x0 + 200, y1: 460 + line * 80 }, baseline: 450 + line * 80, lineHeight: 60, confidence: 90, line })

/** PDF.js standing in for the plugin's renderer and text check; a fake recogniser that "reads" one line per page. */
async function depsFor(bytes: Uint8Array) {
	const pdf = await readWithPdfjs(bytes)
	const pictured: number[] = []
	const progress: string[] = []
	const deps: SearchableDeps = {
		async picture(page) {
			pictured.push(page)
			const viewport = (await pdf.getPage(page)).getViewport({ scale: 300 / 72 })
			return { png: new Uint8Array([page]), width: Math.round(viewport.width), height: Math.round(viewport.height) }
		},
		async hasText(page) {
			const content = await (await pdf.getPage(page)).getTextContent()
			return content.items.some((item) => 'str' in item && item.str.trim() !== '')
		},
		// The picture's first byte is its page number here, so each page gets its own words.
		recognise: async (png) => [word(`Scan${png[0]}`, 300, 0), word('words', 560, 0)],
		progress: (text) => progress.push(text)
	}
	return { pdf, deps, pictured, progress }
}

describe('Make searchable', () => {
	test('reads the pages without text, leaves the others, and the copy is searchable', async () => {
		const bytes = await scansAroundText()
		const { pdf, deps, pictured, progress } = await depsFor(bytes)
		const result = await makeSearchable(bytes, [1, 2, 3], deps)
		await pdf.destroy()
		expect({ recognised: result.recognised, skipped: result.skipped, words: result.words, notes: result.notes }).toEqual({ recognised: [1, 3], skipped: [2], words: 4, notes: [] })
		expect(pictured).toEqual([1, 3])
		expect(progress).toEqual(['Reading page 1 (1 of 3)', 'Reading page 3 (3 of 3)', 'Writing the text layer'])

		const copy = await readWithPdfjs(result.bytes!)
		const text = async (page: number) =>
			(await (await copy.getPage(page)).getTextContent()).items
				.map((item) => ('str' in item ? item.str.trim() : ''))
				.filter(Boolean)
				.join(' ')
		expect(await text(1)).toBe('Scan1 words')
		expect(await text(3)).toBe('Scan3 words')
		// The page that had text is as it was.
		const original = await readWithPdfjs(bytes)
		expect(await text(2)).toBe((await (await original.getPage(2)).getTextContent()).items.map((item) => ('str' in item ? item.str.trim() : '')).filter(Boolean).join(' '))
		await Promise.all([copy.destroy(), original.destroy()])
	})

	test('writes nothing when every chosen page already has text', async () => {
		const bytes = await scansAroundText()
		const { pdf, deps, pictured } = await depsFor(bytes)
		const result = await makeSearchable(bytes, [2], deps)
		await pdf.destroy()
		expect(result).toEqual({ bytes: null, recognised: [], skipped: [2], words: 0, notes: [] })
		expect(pictured).toEqual([])
	})

	test('says which pages showed no text at all, and writes nothing when none did', async () => {
		const bytes = await scansAroundText()
		const { pdf, deps } = await depsFor(bytes)
		const result = await makeSearchable(bytes, [1, 3], { ...deps, recognise: async () => [] })
		await pdf.destroy()
		expect(result).toEqual({ bytes: null, recognised: [1, 3], skipped: [], words: 0, notes: ['No text was found on pages 1, 3.'] })
	})
})
