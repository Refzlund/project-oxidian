import { afterAll, describe, expect, test } from 'bun:test'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFNumber, type PDFWidgetAnnotation } from '@cantoo/pdf-lib'
import { encode as encodePng } from '@cantoo/pdf-lib/upng'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { emptyCompanion } from '../core/companion'
import { displayMatrix, elementToCanvas, elementToUser } from '../core/coords'
import { fieldChange, storedFor, valueFrom, type WidgetData } from '../forms/values'
import { corpusFile } from '../testing/corpus'
import type { UserRect } from '../core/types'
import { companionToExport, exportAnnotations, wrapText, type ExportItem, type ExportOptions } from './annotations'
import { drawingItems, type DrawingItemDeps, type PlacedElement } from './drawing-items'
import { contains, identity, safeDecode, walkContent, walkPage, type ContentEvent } from './content'
import { chunk, exifData, exifSegment, jfifSegment, quarters, quartersPng, segment, withSegments } from './jpeg-in-tests'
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

test('ink in layers: each adds what the ones under it leave, faded together by the item’s opacity', async () => {
	const { bytes } = await corpusFile('text')
	const box = (l: number, r: number) => [[{ x: l, y: 300 }, { x: r, y: 300 }, { x: r, y: 320 }, { x: l, y: 320 }]]
	const ink = (id: string, opacity?: number): ExportItem => ({ kind: 'ink', id, page: 1, color: '#000000', width: 2, outline: box(300, 400), centre: [[{ x: 300, y: 310 }, { x: 400, y: 310 }]], shades: [{ outline: box(300, 400), opacity: 0.5 }, { outline: box(350, 400), opacity: 0.6 }], ...(opacity ? { opacity } : {}) })
	// Under one layer half is left of the paper's white, under both 0.5 × 0.4 of it; at half the opacity, half as much is taken.
	for (const [opacity, light, dark] of [[undefined, 0.5, 0.2], [0.5, 0.75, 0.6]] as const) {
		const { bytes: out } = await exportAnnotations(bytes, [ink('i', opacity)], { mode: 'flatten' })
		expect((await meanColour(out, [310, 305, 340, 315]))[0] / 255).toBeCloseTo(light, 1)
		expect((await meanColour(out, [360, 305, 390, 315]))[0] / 255).toBeCloseTo(dark, 1)
	}
})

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

/*
	Slices, closed lines and sticky notes, made as an export makes them (`drawing-items.ts`), written as real
	paths: Bézier curves for a slice, the even-odd rule for a closed line, and no outline for a sticky note.
*/
describe('slices, closed lines and sticky notes', () => {
	const colourDeps: DrawingItemDeps = { colour: (stored) => stored, strokeOutline: () => [] }
	const made = async (el: object) => (await drawingItems({ page: 1, ...el } as PlacedElement, colourDeps)).items
	// A wedge three quarters round a circle at (200, 200), r 100: the quarter left out is the top right as seen.
	const wedge = { id: 'w', type: 'ellipse', x: 100, y: 100, w: 200, h: 200, arcFrom: 0, arcSweep: 270, fill: '#ff0000', stroke: '#ff0000' }
	// The bottom half of a circle at (200, 500), r 100, as an arc: its fill isn't drawn.
	const arc = { id: 'a', type: 'ellipse', x: 100, y: 400, w: 200, h: 200, arcFrom: 0, arcSweep: 180, arcOpen: true, fill: '#00ff00', stroke: '#000000' }
	// A five-pointed star drawn in one line round (every second corner): the even-odd rule leaves its middle empty.
	const corner = (i: number) => [80 + 80 * Math.cos(((90 + 144 * i) * Math.PI) / 180), 80 + 80 * Math.sin(((90 + 144 * i) * Math.PI) / 180)]
	const star = { id: 's', type: 'line', x: 370, y: 120, w: 160, h: 160, closed: true, points: [0, 1, 2, 3, 4].map(corner), fill: '#0000ff', stroke: '#0000ff', strokeWidth: 1 }
	const sticky = { id: 'n', type: 'rectangle', sticky: true, x: 400, y: 400, w: 100, h: 100, fill: '#ffff00', strokeWidth: 0 }

	test('editable: a wedge and a closed line are polygons, an arc a polyline, a sticky note a square', async () => {
		const { bytes } = await corpusFile('text')
		const items = [...(await made(wedge)), ...(await made(arc)), ...(await made(star)), ...(await made(sticky))]
		const result = await exportAnnotations(bytes, items, { mode: 'editable' })
		const subtypes = (await annotationsOf(await readWithPdfjs(result.bytes))).map((a) => [a.id, a.subtype, a.hasAppearance])
		expect(subtypes.map(([, subtype, shown]) => [subtype, shown])).toEqual([['Polygon', true], ['PolyLine', true], ['Polygon', true], ['Square', true]])
	})

	test('flattened: the wedge leaves its quarter out, the arc is unfilled, the star’s middle is empty, the sticky note has no outline', async () => {
		const { bytes } = await corpusFile('text')
		const items = [...(await made(wedge)), ...(await made(arc)), ...(await made(star)), ...(await made(sticky))]
		const result = await exportAnnotations(bytes, items, { mode: 'flatten' })
		const white: [number, number, number] = [255, 255, 255]
		// The wedge: the three quarters it covers, and the one it leaves out (user space is y up).
		expect(await meanColour(result.bytes, [230, 140, 260, 170])).toEqual([255, 0, 0])
		expect(await meanColour(result.bytes, [140, 140, 170, 170])).toEqual([255, 0, 0])
		expect(await meanColour(result.bytes, [140, 230, 170, 260])).toEqual([255, 0, 0])
		expect(await meanColour(result.bytes, [230, 230, 260, 260])).toEqual(white)
		// (Its edge is a curve: a point just inside the circle near 45° is filled, one just outside is not.)
		expect(await meanColour(result.bytes, [264, 134, 266, 136])).toEqual([255, 0, 0])
		expect(await meanColour(result.bytes, [274, 124, 276, 126])).toEqual(white)
		// The arc: between its curve and its chord nothing is painted; on the curve it is.
		expect(await meanColour(result.bytes, [190, 440, 210, 460])).toEqual(white)
		expect(await meanColour(result.bytes, [199, 399, 201, 401])).not.toEqual(white)
		// The star: a point is filled, the middle is not.
		expect(await meanColour(result.bytes, [448, 252, 452, 256])).toEqual([0, 0, 255])
		expect(await meanColour(result.bytes, [446, 196, 454, 204])).toEqual(white)
		// The sticky note: filled to its edge, and nothing drawn round it.
		expect(await meanColour(result.bytes, [401, 401, 499, 499])).toEqual([255, 255, 0])
		expect(await meanColour(result.bytes, [398, 420, 399.6, 480])).toEqual(white)
	})

	test('dotted: a slice and a closed line keep round dots as wide as the line, as the editor draws them, not dashes', async () => {
		const { bytes } = await corpusFile('text')
		// Width 4, dotted: a dot every 10.1 units, from where the outline starts. A slice starts at its centre and
		// runs out to 3 o'clock; a closed line runs from its first corner to its second.
		const dottedWedge = { id: 'dw', type: 'ellipse', x: 100, y: 100, w: 200, h: 200, arcFrom: 0, arcSweep: 270, stroke: '#000000', strokeWidth: 4, strokeStyle: 'dotted' }
		const dottedPolygon = { id: 'dp', type: 'line', x: 300, y: 420, w: 200, h: 100, closed: true, points: [[0, 0], [200, 0], [100, 100]], stroke: '#000000', strokeWidth: 4, strokeStyle: 'dotted' }
		const result = await exportAnnotations(bytes, [...(await made(dottedWedge)), ...(await made(dottedPolygon))], { mode: 'flatten' })
		const grey = async (rect: UserRect) => (await meanColour(result.bytes, rect))[0]
		for (const [x, y] of [
			[200, 200],
			[300, 420]
		]) {
			// A dot 10.1 along: ink. Halfway between the dots: none (a dash as long as the line is wide reaches it).
			expect(await grey([x + 9.6, y - 0.5, x + 10.6, y + 0.5])).toBeLessThan(150)
			expect(await grey([x + 4.6, y - 0.5, x + 5.6, y + 0.5])).toBeGreaterThan(240)
		}
	})
})

describe('ends and corners', () => {
	const made = async (el: object) => (await drawingItems({ page: 1, ...el } as PlacedElement, { colour: (stored) => stored, strokeOutline: () => [] })).items

	test('a square line stops at its end point, a round one goes half its width further; square corners are pointed', async () => {
		const { bytes } = await corpusFile('text')
		const line = (id: string, y: number, over: object = {}) => ({ id, type: 'line', x: 100, y, w: 200, h: 0, points: [[0, 0], [200, 0]], stroke: '#000000', strokeWidth: 20, ...over })
		const corner = (id: string, x: number, over: object = {}) => ({ id, type: 'line', x, y: 300, w: 80, h: 80, closed: true, points: [[0, 0], [80, 0], [80, 80], [0, 80]], stroke: '#000000', strokeWidth: 20, ...over })
		const square = { strokeEdges: 'square' }
		const elements = [line('r', 500), line('s', 450, square), corner('cr', 100), corner('cs', 300, square)]
		const result = await exportAnnotations(bytes, (await Promise.all(elements.map(made))).flat(), { mode: 'flatten' })
		const grey = async (rect: UserRect) => (await meanColour(result.bytes, rect))[0]
		expect(await grey([304, 497, 307, 503])).toBeLessThan(20)
		expect(await grey([301, 445, 307, 455])).toBeGreaterThan(250)
		expect(await grey([294, 445, 299, 455])).toBeLessThan(20)
		// An arrow's head is round on either, its tip half a line past the end: a pointed one would reach 22 past it.
		const arrow = await exportAnnotations(bytes, await made({ ...line('a', 550, square), type: 'arrow' }), { mode: 'flatten' })
		expect((await meanColour(arrow.bytes, [313, 549, 318, 551]))[0]).toBeGreaterThan(250)
		expect((await meanColour(arrow.bytes, [303, 549, 308, 551]))[0]).toBeLessThan(20)
		// Just inside a corner's point, 8 out from it both ways.
		expect(await grey([91.5, 291.5, 92.5, 292.5])).toBeGreaterThan(200)
		expect(await grey([291.5, 291.5, 292.5, 292.5])).toBeLessThan(20)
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

/** Renames a check box widget's on state (pdf-lib makes every one `Yes`), in its normal and down appearances. */
function renameOnState(widget: PDFWidgetAnnotation, state: string) {
	const appearances = widget.dict.lookup(PDFName.of('AP'), PDFDict)
	for (const key of ['N', 'D']) {
		const dict = appearances.lookupMaybe(PDFName.of(key), PDFDict)
		const on = dict?.get(PDFName.of('Yes'))
		if (!dict || !on) continue
		dict.delete(PDFName.of('Yes'))
		dict.set(PDFName.of(state), on)
	}
}

/**
 * A one-page form made with pdf-lib, holding the shapes real forms use and pdf-lib's own API can't fill right:
 * - `married`: two check boxes of one field, on states `1` ("Yes") and `2` ("No");
 * - `rating`: a radio group of options `1`…`5`, which pdf-lib lists in `/Opt`, so their states are `0`…`4`;
 * - `country` (a drop-down) and `languages` (a list allowing several): options as [export, display] pairs.
 */
async function builtForm(): Promise<Uint8Array> {
	const doc = await PDFDocument.create()
	const page = doc.addPage([612, 792])
	const form = doc.getForm()
	const married = form.createCheckBox('married')
	married.addToPage(page, { x: 72, y: 700, width: 14, height: 14 })
	married.addToPage(page, { x: 120, y: 700, width: 14, height: 14 })
	married.acroField.getWidgets().forEach((widget, i) => renameOnState(widget, String(i + 1)))
	const rating = form.createRadioGroup('rating')
	;['1', '2', '3', '4', '5'].forEach((option, i) => rating.addOptionToPage(option, page, { x: 72 + i * 30, y: 600, width: 14, height: 14 }))
	const pairs = (list: [string, string][]) => list.map(([value, display]) => ({ value: PDFHexString.fromText(value), display: PDFHexString.fromText(display) }))
	const country = form.createDropdown('country')
	country.addToPage(page, { x: 72, y: 500, width: 200, height: 20 })
	country.acroField.setOptions(pairs([['NO', 'Norway'], ['SE', 'Sweden']]))
	const languages = form.createOptionList('languages')
	languages.addToPage(page, { x: 72, y: 400, width: 200, height: 60 })
	languages.acroField.setOptions(pairs([['nb', 'Norwegian'], ['sv', 'Swedish'], ['da', 'Danish']]))
	languages.enableMultiselect()
	return doc.save()
}

/** Page 1's widgets as the view reads them (PDF.js's `getAnnotations()`). */
const widgetsOf = async (bytes: Uint8Array) => (await (await (await readWithPdfjs(bytes)).getPage(1)).getAnnotations()) as WidgetData[]

/** A check box field's state as saved (`/V`). */
const checkState = (doc: PDFDocument, name: string) => doc.getForm().getCheckBox(name).acroField.getValue().decodeText()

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

	test('a check box ticked in the view is shown and saved by its own on state, not the first box’s', async () => {
		const bytes = await builtForm()
		const [yes, no] = (await widgetsOf(bytes)).filter((w) => w.fieldName === 'married')
		expect([yes.exportValue, no.exportValue]).toEqual(['1', '2'])
		// The person ticks "No": what's kept shows only "No" ticked, and the copy says "No".
		const value = valueFrom(no, { value: true })!
		expect([storedFor(yes, value).value, storedFor(no, value).value]).toEqual([false, true])
		const change = fieldChange(emptyCompanion(), 'married', value, 1, () => 'm')
		if (change.kind !== 'add') throw new Error('a new field is added')
		const result = await exportAnnotations(bytes, companionToExport([change.field], [], (c) => c), { mode: 'editable' })
		expect(result.leftOut).toEqual([])
		expect(checkState(await PDFDocument.load(result.bytes), 'married')).toBe('2')
		// PDF.js reading the copy: the first box off, the second on.
		expect((await fieldsOf(await readWithPdfjs(result.bytes)))!.married.filter((f) => f.type).map((f) => f.value)).toEqual(['Off', '2'])
	})

	test('a check box value kept as a boolean (before on states were kept) still reads and saves the old way', async () => {
		const bytes = await builtForm()
		const [yes, no] = (await widgetsOf(bytes)).filter((w) => w.fieldName === 'married')
		expect([storedFor(yes, true).value, storedFor(no, true).value, storedFor(yes, false).value]).toEqual([true, true, false])
		const saved = async (value: boolean | string) => checkState(await PDFDocument.load((await exportAnnotations(bytes, [{ kind: 'field', id: 'm', name: 'married', value }], { mode: 'editable' })).bytes), 'married')
		expect([await saved(true), await saved(false), await saved('Off')]).toEqual(['1', 'Off', 'Off'])
		const unknown = await exportAnnotations(bytes, [{ kind: 'field', id: 'm', name: 'married', value: 'Maybe' }], { mode: 'editable' })
		expect(unknown.leftOut).toEqual(['m'])
	})

	test('a radio group of numbered options (pdf-lib’s /Opt) saves the button PDF.js named by its state', async () => {
		const bytes = await builtForm()
		const third = (await widgetsOf(bytes)).filter((w) => w.fieldName === 'rating')[2]
		// The state of option "3" is "2": read first as an option name, it picked the button "2".
		const value = valueFrom(third, { value: true })!
		expect(value).toBe('2')
		const result = await exportAnnotations(bytes, [{ kind: 'field', id: 'r', name: 'rating', value }], { mode: 'editable' })
		expect(result.leftOut).toEqual([])
		expect((await PDFDocument.load(result.bytes)).getForm().getRadioGroup('rating').getSelected()).toBe('3')
	})

	test('a choice whose options are [export, display] pairs saves the export value PDF.js kept, and shows its text', async () => {
		const bytes = await builtForm()
		const kept: ExportItem[] = [
			{ kind: 'field', id: 'c', name: 'country', value: 'NO' },
			{ kind: 'field', id: 'l', name: 'languages', value: ['nb', 'sv'] }
		]
		const result = await exportAnnotations(bytes, kept, { mode: 'editable' })
		expect(result.leftOut).toEqual([])
		// (What the view reads back: `getFieldObjects` gives a list only its first value.)
		const saved = new Map((await widgetsOf(result.bytes)).map((w) => [w.fieldName, w.fieldValue]))
		expect([saved.get('country'), saved.get('languages')]).toEqual([['NO'], ['nb', 'sv']])
		// Flattened, the drop-down shows the option's text, not its export value.
		const flat = await exportAnnotations(bytes, kept.slice(0, 1), { mode: 'flatten' })
		const words = (await (await (await readWithPdfjs(flat.bytes)).getPage(1)).getTextContent()).items.map((i) => ('str' in i ? i.str.trim() : ''))
		expect(words).toContain('Norway')
		expect(words).not.toContain('NO')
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

describe('an editable text box’s default appearance (/DA)', () => {
	/** The copy's annotations on page 1, as pdf-lib reads them. */
	async function annotationsIn(bytes: Uint8Array) {
		const doc = await PDFDocument.load(bytes)
		const annots = doc.getPages()[0].node.Annots()!
		return { doc, dicts: annots.asArray().map((ref) => doc.context.lookup(ref, PDFDict)) }
	}
	const nameOf = (dict: PDFDict, key: string) => dict.lookupMaybe(PDFName.of(key), PDFName)?.decodeText()
	const box: ExportItem = { kind: 'text', id: 't', page: 1, rect: [100, 500, 300, 560], text: 'Αλφα and plain words', fontSize: 13, color: '#336699' }

	test('names the font the box is drawn in, as the form’s fonts know it, at its size and colour', async () => {
		for (const font of [await liberationSans(), undefined]) {
			const { bytes } = await corpusFile('text')
			const item = font ? box : { ...box, text: 'plain words' }
			const result = await exportAnnotations(bytes, [item], { mode: 'editable', font })
			const { doc, dicts } = await annotationsIn(result.bytes)
			const [freeText] = dicts
			expect(nameOf(freeText, 'Subtype')).toBe('FreeText')
			const da = freeText.lookup(PDFName.of('DA'), PDFString).decodeText()
			const [, name, size, colour] = /^\/(\S+) (\S+) Tf (.+) rg$/.exec(da)!
			expect([Number(size), colour]).toEqual([13, '0.2 0.4 0.6'])
			// The name is the form's (where a viewer looks a /DA font up), and it is the font the appearance draws with.
			const formFonts = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict)
			const named = formFonts.get(PDFName.of(name)) as PDFRef
			const appearance = freeText.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream)
			const drawnWith = appearance.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict)
			expect(drawnWith.values()).toContain(named)
			expect(nameOf(doc.context.lookup(named, PDFDict), 'BaseFont')).toContain(font ? 'LiberationSans' : 'Helvetica')
		}
	})

	test('takes a name no font of the form has already, and keeps the form’s own fonts', async () => {
		const { bytes } = await corpusFile('acroForm')
		const once = await exportAnnotations(bytes, [box], { mode: 'editable', font: await liberationSans() })
		const twice = await exportAnnotations(once.bytes, [{ ...box, id: 'u' }], { mode: 'editable', font: await liberationSans() })
		const { doc, dicts } = await annotationsIn(twice.bytes)
		const formFonts = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict)
		const names = dicts.filter((d) => nameOf(d, 'Subtype') === 'FreeText').map((d) => /^\/(\S+)/.exec(d.lookup(PDFName.of('DA'), PDFString).decodeText())![1])
		expect(names).toHaveLength(2)
		expect(new Set(names).size).toBe(2)
		expect(formFonts.keys().map((k) => k.decodeText())).toEqual(expect.arrayContaining(['Helv', ...names]))
	})

	test('a box drawn as a picture (a script the font lacks), or not drawn, is a stamp: nothing a viewer would set again in a font', async () => {
		const { bytes } = await corpusFile('text')
		for (const pictureText of [async () => png(0, 0, 0), undefined]) {
			const result = await exportAnnotations(bytes, [box], { mode: 'editable', pictureText })
			const { dicts } = await annotationsIn(result.bytes)
			const [stamp] = dicts
			expect(nameOf(stamp, 'Subtype')).toBe('Stamp')
			expect(stamp.has(PDFName.of('DA'))).toBe(false)
			expect(stamp.lookup(PDFName.of('Contents'), PDFHexString).decodeText()).toBe(box.kind === 'text' ? box.text : '')
		}
	})
})

describe('a text box of fixed width whose text needs more room than it has', () => {
	const deps: DrawingItemDeps = { colour: (stored) => (stored.startsWith('#') ? stored : '#202020'), strokeOutline: () => [], plainText: (el) => shown[el.id] ?? el.text ?? '' }
	/** What the boxes show for the `{{…}}` typed in them. */
	const shown: Record<string, string> = {
		value: 'A value of many more words than were typed in the box',
		word: 'an-account-number-of-one-long-word-without-any-spaces',
		script: '漢字'.repeat(20)
	}
	const placed = (id: string, more: object = {}) => ({ id, type: 'text', page: 1, map: 0, x: 100, y: 500, w: 90, h: 16.8, text: '{{it}}', fontSize: 12, fill: '#ffeeaa', ...more }) as unknown as PlacedElement

	/** A box, or a shape's label, in both copies: its place (the annotation's, or its background in the page), and those of its letters and pictures. */
	async function written(el: PlacedElement, pictureText?: ExportOptions['pictureText']) {
		const { bytes } = await corpusFile('text')
		// (A shape's label by itself, and with a background, which says where its box is.)
		const items = (await drawingItems(el, deps)).items.flatMap((item) => (item.kind === 'text' ? [{ ...item, fill: '#ffeeaa' }] : []))
		const options = { font: await liberationSans(), pictureText }
		const inside: { rect: UserRect; background?: UserRect; drawn: UserRect[] }[] = []
		for (const mode of ['editable', 'flatten'] as const) {
			const doc = await PDFDocument.load((await exportAnnotations(bytes, items, { mode, ...options })).bytes)
			const page = doc.getPage(0)
			const drawn: UserRect[] = []
			let background: UserRect | undefined
			const look = (event: ContentEvent) => {
				if (event.kind === 'path') background = event.rectangle
				else if (event.kind === 'glyph' ? !event.blank : event.kind === 'image') drawn.push((event as { box: UserRect }).box)
			}
			if (mode === 'editable') {
				const own = doc.context.lookup(page.node.Annots()!.get(0), PDFDict)
				const appearance = own.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream)
				walkContent(doc, safeDecode(appearance)!, appearance.dict.lookup(PDFName.of('Resources'), PDFDict), identity, look)
				inside.push({ rect: own.lookup(PDFName.of('Rect'), PDFArray).asArray().map((n) => (n as PDFNumber).asNumber()) as UserRect, background, drawn })
			} else {
				const before = new Set<string>()
				walkPage((await PDFDocument.load(bytes)).getPage(0), (event) => 'box' in event && before.add(`${event.box}`))
				walkPage(page, (event) => 'box' in event && !before.has(`${event.box}`) && look(event))
				inside.push({ rect: background!, background, drawn })
			}
		}
		return inside
	}

	for (const id of ['value', 'word']) {
		test(`its box grows down to hold every line, its width and top left kept (${id})`, async () => {
			for (const { rect, background, drawn } of await written(placed(id))) {
				expect([rect[0], rect[2]]).toEqual([100, 190])
				expect(rect[3]).toBeCloseTo(516.8, 3)
				expect(rect[1]).toBeLessThan(500)
				expect(background!.map((n) => +n.toFixed(2))).toEqual(rect.map((n) => +n.toFixed(2)))
				expect(drawn).toHaveLength(shown[id].replaceAll(' ', '').length)
				// (A letter's box here is as tall as its font says, a little over the box for the first line's: no letter is that tall.)
				expect(drawn.filter((letter) => !contains([rect[0], rect[1], rect[2], rect[3] + 1], letter, 0.01))).toEqual([])
			}
		})
	}

	test('drawn as a picture, it is as tall as the picture’s lines', async () => {
		// (Four lines, where one was asked for.)
		const asked: { width: number; height: number; maxHeight?: number }[] = []
		const pictures = await written(placed('script'), async (item) => (asked.push(item), new Uint8Array(encodePng([new Uint8Array(180 * 116 * 4).buffer], 180, 116, 0))))
		for (const { rect, background, drawn } of pictures) {
			for (const box of [rect, background!, ...drawn]) expect(box.map((n) => +n.toFixed(2))).toEqual([100, 458.8, 190, 516.8])
			expect(drawn).toHaveLength(1)
		}
		expect(asked[0].width).toBe(90)
		expect(asked[0].height).toBeCloseTo(16.8, 3)
		// (Forty letters, seven on a line.)
		expect(asked[0].maxHeight).toBeGreaterThan(6 * 12 * 1.2)
	})

	test('a turned one’s top left is where the view has it, before it is turned', async () => {
		const el = placed('value', { angle: 30 })
		const matrix = displayMatrix({ mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 })
		// (The view keeps the top left of the box it draws and gives it the height of its text: `drawings/text-size.ts`.)
		const seen = elementToUser({ ...elementToCanvas(el, { x: 0, y: 0 }, matrix), h: 84 }, { x: 0, y: 0 }, matrix)
		for (const { rect } of await written(el)) {
			expect(rect[0]).toBeCloseTo(seen.x, 3)
			expect(rect[3]).toBeCloseTo(seen.y + seen.h, 3)
			expect(rect[2] - rect[0]).toBeCloseTo(seen.w, 3)
			expect(rect[1]).toBeLessThan(500)
		}
	})

	test('one tall enough for its lines keeps its place exactly', async () => {
		// (As tall as the view makes one of five lines.)
		const [{ rect }] = await written(placed('value', { y: 400, h: 84 }))
		expect(rect).toEqual([100, 400, 190, 484])
		const [{ rect: oneLine }] = await written(placed('short', { text: 'Short' }))
		expect(oneLine).toEqual([100, 500, 190, 516.8])
		// (Nor for the empty lines after its words.)
		const [{ rect: ended }] = await written(placed('short', { text: 'Short\n\n' }))
		expect(ended).toEqual([100, 500, 190, 516.8])
	})

	/** A shape 90 wide, its middle at 530, with a label. */
	const shape = (id: string, more: object = {}) => placed(id, { type: 'rectangle', h: 60, ...more })
	const [middle, centre] = [530, 145]
	const rounded = (box: readonly number[]) => box.map((n) => +n.toFixed(2))

	for (const [id, h] of [['value', 60], ['value', 20], ['word', 60]] as const) {
		test(`a shape’s label grows around the shape’s middle to hold every line (${id}, in ${h})`, async () => {
			const [editable, flat] = await written(shape(id, { h, y: middle - h / 2 }))
			for (const { rect, background, drawn } of [editable, flat]) {
				expect([rect[0], rect[2]]).toEqual([100, 190])
				expect((rect[1] + rect[3]) / 2).toBeCloseTo(middle, 3)
				expect(rect[3] - rect[1]).toBeGreaterThan(4 * 12 * 1.2)
				expect(rounded(background!)).toEqual(rounded(rect))
				expect(drawn).toHaveLength(shown[id].replaceAll(' ', '').length)
				expect(drawn.filter((letter) => !contains([rect[0], rect[1], rect[2], rect[3] + 1], letter, 0.01))).toEqual([])
			}
			expect(rounded(flat.drawn.flat())).toEqual(rounded(editable.drawn.flat()))
		})
	}

	test('each line of a label is aligned as the label is', async () => {
		for (const align of [undefined, 'left', 'right'] as const) {
			for (const { drawn } of await written(shape('value', { align }))) {
				const feet = new Set(drawn.map((letter) => Math.round(letter[1])))
				expect(feet.size).toBe(5)
				for (const foot of feet) {
					const letters = drawn.filter((letter) => Math.round(letter[1]) === foot)
					const [left, right] = [Math.min(...letters.map((box) => box[0])), Math.max(...letters.map((box) => box[2]))]
					if (align === 'left') expect(left).toBeCloseTo(102, 1)
					else if (align === 'right') expect(right).toBeCloseTo(188, 1)
					else expect((left + right) / 2).toBeCloseTo(centre, 1)
				}
			}
		}
	})

	test('a label that fits keeps its place exactly, also in a shape hardly as tall as it', async () => {
		expect((await written(shape('short', { text: 'Short' })))[0].rect).toEqual([100, 522.5, 190, 537.5])
		expect((await written(shape('short', { text: 'Two\nlines\n' })))[0].rect).toEqual([100, 507.5, 190, 552.5])
		expect((await written(shape('short', { text: 'Short', y: 523, h: 14 })))[0].rect).toEqual([100, 523, 190, 537])
	})

	describe('white space the font lacks, and characters nobody sees', () => {
		const odd = 'a\tb\u202fc\u3000d\u2003e\u2028f\vg\u200bh\ufeffi\u00adj\u200dk\u2060l\u200e\u200c\r\nm'
		const plain = 'a b c d e f ghijkl\nm'

		for (const [name, more] of [['a text box', {}], ['one sized to its text', { autoSize: true }], ['a shape’s label', { type: 'rectangle', h: 60 }]] as const) {
			test(`${name} is drawn as with ordinary spaces`, async () => {
				const noPicture = async () => {
					throw new Error('A picture was asked for')
				}
				expect(await written(placed('odd', { text: odd, ...more }), noPicture)).toEqual(await written(placed('odd', { text: plain, ...more })))
			})
		}

		test('an emoji made of a letter is a picture still', async () => {
			const { bytes } = await corpusFile('text')
			const text = (id: string, text: string): ExportItem => ({ kind: 'text', id, page: 1, rect: [100, 500, 300, 520], text, fontSize: 12, color: '#000000' })
			const { unshowable } = await exportAnnotations(bytes, [text('emoji', 'I ♥\ufe0f it'), text('letter', 'I ♥ it')], { mode: 'flatten', font: await liberationSans() })
			expect(unshowable).toEqual(['emoji'])
		})

		test('no letter is one the font lacks, and an annotation says what was typed', async () => {
			const { bytes } = await corpusFile('text')
			const items: ExportItem[] = [
				{ kind: 'text', id: 't', page: 1, rect: [100, 500, 300, 520], text: odd, fontSize: 12, color: '#000000' },
				{ kind: 'comment', id: 'c', page: 1, at: { x: 100, y: 400 }, text: odd, time: '2026-12-12T00:00:00Z', replies: [{ text: odd, time: '2026-12-12T00:00:00Z' }] }
			]
			const flat = await exportAnnotations(bytes, items, { mode: 'flatten', font: await liberationSans() })
			expect(flat.unshowable).toEqual([])
			// (The first glyph of a font is the one for what it lacks.)
			let [letters, missing] = [0, 0]
			walkPage((await PDFDocument.load(flat.bytes)).getPage(0), (event) => {
				if (event.kind !== 'glyph' || !event.font.includes('Liberation')) return
				letters++
				if (event.code === 0) missing++
			})
			expect({ letters, missing }).toEqual({ letters: 3 * (plain.length - 1) + 2, missing: 0 })

			const doc = await PDFDocument.load((await exportAnnotations(bytes, items, { mode: 'editable', font: await liberationSans() })).bytes)
			for (const at of [0, 1]) expect(doc.context.lookup(doc.getPage(0).node.Annots()!.get(at), PDFDict).lookup(PDFName.of('Contents'), PDFHexString).decodeText()).toBe(odd)
		})
	})

	test('a label drawn as a picture is as tall as the picture’s lines, around the shape’s middle', async () => {
		const asked: { height: number; maxHeight?: number; align?: string }[] = []
		const picture = (height: number) => async (item: { height: number; maxHeight?: number }) => (asked.push(item), new Uint8Array(encodePng([new Uint8Array(180 * height * 4).buffer], 180, height, 0)))
		for (const { rect, background, drawn } of await written(shape('script'), picture(116))) {
			for (const box of [rect, background!, ...drawn]) expect(rounded(box)).toEqual([100, 501, 190, 559])
			expect(drawn).toHaveLength(1)
		}
		expect(asked[0]).toMatchObject({ height: 15, align: 'center' })
		expect(asked[0].maxHeight).toBeGreaterThan(6 * 12 * 1.2)
		// (One that fits.)
		for (const { rect, drawn } of await written(shape('script', { text: '漢字' }), picture(30))) for (const box of [rect, ...drawn]) expect(rounded(box)).toEqual([100, 522.5, 190, 537.5])
	})
})

describe('photos', () => {
	/** What a photo with a segment more looks like in a copy: its quarters, row by row, and the file's bytes of it. */
	async function inCopy(bytes: Uint8Array, mode: 'editable' | 'flatten') {
		const blank = await PDFDocument.create()
		blank.addPage([100, 100])
		const copy = (await exportAnnotations(await blank.save(), [{ kind: 'image', id: 'p', page: 1, rect: [20, 30, 80, 70], bytes }], { mode })).bytes
		const { width, data } = await renderer.renderPage(copy, 1, 72)
		const names = { red: [255, 0, 0], green: [0, 200, 0], blue: [0, 0, 255], yellow: [255, 255, 0], white: [255, 255, 255] }
		const at = (x: number, y: number) => {
			const from = (y * width + x) * (data.length / (width * 100))
			return Object.entries(names).find(([, colour]) => colour.every((v, i) => Math.abs(v - data[from + i]) < 30))?.[0]
		}
		const doc = await PDFDocument.load(copy)
		const pictures = doc.context.enumerateIndirectObjects().flatMap(([, object]) => (object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image') ? [object.contents] : []))
		return { seen: [at(24, 34), at(75, 34), at(24, 65), at(75, 65)].join(' '), around: [at(15, 50), at(85, 50), at(50, 25), at(50, 75)].join(' '), pictures }
	}

	test('one that says how it’s turned is seen as the view shows it', async () => {
		// (As a browser draws each.)
		const seen = ['red green blue yellow', 'green red yellow blue', 'yellow blue green red', 'blue yellow red green', 'red blue green yellow', 'blue red yellow green', 'yellow green blue red', 'green yellow red blue']
		for (const mode of ['editable', 'flatten'] as const) {
			for (const [i, expected] of seen.entries()) {
				const { seen, around } = await inCopy(withSegments(quarters, exifSegment(i + 1)), mode)
				expect({ orientation: i + 1, seen, around }).toEqual({ orientation: i + 1, seen: expected, around: 'white white white white' })
				expect(await inCopy(quartersPng(chunk('eXIf', exifData([i + 1]))), mode)).toMatchObject({ seen: expected, around: 'white white white white' })
			}
		}
	})

	test('its picture is in the file as it was, with nothing but the picture', async () => {
		for (const mode of ['editable', 'flatten'] as const) {
			const { pictures } = await inCopy(withSegments(quarters, exifSegment(1), segment(0xfe, 'A comment')), mode)
			expect(pictures.map((bytes) => new Uint8Array(bytes))).toEqual([quarters])
		}
	})

	test('so is one that is cut short, has small pictures in it, or more than one 0xff before a marker', async () => {
		const more = withSegments(quarters, [0xff, 0xff], exifSegment(6), jfifSegment(2, 2), segment(0xe0, 'JFXX\0\x10small'), segment(0xe2, 'MPF\0'), [0xff], segment(0xfe, 'A comment'), [0xff])
		const plain = withSegments(quarters, jfifSegment(0, 0))
		for (const cut of [0, 2]) {
			const { seen, pictures } = await inCopy(more.slice(0, more.length - cut), 'flatten')
			expect(seen).toBe('blue red yellow green')
			expect(pictures.map((bytes) => new Uint8Array(bytes))).toEqual([plain.slice(0, plain.length - cut)])
		}
	})

	test('so is one with bytes between its segments that belong to none', async () => {
		const scan = quarters.findIndex((byte, i) => byte === 0xff && quarters[i + 1] === 0xda)
		const stray = [0x12, 0x34]
		const bytes = withSegments(new Uint8Array([...quarters.slice(0, scan), ...stray, ...segment(0xfe, 'A comment'), ...quarters.slice(scan)]), exifSegment(6), stray)
		for (const mode of ['editable', 'flatten'] as const) {
			const { seen, pictures } = await inCopy(bytes, mode)
			expect(seen).toBe('blue red yellow green')
			expect(pictures.map((picture) => new Uint8Array(picture))).toEqual([quarters])
		}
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

	test('a text box sized to its text is never wrapped: a line per line, its box grown to hold them in the copy’s font', async () => {
		// (Its rect is the editor's measure of "Total cost" in the screen font: tighter than Helvetica's.)
		const tight: ExportItem = { kind: 'text', id: 'auto', page: 1, rect: [100, 500, 180, 524], text: 'Total cost\nand $\\frac{a}{b} + c$', fontSize: 20, color: '#000000', unwrapped: true }
		const { bytes } = await corpusFile('text')
		const result = await exportAnnotations(bytes, [tight, { ...tight, id: 'fixed', rect: [100, 300, 180, 324], unwrapped: undefined }], { mode: 'editable' })
		const doc = await PDFDocument.load(result.bytes)
		const rects = doc.getPages()[0].node.Annots()!.asArray().map((ref) => doc.context.lookup(ref, PDFDict).lookup(PDFName.of('Rect'))!.toString())
		const [auto, fixed] = rects.map((rect) => rect.slice(1, -1).trim().split(/\s+/).map(Number))
		const helvetica = await doc.embedFont('Helvetica')
		const widest = helvetica.widthOfTextAtSize('and $\\frac{a}{b} + c$', 20)
		// Grown right to the widest line and down to its two lines; the top left stays.
		expect(auto[0]).toBe(100)
		expect(auto[3]).toBe(524)
		expect(auto[2]).toBeCloseTo(100 + widest + 4, 1)
		expect(auto[1]).toBeLessThan(524 - 20 * 1.2 - 20)
		// One of fixed width wraps in it, and is grown down only.
		expect([fixed[0], fixed[2], fixed[3]]).toEqual([100, 180, 324])
		expect(fixed[1]).toBeLessThan(324 - 3 * 20 * 1.2)
		// Flattened, the text drawn: the auto box's two lines as written, the fixed one wrapped.
		const flat = await exportAnnotations(bytes, [tight, { ...tight, id: 'fixed', rect: [100, 300, 180, 324], unwrapped: undefined }], { mode: 'flatten' })
		const items = (await (await (await readWithPdfjs(flat.bytes)).getPage(1)).getTextContent()).items.flatMap((i) => ('str' in i && i.str.trim() ? [{ str: i.str, y: i.transform[5] }] : []))
		const linesAt = (top: number) => items.filter((i) => i.y < top && i.y > top - 80).map((i) => i.str)
		expect(linesAt(524)).toEqual(['Total cost', 'and $\\frac{a}{b} + c$'])
		expect(linesAt(324).length).toBeGreaterThan(2)
	})

	test('a text box sized to its text that the font can’t show is pictured unwrapped too: room for every letter of its lines', async () => {
		let asked = { width: 0, height: 0 }
		const greek: ExportItem = { kind: 'text', id: 'g', page: 1, rect: [100, 500, 130, 514], text: 'Αλφα βήτα\nγ', fontSize: 14, color: '#000000', unwrapped: true }
		const { bytes } = await corpusFile('text')
		await exportAnnotations(bytes, [greek], { mode: 'editable', pictureText: async (item) => ((asked = item), png(0, 0, 0)) })
		expect(asked.width).toBeGreaterThanOrEqual(9 * 14)
		expect(asked.height).toBeGreaterThanOrEqual(2 * 14 * 1.2)
	})

	test('text wraps by words to the width', async () => {
		const doc = await PDFDocument.create()
		const font = await doc.embedFont('Helvetica')
		expect(wrapText('one two three four', font, 10, 40)).toEqual(['one two', 'three', 'four'])
		expect(wrapText('a\nb', font, 10, 100)).toEqual(['a', 'b'])
	})
})
