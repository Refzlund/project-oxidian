import { afterAll, describe, expect, test } from 'bun:test'
import { PDFDict, PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib'
import { appendContent, corpus, corpusFile, type CorpusFile } from '../testing/corpus'
import { PasswordChoiceError } from './encrypt'
import { allShownText, imagesIn, pageObjectsIn } from './file-contents-in-tests'
import { pageText, readWithPdfjs, testRenderer } from './pdfjs-in-tests'
import { pictureEngine, prepareRedaction, rewriteFromScratch, saveRedactedCopy, stripDocument, withoutMarkedProperties, type RedactionArea } from './redact'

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
		expect(result.check.unread).toEqual([])
		expect(result.beside).toMatchObject({ elsewhere: [], unread: [], pictured: [] })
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

	test('the marked words in another place of the page: the copy is written, and the page named', async () => {
		const doc = await PDFDocument.create()
		const page = doc.addPage([612, 792])
		page.drawText('Jane Doe', { x: 72, y: 700, size: 12 })
		page.drawText('Ask Jane Doe', { x: 72, y: 600, size: 12 })
		const result = await saveRedactedCopy(await doc.save(), { areas: [{ page: 1, rect: [70, 695, 140, 714] }], phrases: ['Jane Doe'], engine: pictureEngine(renderer.renderPage), renderArea: renderer.renderArea })
		expect(result.bytes).toBeDefined()
		expect(result.check).toMatchObject({ passed: true, unread: [] })
		expect(result.beside).toMatchObject({ elsewhere: [{ page: 1 }] })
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
		// Without a word on the password the tool refuses; an open copy is the person's explicit choice.
		await expect(saveRedactedCopy(file.bytes, options)).rejects.toThrow(PasswordChoiceError)
		// The engine's half too: its output is open whatever the choice (review, 2026-12-13).
		await expect(prepareRedaction(file.bytes, options)).rejects.toThrow(PasswordChoiceError)
		const open = await saveRedactedCopy(file.bytes, { ...options, dropPassword: true })
		expect((await readWithPdfjs(open.bytes!)).numPages).toBe(3)
		// (Decrypts, renders and encrypts twice: like the test above, past bun's 5 s default when the machine is busy.)
	}, 60_000)

	test('the original bytes are never changed', async () => {
		const file = await corpusFile('mixed')
		const before = file.bytes.slice()
		await saveRedactedCopy(file.bytes, { areas: areasFor(file), engine: pictureEngine(renderer.renderPage), renderArea: renderer.renderArea })
		expect(file.bytes).toEqual(before)
	})
})

describe('what a copied page drags along', () => {
	/*
		Review, 2026-12-12: copying a page copies everything it REFERS to, not what it draws. Both files
		came out of the old rewrite with page 1's content still in them, and passed the old check.
	*/
	const redact = async (name: 'sharedResources' | 'separationInfo') => {
		const file = await corpusFile(name)
		return saveRedactedCopy(file.bytes, { areas: areasFor(file), phrases: [file.marks[0].text!], engine: pictureEngine(renderer.renderPage), renderArea: renderer.renderArea })
	}

	test('a photo only page 1 drew, in resources page 2 shares, goes with page 1', async () => {
		const result = await redact('sharedResources')
		expect(result.check.checks.flatMap((c) => c.problems)).toEqual([])
		// The one image left is page 1's picture, at 200 dpi.
		expect(await imagesIn(result.bytes!)).toEqual([[1700, 2200]])
	})

	test('a page named by a private key in a form a page draws is not copied either', async () => {
		// The page-key list can't see inside resources: only the final cut stops this one (review, 2026-12-13).
		const doc = await PDFDocument.load((await corpusFile('sharedResources')).bytes)
		const { context } = doc
		const page = doc.getPage(1)
		const font = page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict).get(PDFName.of('F1'))!
		const looseContent = context.register(context.flateStream('BT /F1 12 Tf 72 700 Td (Loose page words) Tj ET'))
		const loose = context.register(context.obj({ Type: 'Page', MediaBox: [0, 0, 612, 792], Contents: looseContent, Resources: { Font: { F1: font } } }))
		const form = context.register(context.flateStream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], OxPrivate: loose }))
		page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font }, XObject: { Fm0: form } }))
		appendContent(page, '/Fm0 Do')
		const bytes = await rewriteFromScratch(doc)
		expect(await pageObjectsIn(bytes)).toBe(2)
		expect(await allShownText(bytes)).not.toContain('Loose page words')
	})

	test('page 1, still named by page 2’s /SeparationInfo, is not copied', async () => {
		const result = await redact('separationInfo')
		expect(result.check.checks.flatMap((c) => c.problems)).toEqual([])
		expect(await allShownText(result.bytes!)).not.toContain('Salary')
		expect(await pageObjectsIn(result.bytes!)).toBe(2)
	})
})

describe('stripping', () => {
	test('marked content keeps its tag and loses its properties', () => {
		const out = withoutMarkedProperties(bytesOf('q /Span <</ActualText (secret)>> BDC BT (x) Tj ET EMC /P /MC0 BDC EMC Q'))
		expect(textOf(out)).toBe('q /Span BMC BT (x) Tj ET EMC /P BMC EMC Q')
		expect(withoutMarkedProperties(bytesOf('q 1 0 0 1 0 0 cm Q'))).toBeUndefined()
	})

	test('content on a layer that is off by default is removed, not made visible', async () => {
		// Review, 2026-12-12: dropping /OC from marked content turned a hidden layer on.
		const doc = await PDFDocument.create({ updateMetadata: false })
		const { context } = doc
		const page = doc.addPage([612, 792])
		const hidden = context.register(context.obj({ Type: 'OCG', Name: PDFString.of('Draft notes') }))
		const shown = context.register(context.obj({ Type: 'OCG', Name: PDFString.of('Body') }))
		doc.catalog.set(PDFName.of('OCProperties'), context.obj({ OCGs: [hidden, shown], D: { OFF: [hidden] } }))
		const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }))
		page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font }, Properties: { L0: hidden, L1: shown } }))
		appendContent(page, '/OC /L0 BDC BT /F1 12 Tf 72 700 Td (Hidden draft) Tj ET EMC /OC /L1 BDC BT /F1 12 Tf 72 680 Td (Shown body) Tj ET EMC')
		stripDocument(doc)
		const text = await allShownText(await rewriteFromScratch(doc))
		expect(text).toContain('Shown body')
		expect(text).not.toContain('Hidden draft')
	})

	test('content whose membership dictionary is hidden by its visibility expression (/VE) is removed', async () => {
		// Review, 2026-12-13: a /VE was treated as visible, so its content was kept and shown.
		const doc = await PDFDocument.create({ updateMetadata: false })
		const { context } = doc
		const page = doc.addPage([612, 792])
		const off = context.register(context.obj({ Type: 'OCG', Name: PDFString.of('Off') }))
		const on = context.register(context.obj({ Type: 'OCG', Name: PDFString.of('On') }))
		doc.catalog.set(PDFName.of('OCProperties'), context.obj({ OCGs: [off, on], D: { OFF: [off] } }))
		// "On and Off" is hidden (Off is off); "Off, or not Off" is shown.
		const hidden = context.obj({ Type: 'OCMD', VE: ['And', on, off] })
		const shown = context.obj({ Type: 'OCMD', VE: ['Or', off, ['Not', off]] })
		const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }))
		page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font }, Properties: { M0: hidden, M1: shown } }))
		appendContent(page, '/OC /M0 BDC BT /F1 12 Tf 72 700 Td (Hidden by expression) Tj ET EMC /OC /M1 BDC BT /F1 12 Tf 72 680 Td (Shown by expression) Tj ET EMC')
		stripDocument(doc)
		const text = await allShownText(await rewriteFromScratch(doc))
		expect(text).toContain('Shown by expression')
		expect(text).not.toContain('Hidden by expression')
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
