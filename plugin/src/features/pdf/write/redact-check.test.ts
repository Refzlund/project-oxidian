import { afterAll, describe, expect, test } from 'bun:test'
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, rgb, type PDFContext } from '@cantoo/pdf-lib'
import { appendContent, corpusFile, rgbImage, type CorpusMark } from '../testing/corpus'
import type { UserRect } from '../core/types'
import { testRenderer } from './pdfjs-in-tests'
import { checkRedaction, differsOnlyInside, isPlain, squeeze, type RedactionCheck, type RedactMark } from './redact-check'
import { drawBoxes, pictureEngine, prepareRedaction, rewriteFromScratch, stripDocument } from './redact'

/*
	The check must FAIL on each deliberately bad copy the design lists (a box over text that is still
	there, over a picture, over a drawing; an orphaned old content stream) and PASS a correct labelled
	copy. Every bad copy is a correctly stripped file with one defect, so the defect alone fails it.
*/

const renderer = testRenderer()
afterAll(() => renderer.close())

/** The status of each check, by name. */
const statuses = (result: RedactionCheck) => Object.fromEntries(result.checks.map((c) => [c.name, c.status]))
const problems = (result: RedactionCheck) => result.checks.flatMap((c) => c.problems).join('\n')

/** A corpus file with the strip list already applied and rewritten: only the planted defect can fail. */
async function strippedCopy(name: Parameters<typeof corpusFile>[0]): Promise<PDFDocument> {
	const doc = await PDFDocument.load((await corpusFile(name)).bytes, { updateMetadata: false })
	stripDocument(doc)
	return PDFDocument.load(await rewriteFromScratch(doc), { updateMetadata: false })
}

/** The corpus mark whose description starts with `what`. */
async function markOf(name: Parameters<typeof corpusFile>[0], what: string): Promise<CorpusMark> {
	const mark = (await corpusFile(name)).marks.find((m) => m.what.startsWith(what))
	if (!mark) throw new Error(`no mark "${what}" in ${name}`)
	return mark
}

/** Draws a black box over a rectangle: the classic cover-up that isn't a redaction. */
function coverUp(doc: PDFDocument, page: number, [l, b, r, t]: UserRect) {
	doc.getPage(page - 1).drawRectangle({ x: l, y: b, width: r - l, height: t - b, color: rgb(0, 0, 0) })
}

/** Saves a test document without the empty `/Annots` pdf-lib gives pages it draws on (on the strip list). */
async function savedPlain(doc: PDFDocument): Promise<Uint8Array> {
	for (const page of doc.getPages()) page.node.delete(PDFName.of('Annots'))
	return doc.save()
}

const check = (bytes: Uint8Array, marks: RedactMark[], phrases: string[] = []) => checkRedaction(bytes, { marks, phrases, renderArea: renderer.renderArea })

describe('the check fails on bad copies', () => {
	test('a box drawn over text that is still there: invisible to a render, caught by position and by search', async () => {
		const doc = await strippedCopy('mixed')
		const mark = await markOf('mixed', 'account number')
		coverUp(doc, 1, mark.rect)
		const result = await check(await doc.save(), [mark], [mark.text!])
		expect(result.passed).toBe(false)
		// The box hides it from any render: this is exactly why the check doesn't stop at check 1.
		expect(statuses(result)).toEqual({ 'nothing-visible': 'passed', 'nothing-hidden': 'failed', 'nothing-left-behind': 'failed' })
		expect(problems(result)).toContain('text is still under the mark')
		expect(problems(result)).toContain('"1234-5678-9012" is still in')
	})

	test('an image under a box', async () => {
		const doc = await strippedCopy('mixed')
		const mark = await markOf('mixed', 'middle of a picture')
		coverUp(doc, 1, mark.rect)
		const result = await check(await doc.save(), [mark])
		expect(statuses(result)['nothing-hidden']).toBe('failed')
		expect(problems(result)).toContain("a picture's pixels are still under the mark")
	})

	test('a vector drawing under a box', async () => {
		const doc = await strippedCopy('mixed')
		const mark = await markOf('mixed', 'the tip of a triangle')
		coverUp(doc, 1, mark.rect)
		const result = await check(await doc.save(), [mark])
		expect(statuses(result)['nothing-hidden']).toBe('failed')
		expect(problems(result)).toContain('a drawing is still under the mark')
	})

	test('an orphaned old content stream next to a correct redaction', async () => {
		const mark = await markOf('mixed', 'account number')
		const { renderPage } = renderer
		const { checked } = await prepareRedaction((await corpusFile('mixed')).bytes, { areas: [mark], engine: pictureEngine(renderPage) })
		// Correct as it is…
		expect((await check(checked, [mark], [mark.text!])).passed).toBe(true)
		// …until the old page content is left in the file, referenced by nothing.
		const doc = await PDFDocument.load(checked, { updateMetadata: false })
		doc.context.register(doc.context.flateStream('BT /F1 12 Tf 72 700 Td (Account number 1234-5678-9012) Tj ET'))
		const result = await check(await doc.save({ useObjectStreams: false }), [mark], [mark.text!])
		expect(statuses(result)).toMatchObject({ 'nothing-visible': 'passed', 'nothing-hidden': 'passed', 'nothing-left-behind': 'failed' })
		expect(problems(result)).toContain('object(s) nothing uses are still in the file')
		expect(problems(result)).toContain('"1234-5678-9012" is still in stream')
	})

	test('a photo nothing draws, kept in the resources of a page that stays', async () => {
		// Review, 2026-12-12: everything reachable counted as used, so a photo a kept page merely LISTS passed.
		const file = await corpusFile('sharedResources')
		const mark = file.marks[0]
		const { checked } = await prepareRedaction(file.bytes, { areas: [mark], engine: pictureEngine(renderer.renderPage) })
		expect((await check(checked, [mark], [mark.text!])).passed).toBe(true)
		const doc = await PDFDocument.load(checked, { updateMetadata: false })
		const photo = rgbImage(doc, 32, 32, (x, y) => [(x * 7) % 256, (y * 7) % 256, 128])
		doc.getPage(1).node.Resources()!.set(PDFName.of('XObject'), doc.context.obj({ Im1: photo }))
		const result = await check(await doc.save(), [mark], [mark.text!])
		expect(statuses(result)['nothing-left-behind']).toBe('failed')
		expect(problems(result)).toContain('XObject /Im1 is still in the file but nothing draws it')
	})

	test('a page outside the page tree, named by a page that stays, with the redacted words on it', async () => {
		// Review, 2026-12-12: such a page counted as used, and its hex text, read without its fonts, was never searched.
		const file = await corpusFile('separationInfo')
		const mark = file.marks[0]
		const { checked } = await prepareRedaction(file.bytes, { areas: [mark], engine: pictureEngine(renderer.renderPage) })
		const doc = await PDFDocument.load(checked, { updateMetadata: false })
		// The original page 1, as the old rewrite kept it: out of the tree, reached through page 2.
		const [loose] = await doc.copyPages(await PDFDocument.load(file.bytes, { updateMetadata: false }), [0])
		const second = doc.getPage(1)
		second.node.set(PDFName.of('SeparationInfo'), doc.context.obj({ Pages: [loose.ref, second.ref], DeviceColorant: 'Cyan' }))
		const result = await check(await doc.save(), [mark], [mark.text!])
		expect(statuses(result)['nothing-left-behind']).toBe('failed')
		expect(problems(result)).toContain("A page that isn't in the document")
		expect(problems(result)).toContain('"Salary 98765 USD" is still in')
	})

	test('a rectangle filled with a pattern over a mark: the pattern can draw anything', async () => {
		// Review, 2026-12-12: every filled rectangle covering a mark counted as a plain background.
		const doc = await strippedCopy('offsetBoxes')
		const { context } = doc
		const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }))
		const tile = context.register(context.flateStream('BT /F1 6 Tf 2 20 Td (secret) Tj ET', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 50, 50], XStep: 50, YStep: 50, Resources: { Font: { F1: font } } }))
		doc.getPage(0).node.Resources()!.set(PDFName.of('Pattern'), context.obj({ P0: tile }))
		appendContent(doc.getPage(0), 'q /Pattern cs /P0 scn 0 0 400 400 re f Q')
		const result = await check(await doc.save(), [{ page: 1, rect: [100, 100, 150, 150] }])
		expect(statuses(result)['nothing-hidden']).toBe('failed')
	})

	test('a picture plain under the mark whose soft mask is not', async () => {
		// Review, 2026-12-12: only the colour samples were read; a mask can carry a shape on its own.
		const build = async (shaped: boolean) => {
			const doc = await strippedCopy('offsetBoxes')
			const mask = doc.context.register(
				doc.context.flateStream(Uint8Array.from({ length: 100 }, (_, i) => (shaped && i === 55 ? 0 : 255)), { Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10, ColorSpace: 'DeviceGray', BitsPerComponent: 8 })
			)
			const image = rgbImage(doc, 10, 10, () => [255, 255, 255])
			const imageStream = doc.context.lookup(image) as PDFRawStream
			imageStream.dict.set(PDFName.of('SMask'), mask)
			doc.getPage(0).node.Resources()!.set(PDFName.of('XObject'), doc.context.obj({ P: image }))
			appendContent(doc.getPage(0), 'q 100 0 0 100 100 100 cm /P Do Q')
			// The mark covers the image's right-hand columns, rows 3–7.
			return check(await doc.save(), [{ page: 1, rect: [150, 120, 200, 170] }])
		}
		expect(statuses(await build(false))['nothing-hidden']).toBe('passed')
		expect(statuses(await build(true))['nothing-hidden']).toBe('failed')
	})

	test('an older revision kept by an incremental update', async () => {
		const mark = await markOf('text', 'Account number')
		const original = (await corpusFile('text')).bytes
		const doc = await PDFDocument.load(original, { forIncrementalUpdate: true, updateMetadata: false })
		const snapshot = doc.takeSnapshot()
		const page = doc.getPage(0)
		snapshot.markRefForSave(page.ref)
		page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream('')))
		const updated = new Uint8Array([...original, ...(await doc.saveIncremental(snapshot))])
		const result = await check(updated, [mark], [mark.text!])
		expect(statuses(result)['nothing-left-behind']).toBe('failed')
		expect(problems(result)).toMatch(/revisions|written more than once/)
	})

	test('glyphs of a font without ToUnicode: no search finds them, their position does', async () => {
		const doc = await strippedCopy('noToUnicode')
		const mark = (await corpusFile('noToUnicode')).marks[0]
		coverUp(doc, 1, mark.rect)
		const result = await check(await doc.save(), [mark])
		expect(statuses(result)['nothing-hidden']).toBe('failed')
		expect(problems(result)).toContain('text is still under the mark')
	})

	test('invisible (OCR) text, which no render shows', async () => {
		const doc = await strippedCopy('mixed')
		const mark = await markOf('mixed', 'invisible text')
		const result = await check(await doc.save(), [mark], [mark.text!])
		expect(statuses(result)).toMatchObject({ 'nothing-visible': 'passed', 'nothing-hidden': 'failed' })
		expect(problems(result)).toContain('(invisible text)')
	})

	test('text inside a form XObject, drawn through its transform', async () => {
		const doc = await strippedCopy('mixed')
		const mark = await markOf('mixed', 'text in a form XObject')
		coverUp(doc, 1, mark.rect)
		const result = await check(await doc.save(), [mark], [mark.text!])
		expect(problems(result)).toContain('text is still under the mark')
		expect(problems(result)).toContain('"Form secret 42" is still in')
	})

	test('a picture the check cannot decode (JPEG) under a mark is refused, not trusted', async () => {
		const doc = await strippedCopy('text')
		const page = doc.getPage(0)
		const jpeg = doc.context.register(doc.context.stream(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' }))
		page.node.Resources()!.set(PDFName.of('XObject'), doc.context.obj({ J: jpeg }))
		appendContent(page, 'q 100 0 0 100 300 300 cm /J Do Q')
		const result = await check(await doc.save(), [{ page: 1, rect: [320, 320, 340, 340] }])
		expect(problems(result)).toContain("can't be read")
	})

	test('everything the strip list names is reported when left in', async () => {
		const result = await check((await corpusFile('mixed')).bytes, [])
		for (const left of ['Metadata', 'Names', 'OpenAction', 'Outlines', 'OCProperties', 'StructTreeRoot', 'document information', 'Annots', 'Thumb', 'script', 'ActualText', 'Filespec']) {
			expect(problems(result)).toContain(left)
		}
	})

	test('without a renderer check 1 does not run, and the whole check cannot pass', async () => {
		const result = await checkRedaction((await corpusFile('text')).bytes, { marks: [] })
		expect(statuses(result)['nothing-visible']).toBe('not-run')
		expect(result.passed).toBe(false)
	})
})

describe('the check passes a correct copy', () => {
	test('a form without resources of its own, read with its page’s', async () => {
		// Review, 2026-12-13: check 3 walked forms on their own, so this one failed ("XObject Im0 missing").
		const doc = await strippedCopy('offsetBoxes')
		const { context } = doc
		const page = doc.getPage(0)
		const bare = context.register(context.flateStream('q 20 0 0 20 0 0 cm /OxIm Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] }))
		const xobjects = page.node.Resources()!.lookupMaybe(PDFName.of('XObject'), PDFDict) ?? context.obj({})
		xobjects.set(PDFName.of('OxFm'), bare)
		xobjects.set(PDFName.of('OxIm'), rgbImage(doc, 2, 2, () => [200, 0, 0]))
		page.node.Resources()!.set(PDFName.of('XObject'), xobjects)
		appendContent(page, 'q 1 0 0 1 300 600 cm /OxFm Do Q')
		const result = await check(await savedPlain(doc), [{ page: 1, rect: [100, 100, 150, 150] }], ['Nothing like this'])
		expect(result.checks.find((c) => c.name === 'nothing-left-behind')?.problems).toEqual([])
	})

	test('a font whose glyphs can’t be measured, on a page without marks: it passes, and the page is told of', async () => {
		// Review, 2026-12-13: any font problem anywhere failed check 3; only a mark's fonts must be measured.
		const doc = await strippedCopy('offsetBoxes')
		const { context } = doc
		const page = doc.addPage([612, 792])
		const descendant = context.obj({ Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'HeiseiMin-W3', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Japan1'), Supplement: 2 } })
		const cjk = context.register(context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'HeiseiMin-W3', Encoding: '90ms-RKSJ-H', DescendantFonts: [descendant] }))
		page.node.set(PDFName.of('Resources'), context.obj({ Font: { F9: cjk } }))
		appendContent(page, 'BT /F9 12 Tf 72 700 Td <82a082a2> Tj ET')
		const result = await check(await savedPlain(doc), [{ page: 1, rect: [100, 100, 150, 150] }], ['Nothing like this'])
		expect(result.checks.find((c) => c.name === 'nothing-left-behind')?.problems).toEqual([])
		expect(result.notes).toEqual([])
		// (Four bytes nobody can read hold no phrase of twelve letters or more.)
		expect(result.unread).toEqual([])
		expect((await check(await savedPlain(doc), [{ page: 1, rect: [100, 100, 150, 150] }], ['Nothing'])).unread).toEqual([2])
	})

	describe('letters a page draws in a font that doesn’t say them', () => {
		/** What the check says of a page that draws `codes` (hexadecimal) in `font`, beside a page with a mark for `phrase`. */
		const told = async (font: (context: PDFContext) => object, codes: string, phrase: string) => {
			const doc = await strippedCopy('offsetBoxes')
			const page = doc.addPage([612, 792])
			page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F9: doc.context.register(doc.context.obj(font(doc.context) as never)) } }))
			appendContent(page, `BT /F9 12 Tf 72 700 Td <${codes}> Tj ET`)
			const { unread, checks } = await check(await savedPlain(doc), [{ page: 1, rect: [100, 100, 150, 150] }], [phrase])
			return { unread, found: checks.find((c) => c.name === 'nothing-left-behind')!.problems.some((problem) => problem.startsWith(`"${phrase}"`)) }
		}
		const widths = { FirstChar: 0, LastChar: 255, Widths: Array.from({ length: 256 }, () => 500) }
		const simple = (more: object) => () => ({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'ABCDEF+Own', ...widths, ...more })
		const type0 = (map?: string, encoding = 'Identity-H') => (context: PDFContext) => ({
			Type: 'Font', Subtype: 'Type0', BaseFont: 'ABCDEF+Own', Encoding: encoding,
			DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'ABCDEF+Own', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 } }],
			...(map ? { ToUnicode: context.register(context.flateStream(`begincodespacerange <0000> <ffff> endcodespacerange 3 beginbfchar ${map} endbfchar`)) } : {})
		})
		const own = { FontDescriptor: { Type: 'FontDescriptor', FontName: 'ABCDEF+Own', Flags: 4 } }
		const plain = { ...own.FontDescriptor, Flags: 32 }
		const names = (...of: string[]) => ({ Encoding: { Type: 'Encoding', Differences: [1, ...of] } })

		const type3 = (context: PDFContext, ...of: string[]) => ({
			Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 500, 500], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], FirstChar: 1, LastChar: 3, Widths: [500, 500, 500], ...names(...of), Resources: {},
			CharProcs: Object.fromEntries(of.map((name) => [name, context.register(context.stream('500 0 d0 0 0 400 400 re f'))]))
		})
		const [page, none] = [[2], [] as number[]]
		for (const [what, font, codes, phrase, unread, found] of [
			['glyph numbers without a table', type0(), '000100020003', 'Bob', page, false],
			['glyph numbers with one', type0('<0001> <0042> <0002> <006f> <0003> <0062>'), '000100020003', 'Bob', none, true],
			['with one that lacks a letter', type0('<0001> <0042> <0003> <0062>'), '000100020003', 'Bob', page, false],
			['with one that says a letter is none', type0('<0001> <0042> <0002> <fffd> <0003> <0062>'), '000100020003', 'Bob', page, false],
			['with one that gives a letter a sign of the font’s own', type0('<0001> <0042> <0002> <e001> <0003> <0062>'), '000100020003', 'Bob', page, false],
			['with one, but codes of unknown length', type0('<0001> <0042> <0002> <0069> <0003> <0062>', '90ms-RKSJ-H'), '010203', 'Bob', page, false],
			['with one for other words', type0('<0001> <0042> <0002> <0069> <0003> <0062>'), '000100020003', 'Bob', none, false],
			['a font with codes of its own', simple(own), '212223', 'Bob', page, false],
			['one with a known encoding all the same', simple({ ...own, Subtype: 'Type1', Encoding: 'WinAnsiEncoding' }), '426f62', 'Bob', none, true],
			['one whose space is a letter', simple(own), '202020', 'Bob', page, false],
			['one that is a plain one', simple({}), '426f62', 'Bob', none, true],
			['a TrueType one, whose encoding doesn’t count then', simple({ ...own, Encoding: 'WinAnsiEncoding' }), '426f62', 'Bob', page, true],
			['one that says it is, not in the PDF', simple({ FontDescriptor: plain }), '426f62', 'Bob', none, true],
			['one that is in the PDF, with codes of its own', (context: PDFContext) => simple({ FontDescriptor: { ...plain, FontFile2: context.register(context.stream('')) } })(), '426f62', 'Bob', page, true],
			['and with a known encoding', (context: PDFContext) => simple({ Encoding: 'WinAnsiEncoding', FontDescriptor: { ...plain, FontFile2: context.register(context.stream('')) } })(), '426f62', 'Bob', none, true],
			['glyphs with names of accented letters', simple(names('D', 'v', 'o', 'rcaron', 'aacute', 'k')), '010203040506', 'Dvořák', none, true],
			['of a Latvian one, with a cedilla', simple(names('Gcommaaccent', 'i', 'r', 't', 's')), '0102030405', 'Ģirts', none, true],
			['of a Romanian one, with a comma', simple(names('Scommaaccent', 'i', 'b')), '010203', 'Șib', none, true],
			['of one that two letters go by', simple(names('I', 'o', 'n', 'tcommaaccent', 'a')), '0102030405', 'Ionţa', page, false],
			['of one no letter has', simple(names('B', 'qmacron', 'b')), '010203', 'Bob', page, false],
			['and of letters with a stroke', simple(names('Lslash', 'o', 'dmacron', 'zdotaccent')), '01020304', 'Łođż', none, true],
			['codes past the plain ones, of no encoding', simple({}), '4a6f738e', 'José', page, false],
			['of the Mac’s', simple({ Encoding: 'MacRomanEncoding' }), '4a6f738e', 'José', none, true],
			['and of a known one', simple({ Encoding: 'WinAnsiEncoding' }), '8a696d', 'Šim', none, true],
			['glyphs with names', simple(names('B', 'o', 'b')), '010203', 'Bob', none, true],
			['with names in other forms', simple(names('uni0042', 'o.sc', 'u0062')), '010203', 'Bob', none, true],
			['one name for two letters', simple(names('B', 'o_b')), '0102', 'Bob', none, true],
			['with names that say nothing', simple({ ...own, ...names('g1', 'g2', 'g3') }), '010203', 'Bob', page, false],
			['drawn glyphs with names', (context: PDFContext) => type3(context, 'B', 'o', 'b'), '010203', 'Bob', none, true],
			['and with numbers', (context: PDFContext) => type3(context, '66', '111', '98'), '010203', 'Bob', page, false],
			['signs', () => ({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Symbol' }), '424f42', 'Rob', page, false]
		] as const) test(what, async () => expect(await told(font, codes, phrase)).toEqual({ unread: [...unread], found }))

		test('in a pattern of the page', async () => {
			const doc = await strippedCopy('offsetBoxes')
			const { context } = doc
			const font = context.register(context.obj(type0()(context) as never))
			const tile = context.register(context.flateStream('BT /F9 6 Tf 2 20 Td <000100020003> Tj ET', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 50, 50], XStep: 50, YStep: 50, Resources: { Font: { F9: font } } }))
			const page = doc.addPage([612, 792])
			page.node.set(PDFName.of('Resources'), context.obj({ Pattern: { P0: tile } }))
			appendContent(page, 'q /Pattern cs /P0 scn 0 0 400 400 re f Q')
			expect((await check(await savedPlain(doc), [{ page: 1, rect: [100, 100, 150, 150] }], ['Bob'])).unread).toEqual([2])
		})
	})

	test('a labelled copy: checked before its boxes, and the boxes change nothing outside the marks', async () => {
		const file = await corpusFile('mixed')
		const areas = file.marks.map((m, i) => ({ page: m.page, rect: m.rect, label: i === 0 ? 'Account' : undefined }))
		const { checked } = await prepareRedaction(file.bytes, { areas, engine: pictureEngine(renderer.renderPage) })
		const result = await check(checked, areas, file.marks.flatMap((m) => (m.text ? [m.text] : [])))
		expect(problems(result)).toBe('')
		expect(result.passed).toBe(true)
		const finished = await drawBoxes(checked, areas)
		expect(await differsOnlyInside(checked, finished, areas)).toEqual([])
	})

	test('a filled rectangle that covers a whole mark (a background) carries nothing and passes', async () => {
		const doc = await strippedCopy('offsetBoxes')
		appendContent(doc.getPage(0), 'q 0.9 0.9 0.8 rg 0 0 400 400 re f Q')
		const result = await check(await doc.save(), [{ page: 1, rect: [100, 100, 150, 150] }])
		expect(statuses(result)['nothing-hidden']).toBe('passed')
	})

	test('a picture whose pixels under the mark are blank passes; one pixel of ink there fails it', async () => {
		const build = async (ink: boolean) => {
			const doc = await strippedCopy('offsetBoxes')
			const image = rgbImage(doc, 10, 10, (x, y) => (ink && x === 5 && y === 5 ? [0, 0, 0] : x < 3 ? [200, 0, 0] : [255, 255, 255]))
			doc.getPage(0).node.Resources()!.set(PDFName.of('XObject'), doc.context.obj({ P: image }))
			appendContent(doc.getPage(0), 'q 100 0 0 100 100 100 cm /P Do Q')
			// The mark covers the image's right-hand columns, rows 3–7 (pixels 40–80 points in).
			return check(await doc.save(), [{ page: 1, rect: [150, 120, 200, 170] }])
		}
		expect(statuses(await build(false))['nothing-hidden']).toBe('passed')
		expect(statuses(await build(true))['nothing-hidden']).toBe('failed')
	})
})

describe('helpers', () => {
	test('differsOnlyInside reports anything drawn outside the marks', async () => {
		const checked = await rewriteFromScratch(await strippedCopy('text'))
		const doc = await PDFDocument.load(checked)
		doc.getPage(0).drawRectangle({ x: 400, y: 400, width: 20, height: 20, color: rgb(0, 0, 0) })
		expect(await differsOnlyInside(checked, await doc.save(), [{ page: 1, rect: [72, 690, 300, 720] }])).toEqual(['Page 1: something new was drawn outside the marks'])
	})

	test('a phrase too short to search the file for is said, not skipped silently', async () => {
		const result = await check((await corpusFile('text')).bytes, [], ['ab', 'long enough'])
		expect(result.notes).toHaveLength(1)
		expect(result.notes[0]).toContain('"ab" is too short')
	})

	test('phrases are compared by their letters and digits only', () => {
		expect(squeeze('Account  1234-5678')).toBe('account12345678')
		expect(squeeze('ÆØÅ æøå')).toBe('æøåæøå')
	})

	test('plain means one colour within rendering noise', () => {
		expect(isPlain({ width: 2, height: 1, data: new Uint8Array([255, 255, 255, 255, 250, 252, 255, 255]) })).toBe(true)
		expect(isPlain({ width: 2, height: 1, data: new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255]) })).toBe(false)
	})
})
