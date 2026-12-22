import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { concatTransformationMatrix, degrees, PDFDocument, PDFName, popGraphicsState, pushGraphicsState, rgb, setTextRenderingMode, StandardFonts, TextRenderingMode, type PDFPage } from '@cantoo/pdf-lib'
import type { Matrix } from '../core/coords'
import * as search from '../core/drawn-past'
import * as text from '../core/letters'
import { saysLook } from '../core/left-out'
import { mappedRect, pieceMatrix, type PieceAnnotation } from '../core/pieces'
import type { Annotation, Companion, UserRect } from '../core/types'
import { buildCopy, type CopyDeps, type CopyInclude } from './copy'
import { drawOutlined, outlined, outlineFont, scanned, speckled } from './drawn-letters-in-tests'
import { testRenderer } from './pdfjs-in-tests'

/*
	SECURITY: what's left beside a moved part of letters it was cut through, marked for redaction on the part. The marks
	are red and the letters black, so any dark pixel at the old place is a piece of a letter somebody can read.
	(`pieces-redaction.test.ts` has the same over many random cases.)
*/

const renderer = testRenderer()
afterAll(() => renderer.close())

const deps: CopyDeps = { colour: (stored) => stored, strokeOutline: () => [], imageBytes: async () => undefined, renderPage: renderer.renderPage, renderArea: renderer.renderArea }
const include: CopyInclude = { highlights: false, ink: false, shapes: false, text: false, comments: false, bookmarks: false, snippets: false, fields: false, covers: false, pieces: true, redactions: true }
const companion = (...annotations: unknown[]): Companion => ({ header: { version: 1, pageMap: 0, remaps: [] }, annotations: annotations as Annotation[], unplaced: [], broken: [] })

/** A part of page 1 moved to page 2, set to show its original too, so what's left at the old place can be seen. */
const piece = (rect: UserRect, extra: Partial<PieceAnnotation> = {}): PieceAnnotation => ({ id: 'p1', type: 'piece', page: 2, map: 0, x: 100, y: 300, w: rect[2] - rect[0], h: rect[3] - rect[1], from: { page: 1, map: 0, rect }, paper: '#ffffff', original: true, ...extra })
const mark = (rect: UserRect, page = 2) => ({ id: `r${page}`, type: 'redaction', page, map: 0, rects: [rect], color: '#ff0000' })
/** The mark over all of a part, where it is now. */
const over = (part: PieceAnnotation) => mark(mappedRect(pieceMatrix(part), part.from.rect))

/** Draws a line of text on a page. */
type Draw = (text: string, x: number, y: number, size?: number) => Promise<void> | void

/** How a page's letters are in the file. */
const kinds = ['a picture', 'shapes', 'a picture with its text recognised'] as const
type Kind = (typeof kinds)[number]

/** What a page turned by its `/Rotate` is drawn with to be read upright: its content on its side. */
const onItsSide: Record<number, Matrix> = { 0: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, 90: { a: 0, b: 1, c: -1, d: 0, e: 750, f: 0 }, 270: { a: 0, b: -1, c: 1, d: 0, e: -100, f: 700 } }

/** Two pages, the first drawn with letters of a kind; turned, with its letters on their side. */
async function pages(kind: Kind | 'text', draw: (line: Draw, page: PDFPage) => Promise<unknown> | void, turn = 0): Promise<Uint8Array> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	const font = await doc.embedFont(StandardFonts.Helvetica)
	const [page] = [doc.addPage([612, 792]), doc.addPage([612, 792])]
	page.setRotation(degrees(turn))
	const { a, b, c, d, e, f } = onItsSide[turn]
	page.node.addContentStream(doc.context.register(doc.context.flateStream(`${[a, b, c, d, e, f].join(' ')} cm`)))
	const lines: Parameters<Draw>[] = []
	await draw(async (text, x, y, size = 14) => {
		lines.push([text, x, y, size])
		if (kind === 'shapes') await drawOutlined(page, text, { x, y, size })
		else page.drawText(text, { x, y, size, font })
	}, page)
	const bytes = await doc.save()
	if (!kind.startsWith('a picture')) return bytes

	const scan = await scanned(bytes, 1, renderer.renderPage)
	if (kind === 'a picture') return scan
	// (Recognised: near where the letters are, never quite there.)
	const read = await PDFDocument.load(scan)
	const recognised = await read.embedFont(StandardFonts.Helvetica)
	read.getPage(0).pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, e, f), setTextRenderingMode(TextRenderingMode.Invisible))
	for (const [text, x, y, size] of lines) read.getPage(0).drawText(text, { x: x + 0.7, y: y - 1.5, size: size! * 0.94, font: recognised })
	read.getPage(0).pushOperators(popGraphicsState())
	return read.save()
}

/** The darkest any pixel's red is in an area: 0 where a letter is, 255 on paper and in the red boxes. */
async function darkest(bytes: Uint8Array, rect: UserRect, page = 1): Promise<number> {
	const { data } = await renderer.renderArea(bytes, page, rect)
	let least = 255
	for (let i = 0; i < data.length; i += 4) least = Math.min(least, data[i])
	return least
}

/** The redacted copy, its check passed, and the notes that say something was cut there. */
async function redacted(bytes: Uint8Array, ...annotations: unknown[]): Promise<{ copy: Uint8Array; look: string[] }> {
	const { bytes: copy, notes, redactionReport } = await buildCopy(bytes, companion(...annotations), { include, mode: 'editable', outside: 'grow', covers: 'paint' }, deps)
	expect(redactionReport?.check.passed).toBe(true)
	expect(redactionReport?.finishProblems).toEqual([])
	return { copy: copy!, look: notes.filter(saysCut) }
}

/** Whether a note says a page has to be looked at because something was cut there, not only that a part was moved from it. */
const saysCut = (note: string) => saysLook(note) && note.includes('was cut through something')

test('a page is always named where something was marked on a part moved from it, though nothing is seen to be cut there', async () => {
	const bytes = await pages('text', threeLines)
	const part = piece(line)
	const notesOf = async (...annotations: unknown[]) => (await buildCopy(bytes, companion(...annotations), { include, mode: 'editable', outside: 'grow', covers: 'paint' }, deps)).notes.filter(saysLook)
	expect(await notesOf(part, over(part))).toEqual([expect.stringContaining('Look at page 1 of the copy: you marked something on a part you moved from it')])
	// A second part, from right below what's marked, is on page 3: what was marked may go on there.
	const under = piece([70, 640, 300, 663], { id: 'p2', page: 3, x: 50, y: 50 })
	expect(await notesOf(part, under, over(part))).toEqual([expect.stringContaining('Look at page 1 of the copy'), expect.stringContaining('Look at page 3 of the copy: it shows a moved part taken from right beside something you marked')])
	// One from further away isn't named.
	expect(await notesOf(part, piece([70, 400, 300, 420], { id: 'p2', page: 3, x: 50, y: 50 }), over(part))).toHaveLength(1)
	// Marked on a page with no part moved from it, there's nothing to look at.
	expect(await notesOf(over(part))).toEqual([])
}, 60_000)

/** What the copy says when page 1 has to be looked at. */
const named = [expect.stringContaining('Look at page 1 of the copy')]

const secret = 'Account number 1234-5678-9012'
/** Where that line is, at (72, 669) in 14 points, and those above and below it. */
const line: UserRect = [70, 664, 300, 682]
const above: UserRect = [70, 690, 300, 706]
const below: UserRect = [70, 640, 300, 656]
const threeLines = async (draw: Draw) => {
	await draw('The line above this', 72, 693)
	await draw(secret, 72, 669)
	await draw('The line below this', 72, 645)
}

describe.each([...kinds])('letters that are %s', (kind) => {
	// (3 points too low; too high; too far in at the sides, through the A and the last 2.)
	test.each([
		['tops', [70, 666, 300, 675.5]],
		['bottoms', [70, 671.5, 300, 684]],
		['sides', [74.5, 664, 277, 684]],
		['corners', [74.5, 664, 277, 675.5]]
	] as [string, UserRect][])('a part cut through their %s leaves nothing of the marked ones, and the lines beside them as they were', async (_, from) => {
		const bytes = await pages(kind, threeLines)
		const part = piece(from)
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(await darkest(bytes, line)).toBeLessThan(60)
		expect(await darkest(copy, line)).toBeGreaterThan(200)
		for (const other of [above, below]) expect(await darkest(copy, other)).toBeLessThan(60)
		expect(look).toEqual(named)
	}, 60_000)

	test.each([90, 270])('on a page turned by %i, its letters lying on their side: nothing is left either', async (turn) => {
		const bytes = await pages(kind, threeLines, turn)
		const at = (rect: UserRect) => mappedRect(onItsSide[turn], rect)
		const part = piece(at([70, 666, 300, 675.5]), { y: 100 })
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(await darkest(bytes, at(line))).toBeLessThan(60)
		expect(await darkest(copy, at(line))).toBeGreaterThan(200)
		for (const other of [above, below]) expect(await darkest(copy, at(other))).toBeLessThan(60)
		expect(look).toEqual(named)
	}, 60_000)
})

test('a scan as scanners make them, a little askew and its paper speckled: nothing is left, and the lines beside it stay', async () => {
	const lean = Math.sin((0.5 * Math.PI) / 180)
	const straight = await pages('text', async (draw, page) => {
		page.node.addContentStream(page.doc.context.register(page.doc.context.flateStream(`1 ${lean} ${-lean} 1 12 0 cm`)))
		// (Lines as close as a letter's: 14 points apart, in 12.)
		await draw('The line above this one, by the jug', 72, 683, 12)
		await draw('Account number 1234-5678-9012, paid on time', 72, 669, 12)
		await draw('The line below this one', 72, 655, 12)
	})
	const bytes = await scanned(straight, 1, speckled(renderer.renderPage))
	// Over the figures only, across the middle of them.
	const part = piece([150, 667, 250, 674], { paper: '#ebebeb' })
	const { copy, look } = await redacted(bytes, part, over(part))
	const figures: UserRect = [158, 671, 238, 679]
	expect(await darkest(bytes, figures)).toBeLessThan(60)
	expect(await darkest(copy, figures)).toBeGreaterThan(180)
	expect(await darkest(copy, [170, 686, 230, 692])).toBeLessThan(60)
	expect(await darkest(copy, [160, 657, 190, 664])).toBeLessThan(60)
	expect(look).toEqual(named)
}, 60_000)

describe('what isn’t the marked words’', () => {
	/** How much of the ink in an area of page 1 a copy still has. (Its page is a picture of the page: never the same to a pixel.) */
	const kept = async (copy: Uint8Array, original: Uint8Array, rect: UserRect) => {
		const [now, was] = [await renderer.renderArea(copy, 1, rect), await renderer.renderArea(original, 1, rect)]
		const isInk = ({ data }: typeof now, i: number) => data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60
		let [ink, left] = [0, 0]
		for (let i = 0; i < was.data.length; i += 4) {
			if (!isInk(was, i)) continue
			ink++
			if (isInk(now, i)) left++
		}
		expect(ink).toBeGreaterThan(50)
		return left / ink
	}

	test.each([...kinds])('letters that are %s, cut nowhere: nothing but the part is removed', async (kind) => {
		const bytes = await pages(kind, threeLines)
		const part = piece([70, 664, 300, 684])
		const { copy, look } = await redacted(bytes, part, over(part))
		// (A red box is one where the marks are, and only there.)
		expect(await darkest(copy, [60, 684.6, 300, 690])).toBe(255)
		expect((await renderer.renderArea(copy, 1, [60, 685, 300, 690])).data.every((value) => value === 255)).toBe(true)
		expect((await renderer.renderArea(copy, 1, [60, 657, 300, 663])).data.every((value) => value === 255)).toBe(true)
		expect(look).toEqual([])
	}, 60_000)

	test.each([...kinds])('letters that are %s, a sliver of the lines above and below in the part, as a hand draws it: those lines stay', async (kind) => {
		const bytes = await pages(kind, threeLines)
		const part = piece([70, 653.7, 300, 694.3])
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(await darkest(copy, line)).toBeGreaterThan(200)
		expect(await kept(copy, bytes, [72, 695.5, 200, 704])).toBeGreaterThan(0.8)
		expect(await kept(copy, bytes, [72, 644, 200, 652.5])).toBeGreaterThan(0.8)
		// (That it isn't the marked words' is a guess.)
		expect(look).toEqual(named)
	}, 60_000)

	test.each([10, 12, 14])('a scan in %i points, the part’s edge right on the line above, its tails in the part: nearly all of that line stays, and the page is named', async (size) => {
		const bytes = await pages('a picture', async (draw) => {
			await draw('The invoice was paid in full on the first of July', 72, 700, size)
			await draw('Account number 1234-5678-9012, paid on time', 72, 700 - size * 1.2, size)
		})
		const part = piece([70, 700 - size * 1.5, 420, 700])
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(await darkest(copy, [72, 700 - size * 1.45, 400, 699.5])).toBeGreaterThan(200)
		expect(await kept(copy, bytes, [72, 700.5, 400, 700 + size])).toBeGreaterThan(0.8)
		expect(look).toEqual(named)
	}, 60_000)

	/** How many pixels of some areas of page 1 are red, as the marks are. */
	const reds = async (copy: Uint8Array, areas: UserRect[]) => {
		let count = 0
		for (const area of areas) {
			const { data } = await renderer.renderArea(copy, 1, area)
			for (let i = 0; i < data.length; i += 4) if (data[i] > 180 && data[i + 1] < 80 && data[i + 2] < 80) count++
		}
		return count
	}

	test.each([
		['a picture', 'shaded'],
		['a picture', 'plain'],
		['shapes', 'shaded'],
		['text', 'shaded']
	] as const)('letters that are %s, in a table with %s rows: its lines and rows stay, those crossing the part too, and nobody has to look', async (kind, rows) => {
		const bytes = await pages(kind, async (draw, page) => {
			if (rows === 'shaded') {
				page.drawRectangle({ x: 60, y: 684, width: 300, height: 24, color: rgb(0.8, 0.85, 0.95) })
				page.drawRectangle({ x: 60, y: 636, width: 300, height: 24, color: rgb(0.1, 0.2, 0.5) })
			}
			for (const x of [60, 200, 360]) page.drawLine({ start: { x, y: 560 }, end: { x, y: 760 }, thickness: 0.8 })
			for (const y of [636, 660, 684, 708]) page.drawLine({ start: { x: 60, y }, end: { x: 360, y }, thickness: 0.8 })
			await threeLines(draw)
		})
		// Cut just past the lines above and below its row, into the shaded ones: a strip of each crosses the part's sides.
		const part = piece([67, 658, 345, 686])
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(look).toEqual([])
		for (const other of [above, below]) expect(await kept(copy, bytes, other)).toBeGreaterThan(0.8)
		expect(await reds(copy, [[50, 640, 66.3, 700], [345.7, 640, 370, 700]])).toBe(0)

		// Over all of a shaded row, which goes on past both sides of it.
		const row = piece([67, 681, 345, 711])
		const shaded = await redacted(bytes, row, over(row))
		expect(shaded.look).toEqual([])
		expect(await reds(shaded.copy, [[50, 670, 66.3, 720], [345.7, 670, 370, 720], [50, 712, 370, 720]])).toBe(0)
	}, 60_000)

	test.each(['a picture', 'shapes'] as const)('letters that are %s, white in a band of colour that the part takes a piece of: they’re cut through and go whole', async (kind) => {
		const bytes = await pages(kind, async (draw, page) => {
			page.drawRectangle({ x: 60, y: 600, width: 400, height: 60, color: rgb(0.1, 0.2, 0.5) })
			await draw(secret, 72, 669)
			page.node.addContentStream(page.doc.context.register(page.doc.context.flateStream('1 g')))
			await drawOutlined(page, '1234', { x: 90, y: 643, size: 14 })
		})
		// Its edge goes through the white figures, few in a wide band.
		const part = piece([70, 647, 455, 684])
		const { copy, look } = await redacted(bytes, part, over(part))
		// (White is the only green there is: the band is blue, the marks are red.)
		const green = async (file: Uint8Array) => (await renderer.renderArea(file, 1, [91, 643.5, 121, 646.5])).data.filter((value, i) => i % 4 === 1 && value > 150).length
		expect(await green(bytes)).toBeGreaterThan(20)
		expect(await green(copy)).toBe(0)
		expect(look).toEqual(named)
	}, 60_000)

	test('letters that are text, cut nowhere, in a table: nothing but the part is removed, and nobody has to look', async () => {
		const bytes = await pages('text', async (draw, page) => {
			page.drawRectangle({ x: 60, y: 684, width: 300, height: 24, color: rgb(0.8, 0.85, 0.95) })
			for (const x of [60, 200, 360]) page.drawLine({ start: { x, y: 560 }, end: { x, y: 760 }, thickness: 0.8 })
			for (const y of [636, 660, 684, 708]) page.drawLine({ start: { x: 60, y }, end: { x: 360, y }, thickness: 0.8 })
			await threeLines(draw)
		})
		const part = piece([62, 658, 358, 686])
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(look).toEqual([])
		expect(await darkest(copy, line)).toBeGreaterThan(200)
		for (const other of [above, below]) expect(await kept(copy, bytes, other)).toBeGreaterThan(0.8)
	}, 60_000)

	test('letters that are text, set too tightly for a gap between their lines: only the cut ones go', async () => {
		const bytes = await pages('text', async (draw) => {
			await draw('gypsum, by the jug', 72, 680)
			await draw(secret, 72, 669)
			await draw('THE LINE BELOW', 72, 657)
		})
		const part = piece([70, 667.5, 300, 676])
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(look).toEqual(named)
		// (The type of the cut line reaches up to 683, over the feet of the line above.)
		expect(await kept(copy, bytes, [72, 684, 300, 692])).toBeGreaterThan(0.8)
		expect(await kept(copy, bytes, [72, 656, 300, 665])).toBeGreaterThan(0.8)
	}, 60_000)
})

describe('letters that are text, cut anywhere: gone whole, and the page is named', () => {
	const figures = '1234-5678-9012'
	/** A line of figures on page 1, and as much of a part's old place on it as their ink fills, up from their line. */
	const cut = async (size: number, [bottom, top]: [number, number], { drag = (rect: UserRect) => rect, others = [] as UserRect[], sides = [0, 0] as [number, number] } = {}) => {
		const bytes = await pages('text', (draw) => draw(figures, 72, 400, size))
		// (0.556 of the size is a figure's width, 0.333 the dash's.)
		const width = (12 * 0.556 + 2 * 0.333) * size
		const part = piece([72 + sides[0] - (sides[0] ? 0 : 5), 400 + bottom, 72 + width - sides[1] + (sides[1] ? 0 : 5), 400 + top], { y: 100 })
		const more = others.map((rect, i) => piece(rect, { id: `o${i}`, y: 200 + i * 60 }))
		const { copy, look } = await redacted(bytes, part, ...more, mark(mappedRect(pieceMatrix(part), drag(part.from.rect))))
		const ink: UserRect = [72, 400, 72 + width, 400 + 0.72 * size]
		expect(await darkest(bytes, ink)).toBeLessThan(60)
		return { copy, look, part, ink, more }
	}

	test.each([4.3, 4.5, 5, 6])('at %d points above their line, in 14, the part having what’s over that', async (up) => {
		const { copy, look, ink, part } = await cut(14, [up, 15])
		expect(await darkest(copy, ink)).toBeGreaterThan(200)
		expect(await darkest(copy, mappedRect(pieceMatrix(part), part.from.rect), 2)).toBeGreaterThan(200)
		expect(look).toEqual(named)
	}, 60_000)

	test.each([5, 8, 12, 20, 30].flatMap((size) => [0.35, 0.45, 0.55].map((share) => [size, share] as const)))('in %d points, the upper %d of them in the part, or the lower', async (size, share) => {
		for (const [bottom, top] of [[0.72 * size * (1 - share), size * 1.1], [-size * 0.3, 0.72 * size * share]] as [number, number][]) {
			const { copy, look, ink } = await cut(size, [bottom, top])
			expect(await darkest(copy, ink)).toBeGreaterThan(200)
			expect(look).toEqual(named)
		}
	}, 120_000)

	test('three quarters of them in the part, the drag 2.5 points short of its edge: from both places', async () => {
		const { copy, look, ink, part } = await cut(14, [2.5, 16], { drag: ([l, b, r, t]) => [l, b + 2.5, r, t] })
		expect(await darkest(copy, ink)).toBeGreaterThan(200)
		expect(await darkest(copy, mappedRect(pieceMatrix(part), part.from.rect), 2)).toBeGreaterThan(200)
		expect(look).toEqual(named)
	}, 60_000)

	test('two parts that touch, only the upper one marked: from the lower one as well', async () => {
		const { copy, look, ink, more } = await cut(14, [5, 16], { others: [[60, 390, 200, 405]] })
		expect(await darkest(copy, ink)).toBeGreaterThan(200)
		expect(await darkest(copy, mappedRect(pieceMatrix(more[0]), more[0].from.rect), 2)).toBeGreaterThan(200)
		expect(look).toEqual(named)
	}, 60_000)

	test.each([[0, 4.8], [4.8, 0]] as [number, number][])('at the side of the first or the last, 3 of its 7.8 points in the part (%d, %d)', async (left, right) => {
		const { copy, look, ink } = await cut(14, [-3, 15], { sides: [left, right] })
		expect(await darkest(copy, ink)).toBeGreaterThan(200)
		expect(look).toEqual(named)
	}, 60_000)

	test('a sliver of them in the part: they may be another line’s, so they stay, and the page is named', async () => {
		const { copy, look, ink } = await cut(14, [8.2, 20])
		expect(await darkest(copy, ink)).toBeLessThan(60)
		expect(look).toEqual(named)
	}, 60_000)
})

describe('what’s drawn over text', () => {
	/** A form's line: typed underscores or dots, and figures over them in 18 points, as shapes, filled with a shading, as a picture of them, or as a block seen through their shapes. */
	const form = (typed: string, figures: 'shapes' | 'a shading' | 'a picture' | 'a clip' | 'a soft mask') =>
		pages('text', async (draw, page) => {
			await draw(`Account no.: ${typed}`, 72, 672, 12)
			await draw('Signed in Aarhus', 72, 640, 12)
			if (figures === 'shapes') return drawOutlined(page, '1234 5678 9012', { x: 150, y: 673, size: 18 })
			if (figures === 'a shading') {
				const { context } = page.doc
				page.node.normalizedEntries().Resources.set(PDFName.of('Shading'), context.obj({ Dark: { ShadingType: 2, ColorSpace: 'DeviceGray', Coords: [150, 0, 290, 0], Extend: [true, true], Function: { FunctionType: 2, Domain: [0, 1], C0: [0], C1: [0.15], N: 1 } } }))
				const outlines = outlined(await outlineFont(), '1234 5678 9012', 150, 673, 18).replaceAll(' f', '')
				return page.node.addContentStream(context.register(context.flateStream(`q ${outlines} W n /Dark sh Q`)))
			}
			if (figures === 'a clip' || figures === 'a soft mask') {
				const { context } = page.doc
				const outlines = outlined(await outlineFont(), '1234 5678 9012', 150, 673, 18)
				const group = context.register(context.flateStream(`1 g ${outlines}`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Group: { S: 'Transparency', CS: 'DeviceGray' } }))
				page.node.normalizedEntries().Resources.set(PDFName.of('ExtGState'), context.obj({ Masked: { SMask: { S: 'Luminosity', G: group } } }))
				const seenThrough = figures === 'a clip' ? `${outlines.replaceAll(' f', '')} W n` : '/Masked gs'
				return page.node.addContentStream(context.register(context.flateStream(`q ${seenThrough} 0 g 140 665 200 30 re f Q`)))
			}
			const inks = await PDFDocument.create()
			await drawOutlined(inks.addPage([140, 20]), '1234 5678 9012', { x: 1, y: 3, size: 18 })
			const picture = await scanned(await inks.save(), 1, renderer.renderPage)
			const [drawn] = await page.doc.embedPdf(picture)
			page.drawPage(drawn, { x: 149, y: 670 })
		})
	const underscores = '_'.repeat(24)
	const dots = '.'.repeat(48)

	test.each([
		['underscores', underscores, 'shapes', 9],
		['underscores', underscores, 'a picture', 9],
		['underscores', underscores, 'a shading', 9],
		['underscores', underscores, 'a clip', 9],
		['underscores', underscores, 'a soft mask', 9],
		['dots', dots, 'shapes', 7],
		['dots', dots, 'a picture', 7]
	] as const)('figures over typed %s (%#): what a part was cut through of them goes', async (_, typed, figures, up) => {
		const bytes = await form(typed, figures)
		// Cut through the figures, above the middle of what's typed: that isn't the part's.
		const part = piece([140, 669 + up, 330, 690])
		const { copy, look } = await redacted(bytes, part, over(part))
		const figure: UserRect = [150, 673.5, 280, 688]
		expect(await darkest(bytes, figure)).toBeLessThan(60)
		expect(await darkest(copy, figure)).toBeGreaterThan(200)
		expect(await darkest(copy, [72, 672, 130, 681])).toBeLessThan(60)
		expect(await darkest(copy, [72, 640, 160, 649])).toBeLessThan(60)
		expect(look).toEqual(named)
	}, 60_000)

	test('text in a font the PDF doesn’t have, so nobody knows how far its letters reach: it’s looked for as well', async () => {
		const bytes = await pages('text', async (draw, page) => {
			await draw('The line above this', 72, 700)
			page.node.addContentStream(page.doc.context.register(page.doc.context.flateStream('BT /Nowhere 14 Tf 72 669 Td (1234 5678 9012) Tj ET')))
		})
		const part = piece([70, 662, 300, 674])
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(await darkest(bytes, [70, 675, 200, 682])).toBeLessThan(60)
		expect(await darkest(copy, [70, 662, 200, 684])).toBeGreaterThan(200)
		expect(look).toEqual(named)
	}, 60_000)

	test.each([0, 1, 4])('a bar code drawn as rectangles, the part’s top %d points over it and its lower edge through it: its bars are cut, and that’s said', async (over_) => {
		const bytes = await pages('text', async (draw, page) => {
			await draw('Parcel 12', 72, 700, 12)
			// (60 points high, its bars 0.7 or 1.4 wide.)
			for (let x = 100, i = 0; i < 60; i++) {
				const width = (i * 7) % 3 ? 0.7 : 1.4
				page.drawRectangle({ x, y: 500, width, height: 60, color: rgb(0, 0, 0) })
				x += width + ((i * 5) % 3 ? 0.7 : 1.4)
			}
		})
		const part = piece([90, 524, 260, 560 + over_])
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(await darkest(bytes, [100, 501, 200, 523])).toBeLessThan(60)
		expect(await darkest(copy, [100, 501, 200, 523])).toBeGreaterThan(200)
		expect(look).toEqual(named)
	}, 60_000)

	test('a signature running up through the line above: as much of it goes as of a photo, and the copy has to be looked at', async () => {
		const bytes = await pages('text', async (draw, page) => {
			await draw('The line above this one, signed by the client herself', 72, 693, 12)
			page.node.addContentStream(page.doc.context.register(page.doc.context.flateStream('1.2 w 150 662 m 155 700 165 735 170 730 c 176 724 160 690 168 676 c 175 664 185 720 196 712 c 205 705 190 670 214 668 c S')))
		})
		const part = piece([140, 655, 300, 685])
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(look).toEqual(named)
		// (Its strokes stand between 150 and 200 there; the words beside it stay.)
		expect(await darkest(bytes, [150, 686, 200, 691])).toBeLessThan(120)
		expect(await darkest(copy, [150, 684, 200, 708])).toBeGreaterThan(200)
		expect(await darkest(copy, [72, 690, 136, 702])).toBeLessThan(60)
		expect(await darkest(copy, [260, 690, 340, 702])).toBeLessThan(60)
	}, 60_000)
})

describe('what can’t be told is said', () => {
	test.each([3.2, 5])('a mark that stops %d points short of the part’s edge, on letters that go on through that', async (short) => {
		const bytes = await pages('shapes', (draw) => draw(secret, 72, 669, 14))
		const part = piece([70, 671.5, 300, 690])
		const [l, b, r, t] = part.from.rect
		const { copy, look } = await redacted(bytes, part, mark(mappedRect(pieceMatrix(part), [l, b + short, r, t])))
		expect(await darkest(copy, [72, 669, 260, 671])).toBeLessThan(60)
		expect(look).toEqual(named)
	}, 60_000)

	test.each([...kinds, 'text'] as const)('letters that are %s: however wrong the search is about where they end, the page is named', async (kind) => {
		const bytes = await pages(kind, threeLines)
		const part = piece([70, 666, 300, 675.5])
		// (It finds nothing at all, nor any letter of the text: a page nobody thought of.)
		using drawn = spyOn(search, 'drawnPast').mockImplementation((_pixels, _words, _parts, marks, _isPlain, more = []) => ({ past: [...marks, ...more].map(() => []), unsure: false }))
		using letters = spyOn(text, 'lettersCut').mockImplementation((_letters, _parts, marks) => marks.map(() => []))
		const { copy, look } = await redacted(bytes, part, over(part))
		expect([drawn.mock.calls.length, letters.mock.calls.length]).toEqual([1, 1])
		expect(await darkest(copy, line)).toBeLessThan(60)
		expect(look).toEqual(named)
	}, 60_000)

	test('a part cut from a photo: a line’s height beside it goes, no more, and the copy has to be looked at', async () => {
		const bytes = await pages('a picture', (_, page) => {
			for (let i = 0; i < 2400; i++) page.drawRectangle({ x: 60 + (i % 60) * 5, y: 500 + Math.floor(i / 60) * 5, width: 5, height: 5, color: rgb(((i * 37) % 97) / 97, ((i * 61) % 89) / 89, ((i * 17) % 83) / 83) })
		})
		const part = piece([100, 580, 300, 620])
		const { copy, look } = await redacted(bytes, part, over(part))
		expect(look).toEqual(named)
		const red = async (rect: UserRect) => (await renderer.renderArea(copy, 1, rect)).data.every((value, i) => value === (i % 4 === 0 || i % 4 === 3 ? 255 : 0))
		expect(await red([77, 557, 323, 643])).toBe(true)
		expect(await red([60, 646, 360, 660])).toBe(false)
		expect(await darkest(copy, [60, 646, 360, 660])).toBeLessThan(60)
	}, 60_000)

	test('without a copy, as its check failed, there’s no page of it to look at', async () => {
		const bytes = await pages('a picture', threeLines)
		const part = piece([70, 666, 300, 675.5])
		const { bytes: copy, notes } = await buildCopy(bytes, companion(part, over(part)), { include, mode: 'editable', outside: 'grow', covers: 'paint' }, { ...deps, engine: async (stripped) => stripped })
		expect(copy).toBeUndefined()
		expect(notes).toEqual([expect.stringContaining('no copy was written')])
	}, 60_000)
})
