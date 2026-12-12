import { afterAll, describe, expect, test } from 'bun:test'
import { PDFDocument } from '@cantoo/pdf-lib'
import { corpus, corpusFile, type CorpusFile } from '../testing/corpus'
import { pageText, readWithPdfjs, testRenderer } from './pdfjs-in-tests'
import { pictureEngine, saveRedactedCopy, stripDocument, withoutMarkedProperties, type RedactionArea } from './redact'

const renderer = testRenderer()
afterAll(() => renderer.close())

/** The areas a test redacts in a file: its own marks, or a strip across the top of page 1. */
const areasFor = (file: CorpusFile): RedactionArea[] =>
	(file.marks.length ? file.marks : [{ page: 1, rect: [72, 690, 300, 720] as const }]).map((m, i) => ({ page: m.page, rect: [...m.rect] as RedactionArea['rect'], label: i === 0 ? 'Redacted' : undefined }))

const encoder = new TextEncoder()
const bytesOf = (text: string) => encoder.encode(text)
const textOf = (bytes: Uint8Array | undefined) => new TextDecoder('latin1').decode(bytes)

const files = await corpus()

describe('a redacted copy of every corpus file', () => {
	test.each(files.map((f) => [f.name, f] as const))('%s: checked, passed, and the redacted words are gone', async (_, file) => {
		const areas = areasFor(file)
		const phrases = file.marks.flatMap((m) => (m.text ? [m.text] : []))
		const result = await saveRedactedCopy(file.bytes, {
			areas,
			phrases,
			password: file.password?.user,
			keepPassword: file.password,
			engine: pictureEngine(renderer.renderPage),
			renderArea: renderer.renderArea
		})
		expect(result.check.checks.flatMap((c) => c.problems)).toEqual([])
		expect(result.check.passed).toBe(true)
		expect(result.bytes).toBeDefined()
		const pdf = await readWithPdfjs(result.bytes!, file.password?.user)
		expect(pdf.numPages).toBe(file.pages)
		await pdf.destroy()
		const markedPages = new Set(areas.map((a) => a.page))
		for (const page of markedPages) {
			const text = await pageText(result.bytes!, page, file.password?.user)
			for (const phrase of phrases) expect(text).not.toContain(phrase)
			// The label is drawn after the check, so it is the only text a picture page has.
			if (page === areas[0].page) expect(text).toContain('Redacted')
		}
		// A page without marks keeps its text.
		const unmarked = file.pageText.findIndex((text, i) => text && !markedPages.has(i + 1))
		if (unmarked >= 0) expect(await pageText(result.bytes!, unmarked + 1, file.password?.user)).toContain(file.pageText[unmarked].split(' ')[0])
	}, 60_000)
})

describe('saveRedactedCopy', () => {
	test('an engine that removes nothing fails the check, and no bytes come back', async () => {
		const file = await corpusFile('mixed')
		const result = await saveRedactedCopy(file.bytes, { areas: areasFor(file), engine: async (bytes) => bytes, renderArea: renderer.renderArea })
		expect(result.check.passed).toBe(false)
		expect(result.bytes).toBeUndefined()
	})

	test('a protected original: the copy keeps its open password, and its limits with the owner password', async () => {
		const file = await corpusFile('encrypted')
		const options = { areas: areasFor(file), password: file.password!.user, engine: pictureEngine(renderer.renderPage), renderArea: renderer.renderArea }
		const kept = await saveRedactedCopy(file.bytes, { ...options, keepPassword: file.password })
		await expect(readWithPdfjs(kept.bytes!)).rejects.toThrow()
		const pdf = await readWithPdfjs(kept.bytes!, file.password!.user)
		// PDF.js lists what is allowed: printing (4) and copying (16) were refused in the original.
		const permissions: number[] = (await pdf.getPermissions()) ?? []
		expect(permissions).not.toContain(4)
		expect(permissions).not.toContain(16)
		await pdf.destroy()
		const open = await saveRedactedCopy(file.bytes, options)
		expect((await readWithPdfjs(open.bytes!)).numPages).toBe(3)
	})

	test('the original bytes are never changed', async () => {
		const file = await corpusFile('mixed')
		const before = file.bytes.slice()
		await saveRedactedCopy(file.bytes, { areas: areasFor(file), engine: pictureEngine(renderer.renderPage), renderArea: renderer.renderArea })
		expect(file.bytes).toEqual(before)
	})
})

describe('stripping', () => {
	test('marked content keeps its tag and loses its properties', () => {
		const out = withoutMarkedProperties(bytesOf('q /Span <</ActualText (secret)>> BDC BT (x) Tj ET EMC /P /MC0 BDC EMC Q'))
		expect(textOf(out)).toBe('q /Span BMC BT (x) Tj ET EMC /P BMC EMC Q')
		expect(withoutMarkedProperties(bytesOf('q 1 0 0 1 0 0 cm Q'))).toBeUndefined()
	})

	test('strip leaves what pages show and removes document-level data', async () => {
		const doc = await PDFDocument.load((await corpusFile('mixed')).bytes, { updateMetadata: false })
		stripDocument(doc)
		const saved = await doc.save()
		expect(await pageText(saved, 2)).toBe('Nothing secret here')
		expect(doc.catalog.keys().map((k) => k.decodeText()).sort()).toEqual(['Pages', 'Type'])
		expect(doc.getPage(0).node.Annots()).toBeUndefined()
	})
})
