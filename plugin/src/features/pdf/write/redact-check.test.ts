import { afterAll, describe, expect, test } from 'bun:test'
import { PDFDocument, PDFName, rgb } from '@cantoo/pdf-lib'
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

	test('phrases are compared by their letters and digits only', () => {
		expect(squeeze('Account  1234-5678')).toBe('account12345678')
		expect(squeeze('ÆØÅ æøå')).toBe('æøåæøå')
	})

	test('plain means one colour within rendering noise', () => {
		expect(isPlain({ width: 2, height: 1, data: new Uint8Array([255, 255, 255, 255, 250, 252, 255, 255]) })).toBe(true)
		expect(isPlain({ width: 2, height: 1, data: new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255]) })).toBe(false)
	})
})
