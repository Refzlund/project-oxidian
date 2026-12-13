import { afterAll, describe, expect, test } from 'bun:test'
import { PDFDocument } from '@cantoo/pdf-lib'
import { encode as encodePng } from '@cantoo/pdf-lib/upng'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { corpusFile } from '../testing/corpus'
import type { UserRect } from '../core/types'
import { companionToExport, exportAnnotations, wrapText, type ExportItem } from './annotations'
import { walkPage } from './content'
import { readEncryption } from './load'
import { fieldsOf, readWithPdfjs, testRenderer } from './pdfjs-in-tests'

const renderer = testRenderer()
afterAll(() => renderer.close())

/** Liberation Sans, as Obsidian's PDF.js ships it (SIL OFL 1.1): read from pdfjs-dist in tests. */
const liberationSans = async () => new Uint8Array(await Bun.file(join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts', 'LiberationSans-Regular.ttf')).arrayBuffer())

/** A 2×2 PNG of one colour. */
const png = (r: number, g: number, b: number) => new Uint8Array(encodePng([new Uint8Array([r, g, b, 255, r, g, b, 255, r, g, b, 255, r, g, b, 255]).buffer], 2, 2, 0))

/** One of every kind, on page 1 of the text corpus file (612 × 792). */
const everything: ExportItem[] = [
	{ kind: 'markup', id: 'h1', page: 1, style: 'highlight', color: '#ffd400', quads: [[72, 697, 160, 710]] },
	{ kind: 'markup', id: 'u1', page: 1, style: 'underline', color: '#ff0000', quads: [[72, 667, 160, 680]] },
	{ kind: 'markup', id: 'q1', page: 1, style: 'squiggly', color: '#00aa00', quads: [[72, 637, 160, 650]] },
	{ kind: 'ink', id: 'i1', page: 1, color: '#0000ff', width: 2, outline: [[{ x: 300, y: 300 }, { x: 400, y: 302 }, { x: 400, y: 306 }, { x: 300, y: 304 }]], centre: [[{ x: 300, y: 302 }, { x: 400, y: 304 }]] },
	{ kind: 'shape', id: 's1', page: 1, shape: 'rectangle', rect: [100, 100, 200, 160], stroke: '#000000', fill: '#ccccff', width: 1 },
	{ kind: 'shape', id: 's2', page: 1, shape: 'ellipse', rect: [220, 100, 300, 160], stroke: '#000000', width: 2, dash: [3, 2] },
	{ kind: 'shape', id: 's3', page: 1, shape: 'rectangle', rect: [320, 100, 400, 160], angle: 30, stroke: '#aa0000', width: 1 },
	{ kind: 'shape', id: 's4', page: 1, shape: 'diamond', rect: [420, 100, 500, 160], fill: '#00aa00', width: 1 },
	{ kind: 'line', id: 'l1', page: 1, points: [{ x: 100, y: 400 }, { x: 250, y: 450 }], stroke: '#000000', width: 1.5, ends: ['None', 'OpenArrow'] },
	{ kind: 'line', id: 'l2', page: 1, points: [{ x: 300, y: 400 }, { x: 350, y: 450 }, { x: 400, y: 400 }], stroke: '#333333', width: 1, ends: ['Circle', 'ClosedArrow'] },
	{ kind: 'text', id: 't1', page: 1, rect: [100, 500, 300, 560], text: 'A text box that wraps onto a second line', fontSize: 12, color: '#202020', fill: '#ffffee' },
	{ kind: 'comment', id: 'c1', page: 1, at: { x: 500, y: 700 }, text: 'Compare with chapter 2', time: '2026-12-12T18:40:00Z', replies: [{ text: 'Agreed', time: '2026-12-12T19:00:00Z', author: 'Ada' }], resolved: true },
	{ kind: 'bookmark', id: 'b1', page: 1, y: 600, name: 'Method' },
	{ kind: 'cover', id: 'v1', page: 1, rect: [450, 450, 550, 480], color: '#fbf8f0' },
	{ kind: 'image', id: 'p1', page: 1, rect: [450, 300, 490, 340], bytes: png(255, 0, 0) }
]

type Pdf = Awaited<ReturnType<typeof readWithPdfjs>>
const annotationsOf = async (pdf: Pdf, page = 1) => (await (await pdf.getPage(page)).getAnnotations()) as { subtype: string; hasAppearance?: boolean; id: string; inReplyTo?: string; replyType?: string; quadPoints?: unknown; lineEndings?: string[]; contentsObj?: { str: string } }[]

/** The mean colour of an area of page 1, rendered without annotations (what flattening drew). */
async function meanColour(bytes: Uint8Array, rect: UserRect): Promise<[number, number, number]> {
	const { data } = await renderer.renderArea(bytes, 1, rect)
	const sum = [0, 0, 0]
	for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c]
	return sum.map((s) => Math.round(s / (data.length / 4))) as [number, number, number]
}

describe('editable', () => {
	test('each kind becomes its PDF annotation, every one with an appearance', async () => {
		const { bytes } = await corpusFile('text')
		const result = await exportAnnotations(bytes, everything, { mode: 'editable', author: 'Arthur' })
		expect(result.leftOut).toEqual([])
		const pdf = await readWithPdfjs(result.bytes)
		const annotations = await annotationsOf(pdf)
		const subtypes = annotations.map((a) => a.subtype).sort()
		expect(subtypes).toEqual(['Circle', 'FreeText', 'Highlight', 'Ink', 'Line', 'Polygon', 'Polygon', 'PolyLine', 'Popup', 'Square', 'Squiggly', 'Text', 'Text', 'Text', 'Underline'].sort())
		for (const annotation of annotations.filter((a) => a.subtype !== 'Popup')) expect([annotation.subtype, annotation.hasAppearance]).toEqual([annotation.subtype, true])
		expect(annotations.find((a) => a.subtype === 'Highlight')!.quadPoints).toBeDefined()
		expect(annotations.find((a) => a.subtype === 'Line')!.lineEndings).toEqual(['None', 'OpenArrow'])
		// The reply and the resolved state answer the comment.
		const [comment, ...answers] = annotations.filter((a) => a.subtype === 'Text')
		expect(comment.contentsObj!.str).toBe('Compare with chapter 2')
		expect(answers.map((a) => [a.inReplyTo, a.replyType])).toEqual([
			[comment.id, 'R'],
			[comment.id, 'R']
		])
		// Bookmarks are outline entries; covers and pictures are drawn into the page.
		expect(((await pdf.getOutline()) ?? []).map((o: { title: string }) => o.title)).toEqual(['Method'])
		const doc = await PDFDocument.load(result.bytes)
		const images: UserRect[] = []
		walkPage(doc.getPage(0), (event) => event.kind === 'image' && images.push(event.box))
		expect(images).toEqual([[450, 300, 490, 340]])
	})

	test('a bookmark joins an existing outline under its own entry', async () => {
		const { bytes } = await corpusFile('outline')
		const result = await exportAnnotations(bytes, [{ kind: 'bookmark', id: 'b', page: 3, y: 500, name: 'Mine' }], { mode: 'editable' })
		const outline = (await (await readWithPdfjs(result.bytes)).getOutline()) as { title: string; items: { title: string }[] }[]
		expect(outline.map((o) => o.title)).toEqual(['Chapter 1', 'Chapter 2', 'Bookmarks'])
		expect(outline[2].items.map((o) => o.title)).toEqual(['Mine'])
	})
})

describe('flatten', () => {
	test('a second flattened export leaves the first one’s look alone', async () => {
		// Review, 2026-12-12: every export named its page resources Ox0…, so the second one's opacity replaced the first's.
		const { bytes } = await corpusFile('text')
		const faint: ExportItem = { kind: 'shape', id: 'a', page: 1, shape: 'rectangle', rect: [100, 100, 200, 160], fill: '#0000ff', width: 1, opacity: 0.2 }
		const area: UserRect = [120, 110, 180, 150]
		const once = await exportAnnotations(bytes, [faint], { mode: 'flatten' })
		const before = await meanColour(once.bytes, area)
		const twice = await exportAnnotations(once.bytes, [{ ...faint, id: 'b', rect: [300, 100, 400, 160], opacity: 0.9 }], { mode: 'flatten' })
		expect(await meanColour(twice.bytes, area)).toEqual(before)
	})

	test('everything is drawn into the page and no annotation is left', async () => {
		const { bytes } = await corpusFile('text')
		const result = await exportAnnotations(bytes, everything, { mode: 'flatten' })
		const pdf = await readWithPdfjs(result.bytes)
		expect(await annotationsOf(pdf)).toEqual([])
		// The highlight multiplies yellow into the page (the text under it stays dark, the paper turns yellow).
		const [r, g, b] = await meanColour(result.bytes, [150, 697, 160, 699])
		expect(r).toBeGreaterThan(200)
		expect(b).toBeLessThan(120)
		expect(g).toBeGreaterThan(150)
		// The ink is blue, the diamond green, the picture red.
		expect(await meanColour(result.bytes, [340, 302, 360, 304])).toEqual([0, 0, 255])
		expect((await meanColour(result.bytes, [455, 125, 465, 135]))[1]).toBeGreaterThan(150)
		expect(await meanColour(result.bytes, [455, 305, 485, 335])).toEqual([255, 0, 0])
		const text = (await (await pdf.getPage(1)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ')
		expect(text).toContain('A text box that wraps')
		expect(text).toContain('Compare with chapter 2')
	})
})

describe('writing beside pages', () => {
	const beside: ExportItem[] = [
		{ kind: 'ink', id: 'far', page: 1, color: '#ff0000', width: 2, outline: [[{ x: 640, y: 400 }, { x: 700, y: 400 }, { x: 700, y: 404 }, { x: 640, y: 404 }]], centre: [[{ x: 640, y: 402 }, { x: 700, y: 402 }]] },
		{ kind: 'ink', id: 'edge', page: 1, color: '#ff0000', width: 2, outline: [[{ x: 600, y: 300 }, { x: 640, y: 300 }, { x: 640, y: 304 }, { x: 600, y: 304 }]], centre: [[{ x: 600, y: 302 }, { x: 640, y: 302 }]] }
	]

	test('grow: the page grows to hold it, its boxes keeping what was there', async () => {
		const { bytes } = await corpusFile('text')
		const result = await exportAnnotations(bytes, beside, { mode: 'flatten', outside: 'grow' })
		expect(result.grown[1][2]).toBeGreaterThanOrEqual(700)
		const view = (await (await readWithPdfjs(result.bytes)).getPage(1)).view
		expect(view[0]).toBeLessThanOrEqual(0)
		expect(view[2]).toBeGreaterThanOrEqual(700)
		expect(await meanColour(result.bytes, [660, 401, 680, 403])).toEqual([255, 0, 0])
	})

	test('leave out: what lies wholly beside the page goes; what crosses the edge stays', async () => {
		const { bytes } = await corpusFile('text')
		const result = await exportAnnotations(bytes, beside, { mode: 'editable', outside: 'leave-out' })
		expect(result.leftOut).toEqual(['far'])
		expect((await annotationsOf(await readWithPdfjs(result.bytes))).map((a) => a.subtype)).toEqual(['Ink'])
	})
})

describe('form values', () => {
	const values: ExportItem[] = [
		{ kind: 'field', id: 'f1', name: 'applicant.name', value: 'Grace Hopper' },
		{ kind: 'field', id: 'f2', name: 'agree', value: false },
		{ kind: 'field', id: 'f3', name: 'country', value: 'Norway' },
		{ kind: 'field', id: 'f4', name: 'missing', value: 'x' },
		{ kind: 'field', id: 'f5', name: 'country', value: 'Atlantis' }
	]

	test('editable: the values are in the form; a missing field or option is reported, not guessed', async () => {
		const { bytes } = await corpusFile('acroForm')
		const result = await exportAnnotations(bytes, values, { mode: 'editable' })
		expect(result.leftOut).toEqual(['f4', 'f5'])
		const fields = (await fieldsOf((await readWithPdfjs(result.bytes))))!
		const value = (name: string) => fields[name].find((f) => f.type)?.value
		expect([value('applicant.name'), value('agree'), value('country')]).toEqual(['Grace Hopper', 'Off', 'Norway'])
	})

	test('a radio button named by its state, as PDF.js names it, selects the option at that place', async () => {
		// The corpus's radio group lists its options in `/Opt` (small, large), so its states are `0` and `1`.
		const { bytes } = await corpusFile('acroForm')
		const result = await exportAnnotations(bytes, [{ kind: 'field', id: 'r', name: 'size', value: '0' }], { mode: 'editable' })
		expect(result.leftOut).toEqual([])
		const form = (await PDFDocument.load(result.bytes)).getForm()
		expect(form.getRadioGroup('size').getSelected()).toBe('small')
	})

	test('a radio value that is neither an option nor a state is reported', async () => {
		const { bytes } = await corpusFile('acroForm')
		const result = await exportAnnotations(bytes, [{ kind: 'field', id: 'r', name: 'size', value: '7' }], { mode: 'editable' })
		expect(result.leftOut).toEqual(['r'])
	})

	test('flatten: the values are drawn and the form is gone', async () => {
		const { bytes } = await corpusFile('acroForm')
		const result = await exportAnnotations(bytes, values.slice(0, 3), { mode: 'flatten' })
		const pdf = await readWithPdfjs(result.bytes)
		expect(await fieldsOf(pdf)).toBeNull()
		const text = (await (await pdf.getPage(2)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ')
		expect(text).toContain('Grace Hopper')
	})
})

describe('fonts', () => {
	const greek: ExportItem = { kind: 'text', id: 'g', page: 1, rect: [100, 500, 400, 560], text: 'Αλφα Жук æøå ≤ √2', fontSize: 14, color: '#000000' }

	test('with Liberation Sans (from Obsidian’s PDF.js) Greek, Cyrillic and maths are real, searchable text', async () => {
		const { bytes } = await corpusFile('text')
		const result = await exportAnnotations(bytes, [greek], { mode: 'flatten', font: await liberationSans() })
		expect(result.pictured).toEqual([])
		const text = (await (await (await readWithPdfjs(result.bytes)).getPage(1)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join('')
		expect(text).toContain('Αλφα Жук æøå ≤ √2')
		// A subset: far smaller than the 139 KB font file.
		expect(result.bytes.length - bytes.length).toBeLessThan(40_000)
	})

	test('with Helvetica only, such text becomes a picture, or is reported when no picture can be made', async () => {
		const { bytes } = await corpusFile('text')
		let asked = ''
		const pictured = await exportAnnotations(bytes, [greek], { mode: 'editable', pictureText: async (item) => ((asked = item.text), png(0, 0, 0)) })
		expect(asked).toBe(greek.kind === 'text' ? greek.text : '')
		expect(pictured.pictured).toEqual(['g'])
		const reported = await exportAnnotations(bytes, [greek], { mode: 'editable' })
		expect(reported.unshowable).toEqual(['g'])
	})
})

describe('the rest', () => {
	test('a protected original keeps its password when asked', async () => {
		const { bytes, password } = await corpusFile('encrypted')
		const result = await exportAnnotations(bytes, everything.slice(0, 2), { mode: 'editable', password: password!.user, keepPassword: password })
		expect((await readEncryption(result.bytes)).encrypted).toBe(true)
		expect((await annotationsOf(await readWithPdfjs(result.bytes, password!.user))).length).toBe(2)
	})

	test('an item on a page that is not there is left out', async () => {
		const { bytes } = await corpusFile('text')
		const result = await exportAnnotations(bytes, [{ ...everything[0], page: 9 } as ExportItem], { mode: 'editable' })
		expect(result.leftOut).toEqual(['h1'])
	})

	test('companion annotations and comment threads resolve: a thread on a highlight sits at its first line', () => {
		const items = companionToExport(
			[
				{ id: 'h', type: 'highlight', page: 2, map: 0, color: 'yellow', quads: [[10, 20, 30, 40]], quote: { exact: 'x', prefix: '', suffix: '' } },
				{ id: 'k', type: 'cover', page: 1, map: 0, rect: [0, 0, 5, 5], paper: '#fefefe' }
			],
			[
				{ id: 'c', page: 2, anchorQuads: [[10, 20, 30, 40]], text: 'Note', time: '2026-12-12T00:00:00Z' },
				{ id: 'd', page: 1, at: { x: 5, y: 6 }, text: 'Here', time: '2026-12-12T00:00:00Z', author: 'Ada' }
			],
			(stored) => (stored === 'yellow' ? '#ffd400' : stored)
		)
		expect(items).toEqual([
			{ kind: 'markup', id: 'h', page: 2, style: 'highlight', color: '#ffd400', quads: [[10, 20, 30, 40]] },
			{ kind: 'cover', id: 'k', page: 1, rect: [0, 0, 5, 5], color: '#fefefe' },
			{ kind: 'comment', id: 'c', page: 2, at: { x: 10, y: 40 }, text: 'Note', time: '2026-12-12T00:00:00Z', author: undefined, replies: undefined, resolved: undefined, color: undefined },
			{ kind: 'comment', id: 'd', page: 1, at: { x: 5, y: 6 }, text: 'Here', time: '2026-12-12T00:00:00Z', author: 'Ada', replies: undefined, resolved: undefined, color: undefined }
		])
	})

	test('text wraps by words to the width', async () => {
		const doc = await PDFDocument.create()
		const font = await doc.embedFont('Helvetica')
		expect(wrapText('one two three four', font, 10, 40)).toEqual(['one two', 'three', 'four'])
		expect(wrapText('a\nb', font, 10, 100)).toEqual(['a', 'b'])
	})
})
