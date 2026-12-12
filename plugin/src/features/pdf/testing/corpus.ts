/*
	──────────────────────────────
	      The PDF test corpus
	──────────────────────────────
	Every PDF the writing tests run on, built in memory with pdf-lib and hand-written objects. Nothing is
	downloaded and nothing is read from disk: a PDF from the web is untrusted input, and a fixture built
	here says exactly what it holds, so a test can name the place a secret sits and check it is gone.

	→ KEY: each file records what a test needs to know about it: its secrets (`phrases`) and where they
	  sit (`marks`, in user space), its passwords, the text each page shows. Tests use those, never
	  coordinates copied into the test.
	→ NOTE: `corpus()` builds every file once per test run and hands out the same bytes; a test that
	  changes a file copies the bytes first (`file.bytes.slice()`), because pdf-lib never writes into its
	  input but a test might.
*/

import {
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFNumber,
	PDFPage,
	PDFRef,
	PDFString,
	StandardFonts,
	degrees,
	rgb,
	type PDFFont
} from '@cantoo/pdf-lib'
import { zlibSync } from 'fflate'
import type { UserRect } from '../core/types'

/** One place on a page that holds something a test redacts or looks for. */
export interface CorpusMark {
	/** 1-based page. */
	page: number
	/** Where it sits, in user space, padded a little around the drawn thing. */
	rect: UserRect
	/** What is there: the words, or a description for pictures and drawings. */
	what: string
	/** The words a reader could extract from it, when it is text that a string search can find. */
	text?: string
}

/** A corpus file and what a test may rely on about it. */
export interface CorpusFile {
	name: CorpusName
	bytes: Uint8Array
	/** Pages in the file. */
	pages: number
	/** Passwords, for the encrypted files. */
	password?: { user: string; owner: string }
	/** Things placed on the pages that tests redact or find, with their user-space boxes. */
	marks: CorpusMark[]
	/** The words each page draws (index 0 = page 1), joined by spaces; '' for none a reader can extract. */
	pageText: string[]
}

/** The files the design asks for (Docs/PDFs (design).md → How it's tested), plus the ones the tools need. */
export const corpusNames = [
	'text',
	'mixed',
	'scanned',
	'rotated',
	'offsetBoxes',
	'encrypted',
	'acroForm',
	'signed',
	'xfa',
	'noToUnicode',
	'orphanStream',
	'outline',
	'thousand',
	'sharedResources',
	'separationInfo',
	'tagged',
	'adobeGraphicsState'
] as const
export type CorpusName = (typeof corpusNames)[number]

/*
	──────────────────────────────
	        Small builders
	──────────────────────────────
*/

/** A deterministic random source, so every run builds byte-identical pixels. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0
		return state / 2 ** 32
	}
}

/**
 * An RGB image XObject (8 bits, Flate), registered in the document.
 *
 * @param pixel - colour of pixel (x, y), 0–255 per channel, y counted from the top row
 * @returns the image's reference
 */
export function rgbImage(doc: PDFDocument, width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): PDFRef {
	const raw = new Uint8Array(width * height * 3)
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const [r, g, b] = pixel(x, y)
			const at = (y * width + x) * 3
			raw[at] = r
			raw[at + 1] = g
			raw[at + 2] = b
		}
	}
	const stream = doc.context.stream(zlibSync(raw), {
		Type: 'XObject',
		Subtype: 'Image',
		Width: width,
		Height: height,
		ColorSpace: 'DeviceRGB',
		BitsPerComponent: 8,
		Filter: 'FlateDecode'
	})
	return doc.context.register(stream)
}

/** Puts an XObject into a page's resources under `name` and returns that name. */
function addXObject(page: PDFPage, name: string, ref: PDFRef): string {
	const resources = page.node.Resources() ?? page.doc.context.obj({})
	page.node.set(PDFName.of('Resources'), resources)
	let xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict)
	if (!xobjects) {
		xobjects = page.doc.context.obj({})
		resources.set(PDFName.of('XObject'), xobjects)
	}
	xobjects.set(PDFName.of(name), ref)
	return name
}

/** Puts a font into a page's resources under `name`. */
function addFont(page: PDFPage, name: string, ref: PDFRef) {
	const resources = page.node.Resources() ?? page.doc.context.obj({})
	page.node.set(PDFName.of('Resources'), resources)
	let fonts = resources.lookupMaybe(PDFName.of('Font'), PDFDict)
	if (!fonts) {
		fonts = page.doc.context.obj({})
		resources.set(PDFName.of('Font'), fonts)
	}
	fonts.set(PDFName.of(name), ref)
}

/** Appends raw content-stream operators to a page (a new stream after its others). */
export function appendContent(page: PDFPage, operators: string) {
	const ref = page.doc.context.register(page.doc.context.flateStream(operators))
	page.node.addContentStream(ref)
}

/** The box `drawText` gives `text` in user space, padded by `pad` points, using the font's real height. */
function textBox(font: PDFFont, text: string, x: number, y: number, size: number, pad = 1): UserRect {
	const width = font.widthOfTextAtSize(text, size)
	const height = font.heightAtSize(size, { descender: false })
	const descent = size * 0.25
	return [x - pad, y - descent - pad, x + width + pad, y + height + pad]
}

/** Adds an annotation dictionary to a page's `/Annots`. */
function addAnnotation(page: PDFPage, annotation: PDFDict): PDFRef {
	const ref = page.doc.context.register(annotation)
	let annots = page.node.Annots()
	if (!annots) {
		annots = page.doc.context.obj([])
		page.node.set(PDFName.of('Annots'), annots)
	}
	annots.push(ref)
	return ref
}

/** A text string object (PDFDocEncoding, or UTF-16 when it needs it). */
const text = (value: string) => PDFHexString.fromText(value)

/** Writes the document without changing anything it holds (no producer, no dates). */
const save = (doc: PDFDocument) => doc.save({ useObjectStreams: false })

/*
	──────────────────────────────
	          The files
	──────────────────────────────
*/

/** Plain text on three pages, with metadata naming a person. */
async function buildText(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	doc.setTitle('Quarterly report')
	doc.setAuthor('Jane Doe')
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const lines = [
		['Quarterly report', 'Account number 1234-5678-9012', 'Contact: Jane Doe, jane@example.com'],
		['Second page of the report', 'Totals are in the appendix'],
		['Appendix', 'The end']
	]
	const marks: CorpusMark[] = []
	for (const [index, pageLines] of lines.entries()) {
		const page = doc.addPage([612, 792])
		pageLines.forEach((line, row) => {
			const y = 700 - row * 30
			page.drawText(line, { x: 72, y, size: 12, font })
			marks.push({ page: index + 1, rect: textBox(font, line, 72, y, 12), what: line, text: line })
		})
	}
	return { name: 'text', bytes: await save(doc), pages: 3, marks, pageText: lines.map((l) => l.join(' ')) }
}

/**
 * Everything a redaction must remove, on page 1: part of a line of text, the middle of a picture, part of
 * a filled drawing, invisible (OCR-style) text, text inside a form XObject, an annotation with contents
 * and a link, plus every kind of document-level data the strip list names. Page 2 holds nothing secret.
 */
async function buildMixed(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const { context } = doc
	doc.setTitle('Mixed: Jane Doe')
	doc.setAuthor('Jane Doe')
	doc.setSubject('Jane Doe subject')
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const page = doc.addPage([612, 792])
	const marks: CorpusMark[] = []

	// A line whose second half is the secret: the engine has to split it.
	const prefix = 'Account number '
	const secret = '1234-5678-9012'
	page.drawText(prefix + secret, { x: 72, y: 700, size: 12, font })
	const secretX = 72 + font.widthOfTextAtSize(prefix, 12)
	marks.push({ page: 1, rect: textBox(font, secret, secretX, 700, 12), what: 'account number', text: secret })
	page.drawText('Kept line above the picture', { x: 72, y: 640, size: 12, font })

	// A picture whose middle is the secret.
	const image = rgbImage(doc, 32, 32, (x, y) => [(x * 8) % 256, (y * 8) % 256, ((x + y) * 4) % 256])
	addXObject(page, 'Im1', image)
	appendContent(page, 'q 120 0 0 120 72 450 cm /Im1 Do Q')
	marks.push({ page: 1, rect: [112, 490, 152, 530], what: 'middle of a picture' })

	// A filled square whose corner is under a mark, a triangle partly under one, and a stroked line.
	appendContent(page, 'q 0.8 0.1 0.1 rg 300 450 100 100 re f Q q 0 0 1 RG 2 w 300 420 m 500 420 l S Q q 0 0.6 0 rg 450 450 m 550 450 l 500 550 l h f Q')
	marks.push({ page: 1, rect: [380, 530, 420, 570], what: 'the corner of a filled square' })
	marks.push({ page: 1, rect: [485, 500, 515, 560], what: 'the tip of a triangle' })

	// Invisible text, as OCR leaves under a scan.
	addFont(page, 'FH', doc.context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' })))
	appendContent(page, 'BT 3 Tr /FH 12 Tf 300 300 Td (HIDDEN OCR TEXT) Tj ET')
	marks.push({ page: 1, rect: textBox(font, 'HIDDEN OCR TEXT', 300, 300, 12), what: 'invisible text', text: 'HIDDEN OCR TEXT' })

	// Text inside a form XObject, drawn through a transform.
	const formFont = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }))
	const form = context.register(
		context.flateStream('BT /F1 12 Tf 0 0 Td (Form secret 42) Tj ET', {
			Type: 'XObject',
			Subtype: 'Form',
			BBox: [0, -5, 200, 20],
			Resources: { Font: { F1: formFont } }
		})
	)
	addXObject(page, 'Fm1', form)
	appendContent(page, 'q 1 0 0 1 72 250 cm /Fm1 Do Q')
	marks.push({ page: 1, rect: textBox(font, 'Form secret 42', 72, 250, 12), what: 'text in a form XObject', text: 'Form secret 42' })

	// Marked content carrying replacement text, in the content stream itself.
	appendContent(page, '/Span <</ActualText (ActualText Jane Doe)>> BDC BT /FH 10 Tf 72 150 Td (JD) Tj ET EMC')

	// An annotation with contents, and a link.
	addAnnotation(page, context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [500, 700, 520, 720], Contents: text('Annotation about Jane Doe'), Open: false }))
	addAnnotation(
		page,
		context.obj({
			Type: 'Annot',
			Subtype: 'Link',
			Rect: [72, 695, 250, 715],
			Border: [0, 0, 0],
			A: { S: 'URI', URI: PDFString.of('https://example.com/jane-doe') }
		})
	)

	// Page 2: nothing secret, and it must survive as it is.
	const page2 = doc.addPage([612, 792])
	page2.drawText('Nothing secret here', { x: 72, y: 700, size: 12, font })

	// Document-level data the strip list names.
	const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Jane Doe</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
	doc.catalog.set(PDFName.of('Metadata'), context.register(context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })))
	await doc.attach(new TextEncoder().encode('Attachment naming Jane Doe'), 'notes.txt', { mimeType: 'text/plain', description: 'Jane Doe notes' })
	const js = context.register(context.obj({ S: 'JavaScript', JS: PDFString.of("app.alert('Jane Doe')") }))
	let names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)
	if (!names) {
		names = context.obj({})
		doc.catalog.set(PDFName.of('Names'), names)
	}
	names.set(PDFName.of('JavaScript'), context.obj({ Names: [PDFString.of('hello'), js] }))
	names.set(PDFName.of('Dests'), context.obj({ Names: [PDFString.of('jane-doe'), context.obj([page.ref, 'Fit'])] }))
	doc.catalog.set(PDFName.of('OpenAction'), js)
	const outlineItem = context.nextRef()
	const outlines = context.register(context.obj({ Type: 'Outlines', First: outlineItem, Last: outlineItem, Count: 1 }))
	context.assign(outlineItem, context.obj({ Title: text('Chapter about Jane Doe'), Parent: outlines, Dest: [page.ref, 'Fit'] }))
	doc.catalog.set(PDFName.of('Outlines'), outlines)
	const ocg = context.register(context.obj({ Type: 'OCG', Name: text('Jane Doe layer') }))
	doc.catalog.set(PDFName.of('OCProperties'), context.obj({ OCGs: [ocg], D: { Order: [ocg], ON: [ocg] } }))
	const figure = context.register(context.obj({ Type: 'StructElem', S: 'Figure', Alt: text('Photo of Jane Doe'), ActualText: text('Jane Doe') }))
	doc.catalog.set(PDFName.of('StructTreeRoot'), context.obj({ Type: 'StructTreeRoot', K: [figure] }))
	doc.catalog.set(PDFName.of('MarkInfo'), context.obj({ Marked: true }))
	page.node.set(PDFName.of('Thumb'), rgbImage(doc, 4, 4, () => [10, 20, 30]))

	return {
		name: 'mixed',
		bytes: await save(doc),
		pages: 2,
		marks,
		pageText: ['Account number 1234-5678-9012 Kept line above the picture HIDDEN OCR TEXT Form secret 42 JD', 'Nothing secret here']
	}
}

/** Two pages that are each one picture, as a scanner makes them (no text). */
async function buildScanned(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const random = seeded(7)
	for (let i = 0; i < 2; i++) {
		const page = doc.addPage([612, 792])
		// 100 dpi on a letter page: paper with blotches of "ink", noisy as real scans are.
		const image = rgbImage(doc, 850, 1100, (x, y) => {
			const ink = (Math.floor(x / 40) + Math.floor(y / 25)) % 7 === 0
			const noise = Math.floor(random() * 24)
			return ink ? [30 + noise, 30 + noise, 40 + noise] : [235 - noise, 232 - noise, 220 - noise]
		})
		addXObject(page, 'Scan', image)
		appendContent(page, 'q 612 0 0 792 0 0 cm /Scan Do Q')
	}
	return { name: 'scanned', bytes: await save(doc), pages: 2, marks: [], pageText: ['', ''] }
}

/** Four pages turned 0, 90, 180 and 270 degrees for display, each with text at a known place. */
async function buildRotated(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const marks: CorpusMark[] = []
	const pageText: string[] = []
	for (const [index, turn] of [0, 90, 180, 270].entries()) {
		const page = doc.addPage([612, 792])
		page.setRotation(degrees(turn))
		const line = `Rotated ${turn} secret`
		page.drawText(line, { x: 100, y: 600, size: 14, font })
		marks.push({ page: index + 1, rect: textBox(font, line, 100, 600, 14), what: line, text: line })
		pageText.push(line)
	}
	return { name: 'rotated', bytes: await save(doc), pages: 4, marks, pageText }
}

/** A page whose media box doesn't start at 0,0 and whose crop box is smaller and offset. */
async function buildOffsetBoxes(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const page = doc.addPage([612, 792])
	page.setMediaBox(-20, 30, 612, 792)
	page.setCropBox(10, 50, 490, 750)
	const line = 'Offset box secret'
	page.drawText(line, { x: 40, y: 500, size: 12, font })
	page.drawText('Outside the crop box', { x: 520, y: 500, size: 12, font })
	return {
		name: 'offsetBoxes',
		bytes: await save(doc),
		pages: 1,
		marks: [{ page: 1, rect: textBox(font, line, 40, 500, 12), what: line, text: line }],
		pageText: [line + ' Outside the crop box']
	}
}

/** The text file with an open password and a permissions password (AES-256), printing and copying refused. */
async function buildEncrypted(): Promise<CorpusFile> {
	const plain = await buildText()
	const doc = await PDFDocument.load(plain.bytes, { updateMetadata: false })
	const password = { user: 'open-me', owner: 'owner-secret' }
	doc.encrypt({ userPassword: password.user, ownerPassword: password.owner, permissions: { printing: false, copying: false, modifying: false } })
	return { ...plain, name: 'encrypted', bytes: await save(doc), password }
}

/** Three pages; page 2 holds a text field, a checkbox and a dropdown, page 3 a radio group. */
async function buildAcroForm(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const pages = [doc.addPage([612, 792]), doc.addPage([612, 792]), doc.addPage([612, 792])]
	pages.forEach((page, i) => page.drawText(`Form page ${i + 1}`, { x: 72, y: 740, size: 14, font }))
	const form = doc.getForm()
	const name = form.createTextField('applicant.name')
	name.setText('Ada Lovelace')
	name.addToPage(pages[1], { x: 72, y: 600, width: 200, height: 24 })
	const agree = form.createCheckBox('agree')
	agree.addToPage(pages[1], { x: 72, y: 560, width: 18, height: 18 })
	agree.check()
	const country = form.createDropdown('country')
	country.addOptions(['Denmark', 'Sweden', 'Norway'])
	country.select('Sweden')
	country.addToPage(pages[1], { x: 72, y: 520, width: 150, height: 24 })
	const size = form.createRadioGroup('size')
	size.addOptionToPage('small', pages[2], { x: 72, y: 600, width: 18, height: 18 })
	size.addOptionToPage('large', pages[2], { x: 72, y: 570, width: 18, height: 18 })
	size.select('large')
	// As Acrobat and Word write a form: shared default resources naming a font object, and a default look.
	// The font is its own object, numbered after everything else, and carries its resource name (/Name):
	// a test can tell it from an object that merely got its number in another file.
	const acroForm = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict)
	const helv = doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding', Name: 'Helv' }))
	acroForm.set(PDFName.of('DR'), doc.context.obj({ Font: { Helv: helv } }))
	acroForm.set(PDFName.of('DA'), PDFString.of('/Helv 0 Tf 0 g'))
	return { name: 'acroForm', bytes: await save(doc), pages: 3, marks: [], pageText: ['Form page 1', 'Form page 2', 'Form page 3'] }
}

/** A page with a signature field that holds a signature (`/V`): fake bytes, but the shape readers check. */
async function buildSigned(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const { context } = doc
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const page = doc.addPage([612, 792])
	page.drawText('Signed contract', { x: 72, y: 700, size: 14, font })
	const signature = context.register(
		context.obj({
			Type: 'Sig',
			Filter: 'Adobe.PPKLite',
			SubFilter: 'adbe.pkcs7.detached',
			ByteRange: [0, 1000, 3000, 500],
			Contents: PDFHexString.of('30'.repeat(64)),
			M: PDFString.of('D:20261212120000Z'),
			Name: text('Signer')
		})
	)
	const field = addAnnotation(
		page,
		context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: text('Signature1'), V: signature, Rect: [72, 72, 272, 122], F: 4, P: page.ref })
	)
	doc.catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: [field], SigFlags: 3 }))
	return { name: 'signed', bytes: await save(doc), pages: 1, marks: [], pageText: ['Signed contract'] }
}

/** An AcroForm that carries an XFA form too (a stub XDP packet and one field). */
async function buildXfa(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const { context } = doc
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const page = doc.addPage([612, 792])
	page.drawText('XFA form', { x: 72, y: 700, size: 14, font })
	const xdp = '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform name="form1"><field name="name"/></subform></template></xdp:xdp>'
	const xfa = context.register(context.stream(xdp))
	const field = addAnnotation(page, context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: text('name'), Rect: [72, 600, 272, 624], F: 4, P: page.ref }))
	doc.catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: [field], XFA: xfa }))
	return { name: 'xfa', bytes: await save(doc), pages: 1, marks: [], pageText: ['XFA form'] }
}

/**
 * Text in a Type 3 font with its own glyph names and no `/ToUnicode`: a reader can't tell which letters
 * these are, so only the glyphs' positions show where the text is.
 */
async function buildNoToUnicode(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const { context } = doc
	const page = doc.addPage([612, 792])
	const glyph = (width: number) => context.register(context.stream(`${width} 0 0 0 ${width} 700 d1 50 0 ${width - 100} 700 re f`))
	const font = context.register(
		context.obj({
			Type: 'Font',
			Subtype: 'Type3',
			FontBBox: [0, 0, 600, 700],
			FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
			CharProcs: { g1: glyph(600), g2: glyph(400) },
			Encoding: { Type: 'Encoding', Differences: [1, 'g1', 'g2'] },
			FirstChar: 1,
			LastChar: 2,
			Widths: [600, 400],
			Resources: {}
		})
	)
	addFont(page, 'T3', font)
	// Codes 1 and 2, which no reader maps to letters without a /ToUnicode.
	appendContent(page, 'BT /T3 20 Tf 72 500 Td <01020201> Tj ET')
	// g1 g2 g2 g1: 600 + 400 + 400 + 600 = 2000 glyph units at 20 pt = 40 pt wide, 0 to 14 pt high.
	return {
		name: 'noToUnicode',
		bytes: await save(doc),
		pages: 1,
		marks: [{ page: 1, rect: [71, 499, 113, 515], what: 'Type 3 glyphs without ToUnicode' }],
		pageText: ['']
	}
}

/** The text file plus a content stream nothing refers to any more, holding old text. */
async function buildOrphanStream(): Promise<CorpusFile> {
	const plain = await buildText()
	const doc = await PDFDocument.load(plain.bytes, { updateMetadata: false })
	doc.context.register(doc.context.flateStream('BT /F1 12 Tf 72 700 Td (ORPHAN OLD SECRET) Tj ET'))
	return { ...plain, name: 'orphanStream', bytes: await save(doc) }
}

/**
 * Six pages with an outline (two chapters, one with a section), named destinations, and internal links
 * from page 1 to pages 4 and 5, for merge and split.
 */
async function buildOutline(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const { context } = doc
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const pages = Array.from({ length: 6 }, (_, i) => {
		const page = doc.addPage([612, 792])
		page.drawText(`Outline page ${i + 1}`, { x: 72, y: 700, size: 14, font })
		return page
	})
	const root = context.nextRef()
	const chapter1 = context.nextRef()
	const section = context.nextRef()
	const chapter2 = context.nextRef()
	context.assign(root, context.obj({ Type: 'Outlines', First: chapter1, Last: chapter2, Count: 3 }))
	context.assign(chapter1, context.obj({ Title: text('Chapter 1'), Parent: root, Next: chapter2, First: section, Last: section, Count: 1, Dest: [pages[0].ref, 'XYZ', null, 792, null] }))
	context.assign(section, context.obj({ Title: text('Section 1.1'), Parent: chapter1, Dest: [pages[1].ref, 'Fit'] }))
	context.assign(chapter2, context.obj({ Title: text('Chapter 2'), Parent: root, Prev: chapter1, A: { S: 'GoTo', D: [pages[3].ref, 'Fit'] } }))
	doc.catalog.set(PDFName.of('Outlines'), root)
	doc.catalog.set(PDFName.of('Names'), context.obj({ Dests: { Names: [PDFString.of('appendix'), context.obj([pages[4].ref, 'Fit'])] } }))
	addAnnotation(pages[0], context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 600, 200, 620], Border: [0, 0, 0], Dest: [pages[3].ref, 'Fit'] }))
	addAnnotation(pages[0], context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 560, 200, 580], Border: [0, 0, 0], A: { S: 'GoTo', D: [pages[4].ref, 'XYZ', 0, 700, 0] } }))
	addAnnotation(pages[0], context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 520, 200, 540], Border: [0, 0, 0], Dest: PDFString.of('appendix') }))
	return { name: 'outline', bytes: await save(doc), pages: 6, marks: [], pageText: pages.map((_, i) => `Outline page ${i + 1}`) }
}

/** One thousand pages, each naming its number. */
async function buildThousand(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const pageText: string[] = []
	for (let i = 1; i <= 1000; i++) {
		const page = doc.addPage([612, 792])
		page.drawText(`Page ${i}`, { x: 72, y: 700, size: 12, font })
		pageText.push(`Page ${i}`)
	}
	return { name: 'thousand', bytes: await doc.save(), pages: 1000, marks: [], pageText }
}

/** A hand-written Helvetica font dictionary (WinAnsi), so content can name it before anything is saved. */
const helvetica = (doc: PDFDocument) => doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }))

/** Text as a hex string operand, as pdf-lib and most producers write it (a plain search won't see it). */
const hex = (text: string) => `<${[...text].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')}>`

/**
 * Two pages sharing ONE `/Resources` (as jsPDF writes them): page 1 draws a photo and a salary, page 2
 * only text. Whatever keeps page 2's resources as they are keeps page 1's photo in the file.
 */
async function buildSharedResources(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const photo = rgbImage(doc, 32, 32, (x, y) => [(x * 7) % 256, (y * 7) % 256, 128])
	const resources = doc.context.register(doc.context.obj({ Font: { F1: helvetica(doc) }, XObject: { Im1: photo } }))
	const first = doc.addPage([612, 792])
	const second = doc.addPage([612, 792])
	first.node.set(PDFName.of('Resources'), resources)
	second.node.set(PDFName.of('Resources'), resources)
	appendContent(first, `q 200 0 0 200 100 400 cm /Im1 Do Q BT /F1 12 Tf 72 700 Td ${hex('Salary 98765 USD')} Tj ET`)
	appendContent(second, `BT /F1 12 Tf 72 700 Td ${hex('Page two text')} Tj ET`)
	return {
		name: 'sharedResources',
		bytes: await save(doc),
		pages: 2,
		marks: [{ page: 1, rect: [0, 0, 612, 792], what: 'all of page 1', text: 'Salary 98765 USD' }],
		pageText: ['Salary 98765 USD', 'Page two text']
	}
}

/** Page 2 names page 1 in its `/SeparationInfo`: a reference to a page from outside the page tree. */
async function buildSeparationInfo(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const font = helvetica(doc)
	const first = doc.addPage([612, 792])
	const second = doc.addPage([612, 792])
	for (const page of [first, second]) page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: font } }))
	appendContent(first, `BT /F1 12 Tf 72 700 Td ${hex('Salary 98765 USD')} Tj ET`)
	appendContent(second, `BT /F1 12 Tf 72 700 Td ${hex('Page two text')} Tj ET`)
	second.node.set(PDFName.of('SeparationInfo'), doc.context.obj({ Pages: [first.ref, second.ref], DeviceColorant: 'Cyan' }))
	return {
		name: 'separationInfo',
		bytes: await save(doc),
		pages: 2,
		marks: [{ page: 1, rect: [0, 0, 612, 792], what: 'all of page 1', text: 'Salary 98765 USD' }],
		pageText: ['Salary 98765 USD', 'Page two text']
	}
}

/**
 * A tagged PDF, as Word writes one: a structure tree whose elements name their page (`/Pg`), a parent
 * tree and an ID tree. Page 2's element carries alternative text.
 */
async function buildTagged(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const { context } = doc
	const font = helvetica(doc)
	const words = ['Public page one', 'Confidential page two']
	const pages = words.map((line, i) => {
		const page = doc.addPage([612, 792])
		page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }))
		page.node.set(PDFName.of('StructParents'), PDFNumber.of(i))
		appendContent(page, `/P <</MCID 0>> BDC BT /F1 12 Tf 72 700 Td (${line}) Tj ET EMC`)
		return page
	})
	const root = context.nextRef()
	const document = context.nextRef()
	const elements = pages.map((page, i) =>
		context.register(context.obj({ Type: 'StructElem', S: 'P', P: document, Pg: page.ref, K: 0, ...(i === 1 ? { Alt: text('Alt text of page two'), ID: PDFString.of('p2') } : {}) }))
	)
	context.assign(document, context.obj({ Type: 'StructElem', S: 'Document', P: root, K: elements }))
	context.assign(
		root,
		context.obj({
			Type: 'StructTreeRoot',
			K: document,
			ParentTree: { Nums: [0, [elements[0]], 1, [elements[1]]] },
			ParentTreeNextKey: 2,
			IDTree: { Names: [PDFString.of('p2'), elements[1]] }
		})
	)
	doc.catalog.set(PDFName.of('StructTreeRoot'), root)
	doc.catalog.set(PDFName.of('MarkInfo'), context.obj({ Marked: true }))
	return { name: 'tagged', bytes: await save(doc), pages: 2, marks: [], pageText: words }
}

/**
 * Graphics states as Illustrator, InDesign and Chrome's print write them: `/SMask /None` (a NAME, where a
 * soft mask is a dictionary) on both pages, and a luminosity soft mask drawn through a form on page 1.
 */
async function buildAdobeGraphicsState(): Promise<CorpusFile> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const { context } = doc
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const plain = context.register(context.obj({ Type: 'ExtGState', SMask: 'None', CA: 1, ca: 1, BM: 'Normal', AIS: false, OP: false, op: false, OPM: 1, SA: true }))
	const maskGroup = context.register(context.flateStream('0.5 g 0 0 612 792 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Group: { S: 'Transparency', CS: 'DeviceGray' } }))
	const masked = context.register(context.obj({ Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: maskGroup } }))
	const words = ['Account number 1234-5678-9012', 'Graphics state page two']
	words.forEach((line, i) => {
		const page = doc.addPage([612, 792])
		page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font.ref }, ExtGState: i === 0 ? { GS0: plain, GS1: masked } : { GS0: plain } }))
		const maskedSquare = i === 0 ? ' q /GS1 gs 0 0 1 rg 300 300 100 100 re f Q' : ''
		appendContent(page, `q /GS0 gs BT /F1 12 Tf 72 700 Td (${line}) Tj ET Q${maskedSquare}`)
	})
	return {
		name: 'adobeGraphicsState',
		bytes: await save(doc),
		pages: 2,
		marks: [{ page: 1, rect: textBox(font, words[0], 72, 700, 12), what: 'account number', text: words[0] }],
		pageText: words
	}
}

const builders: Record<CorpusName, () => Promise<CorpusFile>> = {
	text: buildText,
	mixed: buildMixed,
	scanned: buildScanned,
	rotated: buildRotated,
	offsetBoxes: buildOffsetBoxes,
	encrypted: buildEncrypted,
	acroForm: buildAcroForm,
	signed: buildSigned,
	xfa: buildXfa,
	noToUnicode: buildNoToUnicode,
	orphanStream: buildOrphanStream,
	outline: buildOutline,
	thousand: buildThousand,
	sharedResources: buildSharedResources,
	separationInfo: buildSeparationInfo,
	tagged: buildTagged,
	adobeGraphicsState: buildAdobeGraphicsState
}

const built = new Map<CorpusName, Promise<CorpusFile>>()

/**
 * One corpus file, built on first use and shared by every test afterwards.
 *
 * @example const { bytes, marks } = await corpusFile('mixed')
 */
export function corpusFile(name: CorpusName): Promise<CorpusFile> {
	let file = built.get(name)
	if (!file) {
		file = builders[name]()
		built.set(name, file)
	}
	return file
}

/** Every corpus file, in `corpusNames` order. */
export const corpus = (): Promise<CorpusFile[]> => Promise.all(corpusNames.map(corpusFile))

/** Reads a dictionary entry as an array of numbers (a box or a matrix), or undefined. */
export function numbersOf(dict: PDFDict, key: string): number[] | undefined {
	const array = dict.lookupMaybe(PDFName.of(key), PDFArray)
	return array?.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN))
}
