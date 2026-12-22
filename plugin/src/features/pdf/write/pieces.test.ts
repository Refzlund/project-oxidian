import { afterAll, describe, expect, test } from 'bun:test'
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, rgb, StandardFonts, type PDFPage, type PDFRef } from '@cantoo/pdf-lib'
import { encode as encodePng } from '@cantoo/pdf-lib/upng'
import fontkit from '@cantoo/fontkit'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mappedRect, pieceMatrix, type PieceAnnotation } from '../core/pieces'
import type { Annotation, Companion, UserRect } from '../core/types'
import { corpusFile } from '../testing/corpus'
import { buildCopy, type CopyDeps, type CopyInclude, type CopyOptions } from './copy'
import { allShownText, allStrings, imagesIn } from './file-contents-in-tests'
import { pageText, pixelsWithAnnotations, readWithPdfjs, testRenderer } from './pdfjs-in-tests'
import { decodeStream, latin1 } from './streams'

/*
	Parts of pages moved elsewhere, written into a copy and read back with PDF.js: their words where they are now and
	no others, their pixels over what they were dropped on, their originals covered, and nothing redacted coming out
	through one.
*/

const renderer = testRenderer()
afterAll(() => renderer.close())

const deps: CopyDeps = { colour: (stored) => stored, strokeOutline: () => [], imageBytes: async () => undefined, renderPage: renderer.renderPage, renderArea: renderer.renderArea }
const nothing: CopyInclude = { highlights: false, ink: false, shapes: false, text: false, comments: false, bookmarks: false, snippets: false, fields: false, covers: false, pieces: false, redactions: false }
const options = (include: Partial<CopyInclude>, rest: Partial<CopyOptions> = {}): CopyOptions => ({ include: { ...nothing, ...include }, mode: 'editable', outside: 'grow', covers: 'paint', ...rest })
const companion = (...annotations: unknown[]): Companion => ({ header: { version: 1, pageMap: 0, remaps: [] }, annotations: annotations as Annotation[], unplaced: [], broken: [] })

/** A part of page 1 moved to (x, y), its bottom left corner. */
const piece = (rect: UserRect, x: number, y: number, extra: Partial<PieceAnnotation> = {}): PieceAnnotation => ({ id: 'p1', type: 'piece', page: 1, map: 0, x, y, w: rect[2] - rect[0], h: rect[3] - rect[1], from: { page: 1, map: 0, rect }, paper: '#ffffff', ...extra })

/** A one-page PDF (612 × 792) drawn by hand. */
async function pdf(draw: (page: PDFPage, doc: PDFDocument) => Promise<void> | void): Promise<Uint8Array> {
	const doc = await PDFDocument.create({ updateMetadata: false })
	await draw(doc.addPage([612, 792]), doc)
	return doc.save()
}

/** What page `page` says and where: PDF.js's runs with words, their origin rounded. */
async function runsOf(bytes: Uint8Array, page = 1): Promise<[string, number, number][]> {
	const file = await readWithPdfjs(bytes)
	const content = await (await file.getPage(page)).getTextContent()
	await file.destroy()
	return content.items.flatMap((item) => ('str' in item && item.str.trim() ? [[item.str, Math.round(item.transform[4]), Math.round(item.transform[5])] as [string, number, number]] : []))
}

/** The mean colour of an area of page 1 as rendered. */
async function colourOf(bytes: Uint8Array, rect: UserRect, page = 1): Promise<number[]> {
	const { data } = await renderer.renderArea(bytes, page, rect)
	const sum = [0, 0, 0]
	for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c]
	return sum.map((s) => Math.round(s / (data.length / 4)))
}

/** The area where a line of 12 pt text at (72, y) is. */
const lineAt = (y: number, width = 220): UserRect => [70, y - 5, 72 + width, y + 13]

describe('a part’s words', () => {
	test('are where it is now, once, and no other word of its page is there twice; the original is covered', async () => {
		const { bytes } = await corpusFile('text')
		const { bytes: copy, notes } = await buildCopy(bytes, companion(piece(lineAt(670), 270, 295)), options({ pieces: true }), deps)
		expect(notes).toEqual([])
		expect((await runsOf(copy!)).sort()).toEqual(
			[
				['Quarterly report', 72, 700],
				// (Painted over: still in the file, as under a cleared area.)
				['Account number 1234-5678-9012', 72, 670],
				['Contact: Jane Doe, jane@example.com', 72, 640],
				['Account number 1234-5678-9012', 272, 300]
			].sort() as [string, number, number][]
		)
		expect(await colourOf(copy!, lineAt(670))).toEqual([255, 255, 255])
		const [now] = await colourOf(copy!, [272, 296, 440, 310])
		const [was] = await colourOf(bytes, [72, 666, 240, 680])
		expect(Math.abs(now - was)).toBeLessThan(3)
	})

	test('on another page, half the size and turned', async () => {
		const { bytes } = await corpusFile('text')
		const [l, b, r, t] = lineAt(700, 100)
		const { bytes: copy } = await buildCopy(bytes, companion(piece([l, b, r, t], 300, 300, { page: 3, w: (r - l) / 2, h: (t - b) / 2, angle: 90 })), options({ pieces: true }, { mode: 'flatten' }), deps)
		const file = await readWithPdfjs(copy!)
		const items = (await (await file.getPage(3)).getTextContent()).items.filter((item) => 'str' in item && item.str === 'Quarterly report') as { transform: number[] }[]
		await file.destroy()
		// (A quarter turn clockwise: it reads down the page, at half its 12 points.)
		expect(items.map(({ transform }) => transform.slice(0, 4).map(Math.round))).toEqual([[0, -6, 6, 0]])
		expect(await pageText(copy!, 2)).toBe(await pageText(bytes, 2))
	})

	test('the original set to show too stays', async () => {
		const { bytes } = await corpusFile('text')
		const { bytes: copy } = await buildCopy(bytes, companion(piece(lineAt(670), 270, 295, { original: true })), options({ pieces: true }), deps)
		expect(await colourOf(copy!, lineAt(670))).toEqual(await colourOf(bytes, lineAt(670)))
	})

	test('a part taken out of the middle of a line has only its own letters, exactly where they were in it', async () => {
		const doc = await pdf(async (page, d) => {
			const font = await d.embedFont(StandardFonts.Helvetica)
			// (Every text operator, spacing, and a word split by a TJ number, which PDF.js reads a space into.)
			const name = page.node.newFontDictionary('F', font.ref).decodeText()
			page.node.addContentStream(d.context.register(d.context.stream(`BT /${name} 12 Tf 1 Tw 0.5 Tc 72 700 Td (one two three) Tj 16 TL (four five six) ' 2 1 (seven eight nine) " T* [(ten ele) -40 (ven twelve)] TJ ET`)))
		})
		const words = async (rect: UserRect) => (await runsOf((await buildCopy(doc, companion(piece(rect, rect[0], rect[1] - 300, { original: true })), options({ pieces: true }), deps)).bytes!)).filter(([, , y]) => y < 500)
		const near = (found: [string, number, number][], [text, x, y]: [string, number, number]) => {
			expect(found.map(([str]) => str).join('').replace(' ', '')).toBe(text)
			expect(Math.abs(found[0][1] - x)).toBeLessThanOrEqual(1)
			expect(found[0][2]).toBe(y)
		}
		// Where each word is on its line, by Helvetica's widths and the spacing set.
		near(await words([96, 695, 119, 712]), ['two', 98, 400])
		near(await words([98, 679, 122, 696]), ['five', 99, 384])
		near(await words([113, 663, 147, 680]), ['eight', 115, 368])
		near(await words([98, 647, 145, 664]), ['eleven', 98, 352])
	})

	test('in a font of two-byte codes, and in a form the page draws', async () => {
		const file = join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts', 'LiberationSans-Regular.ttf')
		const doc = await pdf(async (page, d) => {
			d.registerFontkit(fontkit)
			const font = await d.embedFont(new Uint8Array(await Bun.file(file).arrayBuffer()))
			page.drawText('Several plain words here', { x: 72, y: 700, size: 12, font })
			const helvetica = await d.embedFont(StandardFonts.Helvetica)
			const form = d.context.register(d.context.stream('BT /F1 12 Tf 0 0 Td (inside their form) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, -5, 200, 20], Matrix: [1, 0, 0, 1, 81, 650], Resources: { Font: { F1: helvetica.ref } } }))
			page.node.setXObject(PDFName.of('Fm'), form)
			page.node.addContentStream(d.context.register(d.context.stream('/Fm Do')))
		})
		const { bytes: copy } = await buildCopy(doc, companion(piece([112, 640, 142, 715], 112, 340, { original: true })), options({ pieces: true }), deps)
		const moved = (await runsOf(copy!)).filter(([, , y]) => y < 500)
		expect(moved.map(([text, , y]) => [text.trim(), y])).toEqual([
			['plain', 400],
			['their', 350]
		])
	})

	test('replacement text on the page’s content is not taken along (it may say what is outside)', async () => {
		const doc = await pdf(async (page, d) => {
			const font = await d.embedFont(StandardFonts.Helvetica)
			const name = page.node.newFontDictionary('F', font.ref).decodeText()
			page.node.addContentStream(d.context.register(d.context.stream(`/Span <</ActualText (all of the line)>> BDC BT /${name} 12 Tf 72 700 Td (some of the line) Tj ET EMC`)))
		})
		const { bytes: copy } = await buildCopy(doc, companion(piece([70, 690, 105, 715], 70, 300)), options({ pieces: true }), deps)
		const forms = (await PDFDocument.load(copy!)).context.enumerateIndirectObjects().flatMap(([, object]) => (object instanceof PDFRawStream && object.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Form') ? [latin1(decodeStream(object)!)] : []))
		expect(forms.some((content) => content.includes('/Span BMC'))).toBe(true)
		expect(forms.join('\n')).not.toContain('ActualText')
		expect((await runsOf(copy!)).filter(([, , y]) => y < 500).map(([text]) => text.trim())).toEqual(['some'])
	})
})

describe('a part’s pixels', () => {
	/** A black square at (100, 600) on whatever paper, and a line across the page at y 300. */
	const square: UserRect = [90, 590, 210, 650]
	const drawn = (paper: [number, number, number] | null, extra: (page: PDFPage, doc: PDFDocument) => Promise<void> | void = () => {}) =>
		pdf(async (page, doc) => {
			if (paper) page.drawRectangle({ x: 0, y: 500, width: 612, height: 292, color: rgb(...paper) })
			page.drawRectangle({ x: 100, y: 600, width: 20, height: 20, color: rgb(0, 0, 0) })
			page.drawRectangle({ x: 0, y: 300, width: 612, height: 4, color: rgb(0, 0, 1) })
			await extra(page, doc)
		})
	const moved = (bytes: Uint8Array, extra: Partial<PieceAnnotation> = {}) => buildCopy(bytes, companion(piece(square, 90, 280, extra)), options({ pieces: true }), deps).then((result) => result.bytes!)
	const ink: UserRect = [102, 292, 118, 298]
	const beside: UserRect = [150, 301, 200, 303]
	const plain: UserRect = [150, 310, 200, 330]

	test('white paper lets the line it was dropped on through', async () => {
		const copy = await moved(await drawn(null))
		expect([await colourOf(copy, ink), await colourOf(copy, beside), await colourOf(copy, plain)]).toEqual([
			[0, 0, 0],
			[0, 0, 255],
			[255, 255, 255]
		])
	})

	test('cream paper too, and leaves no cream box on the white', async () => {
		const copy = await moved(await drawn([0.98, 0.95, 0.84]), { paper: '#faf2d6' })
		const [shown, line, paper] = [await colourOf(copy, ink), await colourOf(copy, beside), await colourOf(copy, plain)]
		expect(shown).toEqual([0, 0, 0])
		expect(line).toEqual([0, 0, 255])
		for (const channel of paper) expect(channel).toBeGreaterThan(252)
		// Its original's place has the paper's own colour.
		expect(await colourOf(copy, [101, 601, 119, 619])).toEqual([250, 242, 214])
	})

	test('paper of another colour comes along: white letters on a blue band stay readable', async () => {
		const bytes = await drawn([0.12, 0.3, 0.61], (page) => page.drawRectangle({ x: 150, y: 600, width: 20, height: 20, color: rgb(1, 1, 1) }))
		const copy = await moved(bytes, { paper: '#1f4d9c' })
		expect(await colourOf(copy, [152, 292, 168, 308])).toEqual([255, 255, 255])
		expect((await colourOf(copy, plain))[2]).toBeGreaterThan(140)
		expect((await colourOf(copy, plain))[0]).toBeLessThan(50)
	})

	/** How many pixels of a part, moved from page 1 to page 2, aren't as they were (but for the smoothing of slanted edges). */
	async function changed(content: string, rect: UserRect, state?: Record<string, number>): Promise<number> {
		const bytes = await pdf((page, doc) => {
			page.node.addContentStream(doc.context.register(doc.context.flateStream(content)))
			if (state) page.node.setExtGState(PDFName.of('Own'), doc.context.obj({ Type: 'ExtGState', ...state }))
			doc.addPage([612, 792])
		})
		const { bytes: copy } = await buildCopy(bytes, companion(piece(rect, 100, 100, { page: 2 })), options({ pieces: true }), deps)
		const [width, height] = [rect[2] - rect[0], rect[3] - rect[1]]
		const [was, now] = [await renderer.renderArea(bytes, 1, [rect[0] + 1, rect[1] + 1, rect[2] - 1, rect[3] - 1]), await renderer.renderArea(copy!, 2, [101, 101, 99 + width, 99 + height])]
		expect([now.width, now.height]).toEqual([was.width, was.height])
		// (There's something to see in it.)
		expect(was.data.some((value) => value < 100)).toBe(true)
		return was.data.filter((value, i) => Math.abs(value - now.data[i]) > 80).length
	}

	test('strokes that only reach into it are in it: stretched one way, and mitred as far as a graphics state says', async () => {
		// (Two points wide, 80 times that across; the line itself is 25 points beside the part.)
		expect(await changed('q 80 0 0 1 100 500 cm 1 j 1 w 0 0 m 0 40 l S Q', [125, 502, 137, 538])).toBe(0)
		// (A corner as sharp as this reaches 60 points past itself; by the usual limit it's cut off.)
		expect(await changed('/Own gs 4 w 100 596.67 m 200 600 l 100 603.33 l S', [225, 594, 255, 606], { LJ: 0, ML: 40 })).toBe(0)
	}, 60_000)

	test('whatever set it up, what’s drawn in it is as it was: random drawings, each in its own state or in the last one’s', async () => {
		let state = 11
		const next = (most: number) => (state = (state * 48271) % 2147483647) % most
		for (let round = 0; round < 6; round++) {
			const drawings = Array.from({ length: 160 }, () => {
				const look = [`${next(60) / 100} ${next(60) / 100} ${next(60) / 100} RG`, `${next(60) / 100} ${next(60) / 100} ${next(60) / 100} rg`, `${next(40) / 10} w`, `${next(3)} j`, `${next(3)} J`].filter(() => next(2)).join(' ')
				const [x, y] = [100 + next(300), 400 + next(300)]
				const shape = ['0 0 m 30 4 l 2 9 l S', '0 0 25 8 re f', '0 0 25 8 re B', '0 0 m 10 20 20 -20 30 0 c S'][next(4)]
				const place = `${next(3) ? 1 : 2} 0 0 1 ${x} ${y} cm`
				if (next(4)) return `q ${look} q ${place} ${shape} Q Q`
				// (Its look stays for what comes after it.)
				return `${look} q ${place} ${shape} Q`
			})
			expect(await changed(drawings.join('\n'), [180, 480, 280, 560])).toBeLessThan(10)
		}
	}, 60_000)

	test('a picture hides what it’s dropped on, and is in the file once', async () => {
		const picture = new Uint8Array(encodePng([new Uint8Array([255, 200, 0, 255]).buffer], 1, 1, 0))
		const bytes = await drawn(null, async (page, doc) => page.drawImage(await doc.embedPng(picture), { x: 150, y: 600, width: 50, height: 40 }))
		const copy = await moved(bytes)
		expect(await colourOf(copy, beside)).toEqual([255, 200, 0])
		expect((await imagesIn(copy)).length).toBe((await imagesIn(bytes)).length)
	})

	test('a cleared area in it stays cleared, its words gone from it; without the cleared areas, they’re there', async () => {
		const { bytes } = await corpusFile('text')
		const both = piece([70, 630, 300, 690], 270, 295)
		const cover = { id: 'c1', type: 'cover', page: 1, map: 0, rect: lineAt(670), paper: '#ffffff' }
		const written = async (covers: boolean) => (await runsOf((await buildCopy(bytes, companion(cover, both), options({ pieces: true, covers }), deps)).bytes!)).filter(([, , y]) => y < 500).map(([text]) => text)
		expect(await written(true)).toEqual(['Contact: Jane Doe, jane@example.com'])
		expect(await written(false)).toEqual(['Account number 1234-5678-9012', 'Contact: Jane Doe, jane@example.com'])
	})

	test('dropped on a covered place, its own or another’s, it’s over the cover; so is a box written on one', async () => {
		const bytes = await drawn(null)
		// (Moved down by 30: it lies over half of where it was.)
		const { bytes: copy } = await buildCopy(bytes, companion(piece(square, 90, 580)), options({ pieces: true }, { mode: 'flatten' }), deps)
		expect(await colourOf(copy!, [102, 592, 118, 608])).toEqual([0, 0, 0])
		const cover = { id: 'c1', type: 'cover', page: 1, map: 0, rect: square, paper: '#ffffff' }
		const shape = { id: 's1', type: 'rectangle', page: 1, map: 0, x: 95, y: 595, w: 40, h: 40, stroke: '#ff0000', fill: '#ff0000' }
		const { bytes: flat } = await buildCopy(bytes, companion(shape, cover), options({ shapes: true, covers: true }, { mode: 'flatten' }), deps)
		expect(await colourOf(flat!, [100, 600, 120, 620])).toEqual([255, 0, 0])
	})
})

describe('the PDF’s own annotations on a part', () => {
	const from: UserRect = [100, 600, 300, 660]
	/** Adds an annotation to a page, with an appearance that fills its box in one colour unless told otherwise. */
	const annotate = (page: PDFPage, Subtype: string, Rect: UserRect, extra: Record<string, unknown> = {}, colour = '1 0 0') => {
		const [w, h] = [Rect[2] - Rect[0], Rect[3] - Rect[1]]
		const look = page.doc.context.register(page.doc.context.flateStream(`${colour} rg 0 0 ${w} ${h} re f`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h] }))
		const ref = page.doc.context.register(page.doc.context.obj({ Type: 'Annot', Subtype, Rect, F: 4, AP: { N: look }, ...extra } as never))
		page.node.addAnnot(ref)
		return ref
	}
	/** Each page's annotations: their kind, name, and box. */
	const annotationsOf = async (bytes: Uint8Array) => {
		const doc = await PDFDocument.load(bytes)
		return doc.getPages().map((page) =>
			(page.node.Annots()?.asArray() ?? []).map((entry) => {
				const dict = doc.context.lookup(entry, PDFDict)
				const numbers = (key: string) => dict.lookup(PDFName.of(key))?.toString().match(/-?[\d.]+/g)?.map((n) => Math.round(Number(n))) ?? null
				return { kind: dict.lookup(PDFName.of('Subtype'), PDFName).decodeText(), name: (dict.lookup(PDFName.of('NM')) as PDFString | undefined)?.decodeText(), rect: numbers('Rect'), quads: numbers('QuadPoints'), onPage: doc.getPages().findIndex((each) => each.ref === dict.get(PDFName.of('P'))) + 1 }
			})
		)
	}
	/** The one colour an area of a page is, annotations drawn too; null when it has several. */
	const colourAt = async (bytes: Uint8Array, [left, bottom, right, top]: UserRect, number = 1) => {
		const { width, height, data } = await pixelsWithAnnotations(bytes, number)
		const found = new Set<string>()
		for (let y = height - top; y < height - bottom; y++) for (let x = left; x < right; x++) found.add([...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)].join())
		return found.size === 1 ? [...found][0] : null
	}
	const twoPages = async (draw: (page: PDFPage) => void) => {
		const doc = await PDFDocument.create({ updateMetadata: false })
		draw(doc.addPage([612, 792]))
		doc.addPage([612, 792])
		return doc.save()
	}

	test('go with it to its new page, at its size: text boxes, stamps and links; those beside it, or only touched by it, stay', async () => {
		const bytes = await twoPages((page) => {
			// (A text box put a little over the part's edge is still its.)
			annotate(page, 'FreeText', [90, 610, 150, 630], { NM: PDFString.of('box'), Contents: PDFString.of('typed') })
			annotate(page, 'Stamp', [200, 610, 240, 650], { NM: PDFString.of('stamp') }, '0 0 1')
			annotate(page, 'Link', [160, 640, 200, 655], { NM: PDFString.of('link'), QuadPoints: [160, 655, 200, 655, 160, 640, 200, 640] })
			annotate(page, 'Stamp', [290, 600, 380, 660], { NM: PDFString.of('across') }, '0 1 0')
			annotate(page, 'Stamp', [400, 600, 440, 640], { NM: PDFString.of('beside') }, '0 1 0')
		})
		const moved = piece(from, 50, 100, { page: 2, w: 100, h: 30 })
		const { bytes: copy, notes } = await buildCopy(bytes, companion(moved), options({ pieces: true }), deps)
		const [first, second] = await annotationsOf(copy!)
		expect(first.map(({ name }) => name)).toEqual(['across', 'beside'])
		expect(second).toEqual([
			{ kind: 'FreeText', name: 'box', rect: [45, 105, 75, 115], quads: null, onPage: 2 },
			{ kind: 'Stamp', name: 'stamp', rect: [100, 105, 120, 125], quads: null, onPage: 2 },
			{ kind: 'Link', name: 'link', rect: [80, 120, 100, 128], quads: [80, 128, 100, 128, 80, 120, 100, 120], onPage: 2 }
		])
		// Seen there, and gone from the covered place.
		expect(await colourAt(copy!, [102, 107, 118, 123], 2)).toBe('0,0,255')
		expect(await colourAt(copy!, [202, 612, 238, 648])).toBe('255,255,255')
		expect(notes).toEqual(['Page 1: an annotation of the PDF’s own, mostly beside a moved part of the page, stays where it was'])
	})

	test('turned with it, drawn as they were; where the original shows too, they’re in both places', async () => {
		const bytes = await twoPages((page) => {
			// Red, its left half blue: which way round it is shows.
			const look = page.doc.context.register(page.doc.context.flateStream('1 0 0 rg 0 0 40 40 re f 0 0 1 rg 0 0 20 40 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 40] }))
			annotate(page, 'Stamp', [200, 610, 240, 650], { AP: { N: look }, NM: PDFString.of('stamp') })
		})
		// A quarter clockwise about (200, 330): the source's left is up.
		const turned = piece(from, 100, 300, { angle: 90, original: true })
		const { bytes: copy } = await buildCopy(bytes, companion(turned), options({ pieces: true }), deps)
		expect((await annotationsOf(copy!))[0].map(({ rect }) => rect)).toEqual([
			[200, 610, 240, 650],
			[180, 290, 220, 330]
		])
		expect(await colourAt(copy!, [182, 312, 218, 328])).toBe('0,0,255')
		expect(await colourAt(copy!, [182, 292, 218, 308])).toBe('255,0,0')
	})

	test('a comment goes with its pop-up and its replies; form fields stay, and that’s said', async () => {
		const bytes = await twoPages((page) => {
			const popup = page.doc.context.nextRef()
			const note = annotate(page, 'Text', [200, 610, 220, 630], { Popup: popup, NM: PDFString.of('note') })
			page.doc.context.assign(popup, page.doc.context.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [500, 600, 600, 700], Parent: note } as never))
			page.node.addAnnot(popup)
			annotate(page, 'Text', [500, 500, 520, 520], { IRT: note, NM: PDFString.of('reply') })
			annotate(page, 'Widget', [110, 610, 150, 630], { NM: PDFString.of('field') })
		})
		const { bytes: copy, notes } = await buildCopy(bytes, companion(piece(from, 100, 100, { page: 2 })), options({ pieces: true }), deps)
		const [first, second] = await annotationsOf(copy!)
		expect(first.map(({ name }) => name)).toEqual(['field'])
		expect(second.map(({ kind, name }) => name ?? kind)).toEqual(['note', 'Popup', 'reply'])
		expect(notes).toEqual(['Page 1: a form field on a moved part of the page stays where it was'])
	})

	test('where the original shows too, each thread is there once in each place: a reply’s copy answers its comment’s copy', async () => {
		const bytes = await twoPages((page) => {
			const note = annotate(page, 'Text', [200, 610, 220, 630])
			annotate(page, 'Text', [200, 610, 220, 630], { IRT: note, RT: 'R' })
			const beside = annotate(page, 'Text', [500, 610, 520, 630])
			annotate(page, 'Text', [150, 610, 170, 630], { IRT: beside })
		})
		const { bytes: copy } = await buildCopy(bytes, companion(piece(from, 100, 100, { page: 2, original: true })), options({ pieces: true }), deps)
		const doc = await PDFDocument.load(copy!)
		/** By page, which of its annotations each one answers; 'elsewhere' for one on another page. */
		const answers = doc.getPages().map((page) => {
			const all = page.node.Annots()!.asArray()
			return all.map((entry) => {
				const first = doc.context.lookup(entry, PDFDict).get(PDFName.of('IRT'))
				return first ? (all.includes(first) ? all.indexOf(first) : 'elsewhere') : null
			})
		})
		// (The reply on the part to a comment beside it is a comment of its own there.)
		expect(answers).toEqual([
			[null, 0, null, 2],
			[null, 0, null]
		])
	})

	test('ours on the page aren’t the part’s; without the parts in the copy, nothing moves', async () => {
		const bytes = await twoPages((page) => void annotate(page, 'Stamp', [200, 610, 240, 650], { NM: PDFString.of('stamp') }))
		const highlight = { id: 'h1', type: 'highlight', page: 1, map: 0, color: '#ffff00', quads: [[120, 610, 180, 630]], quote: { exact: 'x', prefix: '', suffix: '' } }
		const moved = piece(from, 100, 100, { page: 2 })
		const written = async (include: Partial<CopyInclude>) => (await annotationsOf((await buildCopy(bytes, companion(moved, highlight), options(include), deps)).bytes!)).map((page) => page.map(({ kind }) => kind))
		expect(await written({ pieces: true, highlights: true })).toEqual([['Highlight'], ['Stamp']])
		expect(await written({ highlights: true })).toEqual([['Stamp', 'Highlight'], []])
	})
})

test.each(['as they are', 'each set up on its own, as many programs write them'])('ten parts of a page of thousands of lines, %s, don’t put the page in the copy ten times over', async (how) => {
	const lines = Array.from({ length: 20_000 }, (_, i) => {
		const [x, y] = [((i * 37) % 6120) / 10, 400 + ((i * 91) % 3920) / 10]
		const line = `${x} ${y} m ${x + 3} ${y + 2} l S`
		if (how === 'as they are') return line
		return `q ${((i * 7) % 100) / 200} ${((i * 13) % 100) / 200} 0 RG ${1 + ((i * 3) % 10) / 10} w q 1 0 0 1 ${x} ${y} cm 0 0 m 3 2 l S Q Q`
	})
	const bytes = await pdf((page, doc) => page.node.addContentStream(doc.context.register(doc.context.flateStream(lines.join('\n')))))
	const parts = Array.from({ length: 10 }, (_, i) => piece([30 + i * 50, 700, 70 + i * 50, 740], 30 + i * 50, 100, { id: `p${i}` }))
	const { bytes: copy } = await buildCopy(bytes, companion(...parts), options({ pieces: true }), deps)
	expect(copy!.length).toBeLessThan(bytes.length * 1.7)
	// What reaches into a part is in it, as it was.
	const [[was], [now]] = [await colourOf(bytes, [230, 700, 270, 740]), await colourOf(copy!, [230, 100, 270, 140])]
	expect(was).toBeLessThan(230)
	expect(Math.abs(now - was)).toBeLessThan(2)
}, 60_000)

describe('what a copy can’t hold', () => {
	test('left out of the copy: its original isn’t covered either', async () => {
		const { bytes } = await corpusFile('text')
		const { bytes: copy } = await buildCopy(bytes, companion(piece(lineAt(670), 270, 295)), options({}), deps)
		expect(await colourOf(copy!, lineAt(670))).toEqual(await colourOf(bytes, lineAt(670)))
		expect(await pageText(copy!, 1)).toBe(await pageText(bytes, 1))
	})

	test('beside its page: the page grows for it; or it’s left out, its original showing, and that’s said', async () => {
		const { bytes } = await corpusFile('text')
		const outside = companion(piece(lineAt(670), 700, 295))
		const grown = await buildCopy(bytes, outside, options({ pieces: true }), deps)
		expect(grown.notes).toEqual(['Page 1 grew to hold writing beside it'])
		expect((await runsOf(grown.bytes!)).some(([text, x]) => text.startsWith('Account') && x === 702)).toBe(true)
		const left = await buildCopy(bytes, outside, options({ pieces: true }, { outside: 'leave' }), deps)
		expect(left.notes).toEqual(["Page 1: a moved part of a page is left out: it lies outside its page, or its page isn't in the PDF"])
		expect(await colourOf(left.bytes!, lineAt(670))).toEqual(await colourOf(bytes, lineAt(670)))
	})

	test('a page whose content can’t be read: the part is left out, its original showing, and that’s said', async () => {
		const bytes = await pdf((page, doc) => {
			page.drawRectangle({ x: 100, y: 600, width: 20, height: 20, color: rgb(0, 0, 0) })
			const broken: PDFRef = doc.context.register(doc.context.stream('0 0 m', { Filter: 'NoSuchDecode', DecodeParms: { Name: PDFString.of('x') } }))
			page.node.addContentStream(broken)
		})
		const { bytes: copy, notes } = await buildCopy(bytes, companion(piece([90, 590, 210, 650], 90, 280)), options({ pieces: true }), deps)
		expect(notes).toEqual(["Page 1: a moved part of a page is left out, and its original shows: the content of the page it's from can't be read"])
		expect(await colourOf(copy!, [101, 601, 119, 619])).toEqual([0, 0, 0])
	})
})

/*
	SECURITY: what is marked for redaction never leaves through a moved part, whichever of its two places is marked, and
	whether the part itself is in the copy or not.
*/
describe('redaction', () => {
	const secret = '1234-5678-9012'
	const account = lineAt(670)
	const mark = (rects: UserRect[], page = 1, text?: string) => ({ id: 'r1', type: 'redaction', page, map: 0, rects, ...(text ? { text } : {}) })
	/** Nothing the file holds says it, in any stream or string, and page 1's words have no trace of it. */
	const holdsNothing = async (bytes: Uint8Array) => {
		expect(await allShownText(bytes)).not.toContain(secret)
		for (let page = 1; page <= 3; page++) expect((await pageText(bytes, page)).replace(/\s/g, '')).not.toContain(secret)
	}

	test('marked where it was: the moved part shows the redaction’s box, not the words', async () => {
		const { bytes } = await corpusFile('text')
		// Only the number, the second half of the line.
		const { rect } = (await corpusFile('text')).marks.find((m) => m.text === `Account number ${secret}`)!
		const number: UserRect = [160, rect[1], rect[2], rect[3]]
		const result = await buildCopy(bytes, companion(mark([number]), piece(account, 270, 295)), options({ pieces: true, redactions: true }), deps)
		expect(result.redactionReport?.check.passed).toBe(true)
		expect(result.redactionReport?.finishProblems).toEqual([])
		await holdsNothing(result.bytes!)
		// The words before it moved; the number's place in the part is the box.
		expect((await colourOf(result.bytes!, [162 + 198, 298, rect[2] + 196, 306])).every((channel) => channel < 8)).toBe(true)
		expect((await colourOf(result.bytes!, [272, 296, 350, 310]))[0]).toBeGreaterThan(150)
	}, 60_000)

	test('marked where it is now: gone from the part and from the page it’s from', async () => {
		const { bytes } = await corpusFile('text')
		const moved = piece(account, 270, 295, { page: 2 })
		const result = await buildCopy(bytes, companion(moved, mark([[360, 290, 460, 315]], 2, secret)), options({ pieces: true, redactions: true }), deps)
		expect(result.redactionReport?.check.passed).toBe(true)
		await holdsNothing(result.bytes!)
	}, 60_000)

	/*
		Every kind of content there is to remove (words, a picture's middle, drawings, invisible words as text recognition
		leaves, words in a form), in one part of page 1 moved to page 2: half the size and turned a quarter.
	*/
	const whole = piece([60, 130, 560, 720], 180, 220, { page: 2, w: 250, h: 295, angle: 90 })
	const nowAt = (rect: UserRect) => mappedRect(pieceMatrix(whole), rect)
	const inset = ([l, b, r, t]: UserRect, by: number): UserRect => [l + by, b + by, r - by, t - by]
	/** The lightest any channel is within a page's area, and the darkest: both near one value where nothing shows. */
	const range = async (bytes: Uint8Array, page: number, rect: UserRect) => {
		const { data } = await renderer.renderArea(bytes, page, rect)
		const channels = [...data].filter((_, i) => i % 4 !== 3)
		return [channels.reduce((least, n) => Math.min(least, n), 255), channels.reduce((most, n) => Math.max(most, n), 0)]
	}
	/** The picture a redacted page was made into, as the file holds it: how many colours it has in an area of the page. */
	const coloursInPicture = async (bytes: Uint8Array, page: number, [l, b, r, t]: UserRect) => {
		const doc = await PDFDocument.load(bytes)
		const picture = doc.getPage(page - 1).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).lookup(PDFName.of('Page')) as PDFRawStream
		const [width, height] = ['Width', 'Height'].map((key) => Number(String(picture.dict.get(PDFName.of(key)))))
		const data = decodeStream(picture)!
		expect(data).toHaveLength(width * height * 3)
		const [x0, x1] = [l, r].map((x) => Math.round((x * width) / 612))
		const [y0, y1] = [t, b].map((y) => Math.round(((792 - y) * height) / 792))
		const colours = new Set<number>()
		for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) colours.add((data[(y * width + x) * 3] << 16) | (data[(y * width + x) * 3 + 1] << 8) | data[(y * width + x) * 3 + 2])
		return colours.size
	}

	for (const place of ['where it was', 'where it is now'] as const) {
		test(`marked ${place}: words, pictures and drawings are gone from both places, the text and the pictures in the file`, async () => {
			const { bytes, marks } = await corpusFile('mixed')
			const page = place === 'where it was' ? 1 : 2
			const redactions = marks.map(({ rect, text }, i) => ({ ...mark([page === 1 ? rect : nowAt(rect)], page, text), id: `r${i}` }))
			const words = marks.flatMap(({ text }) => text ?? [])
			const said = async (copy: Uint8Array, on: number) => (await pageText(copy, on)).replace(/\s/g, '')

			// Not redacted, all of it is in both places: what's looked for below is there to be found.
			const { bytes: open } = await buildCopy(bytes, companion(...redactions, whole), options({ pieces: true }), deps)
			for (const word of words) for (const on of [1, 2]) expect(await said(open!, on)).toContain(word.replace(/\s/g, ''))
			expect(await imagesIn(open!)).toContainEqual([32, 32])
			for (const { rect, text } of marks) if (!text) expect((await range(open!, 2, inset(nowAt(rect), 1)))[1]).toBeGreaterThan(100)

			const { bytes: copy, redactionReport } = await buildCopy(bytes, companion(...redactions, whole), options({ pieces: true, redactions: true }), deps)
			expect(redactionReport?.check.passed).toBe(true)
			expect(redactionReport?.finishProblems).toEqual([])
			const inFile = `${await allShownText(copy!)}\n${await allStrings(copy!)}`
			for (const word of words) {
				expect(inFile).not.toContain(word)
				for (const on of [1, 2]) expect(await said(copy!, on)).not.toContain(word.replace(/\s/g, ''))
			}
			// The picture itself is gone, and the page's own made of it has one colour under each mark.
			expect(await imagesIn(copy!)).not.toContainEqual([32, 32])
			for (const { rect } of marks) expect(await coloursInPicture(copy!, 1, inset(rect, 1))).toBe(1)
			// Both places show boxes: where it was is covered by the part's own cover, so that's looked at without it.
			const shown = (await buildCopy(bytes, companion(...redactions, { ...whole, original: true }), options({ pieces: true, redactions: true }), deps)).bytes!
			for (const { rect } of marks) {
				expect((await range(shown, 1, inset(rect, 1)))[1]).toBeLessThan(8)
				for (const each of [copy!, shown]) expect((await range(each, 2, inset(nowAt(rect), 1)))[1]).toBeLessThan(8)
			}
		}, 180_000)
	}

	test('an ordinary line moved whole and marked: no box at its old place but the marks’ own, and the label is in it', async () => {
		const bytes = await pdf(async (page, doc) => {
			const font = await doc.embedFont(StandardFonts.Helvetica)
			for (const [i, text] of ['Paid by the joint party', `Account number ${secret}`, 'Signed on the day given'].entries()) page.drawText(text, { x: 72, y: 684 - i * 14, size: 12, font })
			doc.addPage([612, 792])
		})
		const moved = piece([70, 666, 320, 681.5], 100, 300, { page: 2, original: true })
		const number: UserRect = [160, 666, 250, 681.5]
		const red = { ...mark([number]), color: '#ff0000', label: 'Exemption 6' }
		const { bytes: copy } = await buildCopy(bytes, companion(moved, red), options({ pieces: true, redactions: true }), deps)
		// (Red, and nothing green or blue: the boxes. The labels on them are white.)
		const count = async (page: number, [l, b, r, t]: UserRect, is: (green: number, red: number) => boolean) => {
			const { data } = await renderer.renderArea(copy!, page, [l, b, r, t])
			return data.filter((value, i) => i % 4 === 1 && is(value, data[i - 1])).length
		}
		const isBox = (green: number, red: number) => red > 200 && green < 60
		expect(await count(1, [60, 640, 560, 665], isBox)).toBe(0)
		expect(await count(1, [60, 682.5, 560, 700], isBox)).toBe(0)
		// The label, in both places.
		for (const [page, rect] of [[1, number], [2, mappedRect(pieceMatrix(moved), number)]] as [number, UserRect][]) {
			const [l, b, r, t] = rect
			const inside: UserRect = [l + 2, b + 2, r - 2, t - 2]
			expect(await count(page, inside, isBox)).toBeGreaterThan(1000)
			expect(await count(page, inside, (green) => green > 200)).toBeGreaterThan(50)
		}
		// A part cut through its letters gets a box over the rest of them: the label still shows.
		const cut = await buildCopy(bytes, companion({ ...moved, from: { ...moved.from, rect: [70, 666, 320, 676] }, h: 10 }, { ...red, rects: [[160, 666, 250, 676]] }), options({ pieces: true, redactions: true }), deps)
		const { data } = await renderer.renderArea(cut.bytes!, 1, [162, 668, 248, 674])
		expect(data.filter((value, i) => i % 4 === 1 && value > 200).length).toBeGreaterThan(50)
	}, 60_000)

	test('marked on one of two copies of a part: gone from the other, and from where both came from', async () => {
		const { bytes } = await corpusFile('text')
		const first = piece(account, 270, 295, { page: 2 })
		const second = piece(account, 100, 100, { page: 3, id: 'p2' })
		const result = await buildCopy(bytes, companion(first, second, mark([[360, 290, 460, 315]], 2, secret)), options({ pieces: true, redactions: true }), deps)
		expect(result.redactionReport?.check.passed).toBe(true)
		await holdsNothing(result.bytes!)
		expect((await range(result.bytes!, 3, [100 + 100, 101, 100 + 180, 113]))[1]).toBeLessThan(8)
	}, 60_000)

	test('marked where it is now, the parts themselves left out of the copy: still gone from the page it’s from', async () => {
		const { bytes } = await corpusFile('text')
		const moved = piece(account, 270, 295, { page: 2, angle: 180 })
		const result = await buildCopy(bytes, companion(moved, mark([[270, 290, 495, 315]], 2, secret)), options({ redactions: true }), deps)
		expect(result.redactionReport?.check.passed).toBe(true)
		await holdsNothing(result.bytes!)
	}, 60_000)

	test('a cleared area redacted, in a moved part: its words are gone from the part too', async () => {
		const { bytes } = await corpusFile('text')
		const cover = { id: 'c1', type: 'cover', page: 1, map: 0, rect: account, paper: '#ffffff' }
		const result = await buildCopy(bytes, companion(cover, piece([70, 630, 300, 690], 270, 295)), options({ pieces: true, covers: true }, { covers: 'redact' }), deps)
		expect(result.redactionReport?.check.passed).toBe(true)
		await holdsNothing(result.bytes!)
	}, 60_000)
})
