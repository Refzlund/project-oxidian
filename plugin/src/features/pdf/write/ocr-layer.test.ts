import { describe, expect, test } from 'bun:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { degrees, PDFDocument } from '@cantoo/pdf-lib'
import type { OcrWord } from '../ocr/words'
import { corpusFile } from '../testing/corpus'
import { walkPage } from './content'
import { PasswordChoiceError } from './encrypt'
import { addOcrLayer, type OcrPage } from './ocr-layer'
import { readWithPdfjs, testRenderer } from './pdfjs-in-tests'

const liberationSans = new Uint8Array(await Bun.file(join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts', 'LiberationSans-Regular.ttf')).arrayBuffer())

/** A word at a box in the picture, on a line of 60 px whose baseline is `baseline`. */
const word = (text: string, x0: number, x1: number, baseline: number, line: number): OcrWord => ({ text, box: { x0, y0: baseline - 44, x1, y1: baseline + 12 }, baseline, lineHeight: 60, confidence: 91, line })

/** Two lines a fake recogniser "read" from a 300 dpi picture of a letter page (2550 × 3300). */
const readWords: OcrWord[] = [word('Invisible', 300, 760, 600, 0), word('words', 800, 1080, 600, 0), word('under', 1120, 1400, 600, 0), word('Second', 300, 640, 700, 1), word('line', 680, 860, 700, 1)]
const letterPicture = { width: 2550, height: 3300 }

/** PDF.js's text items of a page, spaces included: their text, origin and advance width. */
async function allItemsOf(bytes: Uint8Array, page: number, password?: string) {
	const pdf = await readWithPdfjs(bytes, password)
	const content = await (await pdf.getPage(page)).getTextContent()
	await pdf.destroy()
	return content.items.flatMap((item) => ('str' in item ? [{ str: item.str, transform: item.transform as number[], width: item.width }] : []))
}

/** PDF.js's text items of a page that hold more than spaces. */
const itemsOf = async (bytes: Uint8Array, page: number, password?: string) => (await allItemsOf(bytes, page, password)).filter((item) => item.str.trim())

describe('an invisible OCR layer', () => {
	test('makes a scanned page searchable, each word where it was read', async () => {
		const scanned = await corpusFile('scanned')
		const pages: OcrPage[] = [{ page: 1, picture: letterPicture, words: readWords }]
		const { bytes, words, notes } = await addOcrLayer(scanned.bytes, pages)
		expect({ words, notes }).toEqual({ words: 5, notes: [] })

		const items = await itemsOf(bytes, 1)
		expect(items.map((item) => item.str.trim()).join(' ')).toBe('Invisible words under Second line')
		// Copied text keeps its spaces: each word but a line's last carries one (PDF.js reports it as its own item).
		expect((await allItemsOf(bytes, 1)).map((item) => item.str).join('')).toStartWith('Invisible words under')
		// 72 / 300 points per pixel; y counts up from the page's bottom (792).
		const scale = 72 / 300
		for (const w of readWords) {
			const item = items.find((candidate) => candidate.str.trim() === w.text)!
			expect(item.transform[4]).toBeCloseTo(w.box.x0 * scale, 1)
			expect(item.transform[5]).toBeCloseTo(792 - w.baseline * scale, 1)
			// The line's height as the font size, the word stretched over its box (its trailing space after it).
			expect(item.transform[3]).toBeCloseTo(60 * scale, 3)
			expect(item.width).toBeGreaterThanOrEqual((w.box.x1 - w.box.x0) * scale - 0.01)
		}
		expect(await itemsOf(bytes, 2)).toEqual([])
	})

	test('draws nothing: every glyph is invisible and the page looks the same', async () => {
		const scanned = await corpusFile('scanned')
		const { bytes } = await addOcrLayer(scanned.bytes, [{ page: 1, picture: letterPicture, words: readWords }])
		const doc = await PDFDocument.load(bytes)
		const glyphs: { invisible: boolean; unicode: string }[] = []
		walkPage(doc.getPage(0), (event) => {
			if (event.kind === 'glyph') glyphs.push({ invisible: event.invisible, unicode: event.unicode })
		})
		expect(glyphs.length).toBeGreaterThan(20)
		expect(glyphs.every((glyph) => glyph.invisible)).toBe(true)
		// The file itself carries the spaces between a line's words (not only a reader's guess from the gaps):
		// two on the first line, one on the second.
		expect(glyphs.filter((glyph) => glyph.unicode === ' ')).toHaveLength(3)

		const renderer = testRenderer()
		try {
			const before = await renderer.renderPage(scanned.bytes, 1, 36)
			const after = await renderer.renderPage(bytes, 1, 36)
			expect(after.data).toEqual(before.data)
		} finally {
			await renderer.close()
		}
	})

	test('goes under the page’s own content, in its own graphics state', async () => {
		const scanned = await corpusFile('scanned')
		const { bytes } = await addOcrLayer(scanned.bytes, [{ page: 1, picture: letterPicture, words: readWords }])
		const doc = await PDFDocument.load(bytes)
		const events: string[] = []
		walkPage(doc.getPage(0), (event) => {
			if (event.kind === 'glyph' || event.kind === 'image') events.push(event.kind)
		})
		expect(events[0]).toBe('glyph')
		expect(events.at(-1)).toBe('image')
	})

	test('follows a turned page with offset boxes, as PDF.js showed it', async () => {
		const doc = await PDFDocument.load((await corpusFile('scanned')).bytes)
		const page = doc.getPage(0)
		page.setMediaBox(-20, 30, 632, 762)
		page.setCropBox(10, 50, 480, 700)
		page.setRotation(degrees(90))
		const turned = await doc.save()

		const pdf = await readWithPdfjs(turned)
		const viewport = (await pdf.getPage(1)).getViewport({ scale: 300 / 72, rotation: 90 })
		await pdf.destroy()
		const picture = { width: Math.round(viewport.width), height: Math.round(viewport.height) }
		const { bytes } = await addOcrLayer(turned, [{ page: 1, picture, words: readWords }])

		const items = await itemsOf(bytes, 1)
		expect(items.map((item) => item.str.trim()).join(' ')).toBe('Invisible words under Second line')
		for (const w of readWords) {
			const item = items.find((candidate) => candidate.str.trim() === w.text)!
			const [x, y] = viewport.convertToPdfPoint(w.box.x0, w.baseline)
			expect(item.transform[4]).toBeCloseTo(x, 0)
			expect(item.transform[5]).toBeCloseTo(y, 0)
			// Read left to right on screen, the text runs up the unturned page.
			expect(item.transform[0]).toBeCloseTo(0, 5)
			expect(item.transform[1]).toBeGreaterThan(0)
		}
	})

	test('writes Greek and Cyrillic in Liberation Sans, and leaves out what Helvetica can’t write', async () => {
		const scanned = await corpusFile('scanned')
		const words = [word('Æblegrød', 300, 700, 600, 0), word('Ελληνικά', 740, 1100, 600, 0), word('кириллица', 1140, 1600, 600, 0)]
		const pages: OcrPage[] = [{ page: 1, picture: letterPicture, words }]

		const liberation = await addOcrLayer(scanned.bytes, pages, { font: liberationSans })
		expect(liberation.notes).toEqual([])
		expect((await itemsOf(liberation.bytes, 1)).map((item) => item.str.trim()).join(' ')).toBe('Æblegrød Ελληνικά кириллица')

		const helvetica = await addOcrLayer(scanned.bytes, pages)
		expect(helvetica.words).toBe(1)
		expect(helvetica.notes).toEqual(['2 words use letters the text layer’s font can’t write, so they aren’t searchable.'])
		expect((await itemsOf(helvetica.bytes, 1)).map((item) => item.str.trim())).toEqual(['Æblegrød'])
	})

	test('says when a page isn’t in the PDF, and keeps a protected PDF’s password', async () => {
		const scanned = await corpusFile('scanned')
		const missing = await addOcrLayer(scanned.bytes, [{ page: 3, picture: letterPicture, words: readWords }])
		expect(missing.notes).toEqual(['Page 3 isn’t in the PDF, so its text wasn’t added.'])

		const encrypted = await corpusFile('encrypted')
		const pages: OcrPage[] = [{ page: 1, picture: letterPicture, words: [word('Added', 300, 600, 3000, 0)] }]
		await expect(addOcrLayer(encrypted.bytes, pages, { password: encrypted.password!.user })).rejects.toBeInstanceOf(PasswordChoiceError)
		const kept = await addOcrLayer(encrypted.bytes, pages, { password: encrypted.password!.owner, keepPassword: { user: encrypted.password!.user, owner: encrypted.password!.owner } })
		await expect(readWithPdfjs(kept.bytes)).rejects.toThrow()
		expect((await itemsOf(kept.bytes, 1, encrypted.password!.user)).map((item) => item.str.trim())).toContain('Added')
	})
})
