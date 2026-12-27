import { afterAll, describe, expect, test } from 'bun:test'
import type { DrawingElement } from '@oxidian/drawing/model'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName } from '@cantoo/pdf-lib'
import { encode as encodePng } from '@cantoo/pdf-lib/upng'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mappedRect, pieceMatrix, type PieceAnnotation } from '../core/pieces'
import type { Annotation, Companion, UserRect } from '../core/types'
import { displayMatrix, elementToCanvas, elementToUser } from '../core/coords'
import { corpusFile } from '../testing/corpus'
import { exportAnnotations, tallestPicture, type ExportComment, type ExportItem } from './annotations'
import { buildCopy, planCopy, type CopyDeps, type CopyOptions } from './copy'
import { placer } from './drawing-items'
import { allShownText, allStrings, imagesIn } from './file-contents-in-tests'
import { pageText, testRenderer } from './pdfjs-in-tests'
import { addedUnder, itemsUnder, markedPlaces } from './under-marks'

/*
	Redacted copies and their check: each kind of item, both ways of writing, and many made-up layouts, for which the
	check and what is written have to agree.
*/

const renderer = testRenderer()
afterAll(() => renderer.close())

const liberationSans = new Uint8Array(await Bun.file(join(dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json'))), 'standard_fonts', 'LiberationSans-Regular.ttf')).arrayBuffer())
const png = (size: number) => new Uint8Array(encodePng([new Uint8Array(size * size * 4).fill(200).buffer], size, size, 0))

/** Taller than any box: a picture of text that takes all the room it may. */
const tallPng = new Uint8Array(encodePng([new Uint8Array(400 * 4).fill(200).buffer], 1, 400, 0))

const deps: CopyDeps = {
	colour: (stored) => (stored.startsWith('#') ? stored : '#1e1e1e'),
	strokeOutline: ({ points, size }) => points.slice(1).map((to, i) => [[points[i][0], points[i][1] - size / 2], [to[0], to[1] - size / 2], [to[0], to[1] + size / 2], [points[i][0], points[i][1] + size / 2]]),
	imageBytes: async () => png(2),
	font: liberationSans,
	renderPage: renderer.renderPage,
	renderArea: renderer.renderArea
}

const companion = (annotations: Annotation[]): Companion => ({ header: { version: 1, pageMap: 0, remaps: [] }, annotations, unplaced: [], broken: [] })
const options = (more: Partial<CopyOptions> = {}): CopyOptions => ({
	include: { highlights: true, ink: true, shapes: true, text: true, comments: true, bookmarks: true, snippets: true, fields: true, covers: true, pieces: true, redactions: true },
	mode: 'editable',
	outside: 'grow',
	covers: 'paint',
	...more
})

const on = (id: string, type: string, x: number, y: number, w: number, h: number, more: object = {}) => ({ id, type, page: 1, map: 0, x, y, w, h, ...more }) as unknown as Annotation
const mark = (...rects: UserRect[]) => ({ id: 'mark', type: 'redaction', page: 1, map: 0, rects }) as Annotation
const comment = (id: string, x: number, y: number, text: string): ExportComment => ({ id, page: 1, at: { x, y }, text, time: '2026-01-05T10:00:00Z', replies: [{ text: 'A reply', time: '2026-01-05T11:00:00Z' }] })

/** One of each kind at x, y (its top 40 above), and what its note calls it. */
const kinds: Record<string, (x: number, y: number) => { annotations?: Annotation[]; comments?: ExportComment[] }> = {
	'text box': (x, y) => ({ annotations: [on('own', 'text', x, y, 120, 40, { text: 'Kestrel', fontSize: 12, fill: '#ffeeaa' })] }),
	shape: (x, y) => ({ annotations: [on('own', 'rectangle', x, y, 120, 40, { text: 'Kestrel', fill: '#ccccff' })] }),
	line: (x, y) => ({ annotations: [on('own', 'arrow', x, y, 120, 40, { points: [[0, 0], [120, 40]] })] }),
	'pen stroke': (x, y) => ({ annotations: [on('own', 'stroke', x, y, 120, 40, { points: [[0, 0, 0.5], [60, 40, 0.5], [120, 0, 0.5]], size: 3 })] }),
	picture: (x, y) => ({ annotations: [on('own', 'image', x, y, 120, 40, { src: 'a.png' })] }),
	highlight: (x, y) => ({ annotations: [{ id: 'own', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[x, y, x + 120, y + 40]], quote: { exact: 'Kestrel', prefix: '', suffix: '' } } as Annotation] }),
	comment: (x, y) => ({ comments: [comment('own', x, y + 40, 'Kestrel')] })
}

const base = (await corpusFile('text')).bytes

describe('redacted copies, by place', () => {
	for (const mode of ['editable', 'flatten'] as const) {
		for (const [name, make] of Object.entries(kinds)) {
			test(`${name}, ${mode}`, async () => {
				const { annotations = [], comments } = make(200, 300)
				// (Its left edge and its top: a comment's icon is all there is of it when it can be edited.)
				for (const rect of [[190, 290, 330, 350], [190, 325, 206, 345]] as UserRect[]) {
					const copy = await buildCopy(base, companion([...annotations, mark(rect)]), options({ mode, comments }), deps)
					expect(copy.notes).toEqual([`Page 1: a ${name} is left out: it’s under or around a mark for redaction`])
					expect((await allShownText(copy.bytes!)) + (await allStrings(copy.bytes!))).not.toContain('Kestrel')
					// (The page itself, as a picture.)
					expect(await imagesIn(copy.bytes!)).toHaveLength(1)
				}
				const beside = await buildCopy(base, companion([...annotations, mark([190, 200, 330, 270], [60, 290, 180, 350])]), options({ mode, comments }), deps)
				expect(beside.notes).toEqual([])
				expect(beside.bytes).toBeDefined()
			}, 60_000)
		}
	}

	test('handwriting has one note', async () => {
		const strokes = [0, 1, 2].map((i) => on(`k${i}`, 'stroke', 200 + i * 20, 300, 10, 10, { points: [[0, 0, 0.5], [10, 10, 0.5]], size: 2 }))
		const { notes } = await buildCopy(base, companion([...strokes, mark([190, 290, 330, 350])]), options(), deps)
		expect(notes).toEqual(['Page 1: a pen stroke (3 of them) is left out: it’s under or around a mark for redaction'])
	}, 60_000)

	/** The ids left out for marks. */
	const left = async (annotations: Annotation[], rects: UserRect[], more: Partial<CopyOptions> = {}) => {
		const plan = await planCopy(companion([...annotations, mark(...rects)]), options(more), deps)
		return [...(await itemsUnder(plan.items, plan.places, { font: liberationSans, mode: more.mode ?? 'editable' }))].sort()
	}

	test('text: long, turned, and at the edge of a page', async () => {
		const long = on('t', 'text', 200, 300, 80, 16, { text: 'one two three four five six seven eight nine ten', fontSize: 12 })
		expect(await left([long], [[200, 270, 280, 280]])).toEqual(['t'])
		expect(await left([long], [[200, 150, 280, 160]])).toEqual([])
		// (The view sets its lines further apart than the copy, so ten of them end lower.)
		const lines = on('t', 'text', 200, 300, 80, 16, { text: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj', fontSize: 12 })
		expect(await left([lines], [[200, 152, 280, 162]])).toEqual(['t'])
		expect(await left([lines], [[200, 130, 280, 140]])).toEqual([])
		// (Sized to its text in the view's font; in the copy it's as wide as its words are there.)
		const sized = on('t', 'text', 200, 300, 40, 16, { text: 'one two three four five', fontSize: 12, autoSize: true })
		expect(await left([sized], [[290, 300, 310, 315]])).toEqual(['t'])
		expect(await left([sized], [[400, 300, 420, 315]])).toEqual([])
		const turned = on('t', 'text', 200, 300, 200, 16, { text: 'one two three four', fontSize: 12, angle: 90 })
		// (Where it's seen, and where it's written: `… is written upright`.)
		expect(await left([turned], [[295, 220, 305, 240]])).toEqual(['t'])
		expect(await left([turned], [[210, 304, 220, 312]])).toEqual(['t'])
		expect(await left([turned], [[210, 220, 220, 240]])).toEqual([])
		const outside = on('t', 'text', 560, 300, 200, 16, { text: 'one two three four', fontSize: 12 })
		expect(await left([outside], [[570, 290, 612, 330]])).toEqual(['t'])
	})

	for (const rotate of [0, 90, 180, 270] as const) {
		test(`text turned by 30° and longer than its box, on a page turned by ${rotate}°`, async () => {
			const matrix = displayMatrix({ mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate })
			const origin = { x: 0, y: 0 }
			const el = on('t', 'text', 260, 400, 80, 16.8, { text: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj', fontSize: 12 }) as unknown as DrawingElement
			// (Turned as it is seen, and as tall as the view makes it: ten lines, its top left staying.)
			const shown = { ...elementToCanvas(el, origin, matrix), angle: 30 }
			const seen = elementToUser({ ...shown, h: 168 }, origin, matrix)
			const place = placer(seen)
			for (const [x, y] of [[0, 0], [seen.w, 0], [seen.w, seen.h], [0, seen.h], [seen.w / 2, seen.h / 2]]) {
				const { x: cx, y: cy } = place(x, y)
				expect(await left([elementToUser(shown, origin, matrix) as unknown as Annotation], [[cx - 3, cy - 3, cx + 3, cy + 3]])).toEqual(['t'])
			}
			expect(await left([elementToUser(shown, origin, matrix) as unknown as Annotation], [[20, 400, 100, 420]])).toEqual([])
		})
	}

	test('shapes with labels, and bookmarks', async () => {
		const shape = on('s', 'rectangle', 200, 300, 200, 100, { text: 'Label' })
		expect(await left([shape], [[190, 390, 210, 410]])).toEqual(['s', 's-label'])
		// (A label is in its shape's middle: too long for it, it goes on above as well.)
		const small = on('s', 'rectangle', 200, 300, 200, 30, { text: 'a\nb\nc\nd\ne', fontSize: 12 })
		expect(await left([small], [[200, 345, 400, 355]])).toEqual(['s', 's-label'])
		expect(await left([small], [[200, 365, 400, 375]])).toEqual([])
		const bookmark = { id: 'b', type: 'bookmark', page: 1, map: 0, y: 340, name: 'Here' } as Annotation
		expect(await left([bookmark], [[60, 330, 300, 350]])).toEqual(['b'])
		expect(await left([bookmark], [[60, 300, 300, 320]])).toEqual([])
	})

	test('comments', async () => {
		const comments = [comment('c', 200, 400, 'Some words')]
		expect(await left([], [[260, 380, 300, 395]], { comments, mode: 'flatten' })).toEqual(['c'])
		expect(await left([], [[260, 380, 300, 395]], { comments })).toEqual([])
		// (Its pin in the view stands on its point.)
		expect(await left([], [[205, 405, 215, 415]], { comments })).toEqual(['c'])
	})

	test('lines above and below', async () => {
		const line = (id: string, bottom: number) => ({ id, type: 'highlight', page: 1, map: 0, color: 'yellow', style: 'underline', quads: [[72, bottom, 300, bottom + 15]], quote: { exact: '', prefix: '', suffix: '' } }) as Annotation
		expect(await left([line('above', 314), line('on', 300), line('below', 286)], [[72, 300, 300, 315]])).toEqual(['on'])
		// (The next line's highlight reaches three points into a line at most.)
		const highlight = (bottom: number) => ({ ...line('next', bottom), style: 'highlight' }) as Annotation
		expect(await left([highlight(312.2)], [[72, 300, 300, 315]])).toEqual([])
		expect(await left([highlight(311.6)], [[72, 300, 300, 315]])).toEqual(['next'])
	})

	test('a copy without redactions', async () => {
		const plan = await planCopy(companion([mark([72, 600, 122, 650])]), options({ include: { ...options().include, redactions: false } }), deps)
		expect(plan.places).toEqual([])
	})

	test('moved parts and cleared areas', async () => {
		const piece = on('p', 'piece', 300, 100, 100, 50, { from: { page: 1, rect: [72, 600, 172, 650] } }) as unknown as PieceAnnotation
		const seen = mappedRect(pieceMatrix(piece), [72, 600, 122, 650])
		expect(markedPlaces([piece as unknown as Annotation, mark([72, 600, 122, 650])])).toEqual([{ page: 1, rect: [72, 600, 122, 650] }, { page: 1, rect: seen }])
		const cover = { id: 'v', type: 'cover', page: 1, map: 0, rect: [72, 600, 172, 650], paper: '#ffffff' } as Annotation
		expect(markedPlaces([cover])).toEqual([])
	})
})

describe('redacted copies, by words', () => {
	/** Whether a text box with these words is in a copy where the phrase is marked, elsewhere on the page. */
	const stays = async (words: string, phrase: string) => {
		const marked = { ...mark([72, 100, 200, 120]), text: phrase } as Annotation
		const { notes, bytes } = await buildCopy(base, companion([on('t', 'text', 300, 300, 200, 40, { text: words, fontSize: 12 }), marked]), options(), deps)
		expect(bytes).toBeDefined()
		if (notes.length) expect(notes).toEqual(['Page 1: a text box is left out: its words repeat a redacted phrase'])
		return !notes.length
	}

	test('case, spaces and lines', async () => {
		expect(await stays('so: GREY\nheron!', 'Grey heron')).toBe(false)
		expect(await stays('grey\nHERON', 'The grey heron flew')).toBe(false)
		expect(await stays('It was 5678 9012', 'Room 5678-9012, north')).toBe(false)
		expect(await stays('It was 56789012', 'Room 5678 9012, north')).toBe(false)
		expect(await stays('It was 123456', 'Room 12 34 56, north')).toBe(false)
	}, 60_000)

	test('a comment and its answer', async () => {
		const marked = { ...mark([72, 100, 200, 120]), text: 'Grey heron' } as Annotation
		const thread: ExportComment = { ...comment('c', 300, 320, 'It was a grey'), replies: [{ text: 'heron, then', time: '2026-01-05T11:00:00Z' }] }
		const { notes } = await buildCopy(base, companion([marked]), options({ comments: [thread] }), deps)
		expect(notes).toEqual(['Page 1: a comment is left out: its words repeat a redacted phrase'])
	}, 60_000)

	test('the names of who wrote a comment and its answers', async () => {
		const marked = { ...mark([72, 100, 200, 120]), text: 'Grey Heron' } as Annotation
		const thread: ExportComment = { ...comment('c', 300, 320, 'Looks right'), author: 'grey heron', replies: [{ text: 'Yes', time: '2026-01-05T11:00:00Z', author: 'Robin' }, { text: 'Good', time: '2026-01-05T12:00:00Z', author: 'Grey  Heron' }] }
		const { notes, bytes } = await buildCopy(base, companion([marked]), options({ comments: [thread] }), deps)
		expect(notes).toEqual(['Page 1: a comment’s author is left out: the name repeats a redacted phrase'])
		const annots = (await PDFDocument.load(bytes!)).getPage(0).node.lookup(PDFName.of('Annots'), PDFArray)
		const names = Array.from({ length: annots.size() }, (_, i) => annots.lookup(i, PDFDict)).filter((a) => a.lookup(PDFName.of('Subtype'), PDFName).decodeText() === 'Text').map((a) => a.lookupMaybe(PDFName.of('T'), PDFHexString)?.decodeText())
		expect(names).toEqual([undefined, 'Robin', undefined])
	}, 60_000)

	test('short words and numbers', async () => {
		expect(await stays('ey', 'Grey heron')).toBe(true)
		expect(await stays('In 12 days', 'Room 12, north')).toBe(true)
		expect(await stays('A heron', 'Grey heron')).toBe(true)
	}, 60_000)
})

describe('redacted copies, beside what goes past its box', () => {
	const address = 'https://example.org/a-long-address/of-one-word/that-goes-on/and-on/without-any-space'
	const beside: UserRect = [264, 290, 300, 350]
	/** What is beside a mark, the mark, and what its note calls it. */
	const cases: [name: string, { annotations?: Annotation[]; comments?: ExportComment[] }, UserRect][] = [
		['shape', { annotations: [on('own', 'rectangle', 200, 300, 60, 40, { text: 'Confidential', fontSize: 16 })] }, beside],
		['text box', { annotations: [on('own', 'text', 200, 300, 60, 20, { text: 'Confidential', fontSize: 16 })] }, beside],
		['shape', { annotations: [on('own', 'ellipse', 200, 300, 50, 50, { text: 'Approved', fontSize: 16 })] }, [256, 310, 300, 340]],
		['text box', { annotations: [on('own', 'text', 120, 380, 200, 16, { text: address, fontSize: 12 })] }, [340, 380, 420, 395]],
		['comment', { comments: [comment('own', 120, 396, address)] }, [340, 380, 420, 395]],
		// (A letter wider than its box, and one that goes past it on the left.)
		['text box', { annotations: [on('own', 'text', 200, 300, 10, 30, { text: 'WW', fontSize: 24 })] }, [213, 290, 230, 350]],
		['text box', { annotations: [on('own', 'text', 200, 300, 10, 30, { text: 'WW', fontSize: 24, align: 'right' })] }, [180, 290, 197, 350]],
		['shape', { annotations: [on('own', 'rectangle', 200, 300, 40, 40, { text: 'Confidential', fontSize: 16, align: 'right' })] }, [160, 290, 190, 350]],
		// (Large type, a little over its box's top; and a label with more lines in its shape than in a narrower one.)
		['text box', { annotations: [on('own', 'text', 200, 300, 200, 60, { text: 'Words', fontSize: 40 })] }, [200, 362, 300, 380]],
		['shape', { annotations: [on('own', 'rectangle', 120, 640, 52.44, 40, { text: 'word longer-than-that', fontSize: 20.743 })] }, [120, 555, 172, 575]]
	]
	for (const mode of ['editable', 'flatten'] as const) {
		cases.forEach(([name, { annotations = [], comments }, rect], i) => {
			test(`${i + 1}: ${name}, ${mode}`, async () => {
				const { bytes, notes } = await buildCopy(base, companion([...annotations, mark(rect)]), options({ mode, comments }), deps)
				expect(bytes).toBeDefined()
				const isLeftOut = notes.length > 0
				if (isLeftOut) expect(notes).toEqual([`Page 1: a ${name} is left out: it’s under or around a mark for redaction`])
				const words = annotations.length ? (annotations[0] as { text?: string }).text! : address
				// (Its start: it goes on in the next line.)
				expect(((await pageText(bytes!, 1)) + (await allStrings(bytes!))).includes(words.slice(0, 4))).toBe(!isLeftOut)
			}, 60_000)
		})
	}
})

describe('redacted copies, beside words with tabs and other spaces', () => {
	const columns = 'Item\tCount\tPrice\tVAT\tSum\tDue'
	const cases: [name: string, { annotations?: Annotation[]; comments?: ExportComment[] }, UserRect][] = [
		['a text box sized to its text', { annotations: [on('own', 'text', 100, 300, 160, 17, { text: columns, fontSize: 12, autoSize: true })] }, [297, 296, 357, 326]],
		['a number', { annotations: [on('own', 'text', 100, 300, 110, 17, { text: '1\u202f234\u202f567 1\u202f234\u202f567', fontSize: 12, autoSize: true })] }, [230, 296, 290, 326]],
		['a shape’s label', { annotations: [on('own', 'rectangle', 100, 300, 180, 40, { text: columns, fontSize: 12 })] }, [289, 296, 357, 346]],
		['a comment', { comments: [comment('own', 100, 320, [...'abcdefghijklmnopqrstuv'].join('\t'))] }, [305, 290, 357, 326]]
	]
	for (const mode of ['editable', 'flatten'] as const) {
		for (const [name, { annotations = [], comments }, rect] of cases) {
			test(`${name}, ${mode}`, async () => {
				const { bytes, notes } = await buildCopy(base, companion([...annotations, mark(rect)]), options({ mode, comments }), deps)
				expect(notes).toEqual([])
				expect(bytes).toBeDefined()
			}, 60_000)
		}
	}
})

describe('the check of the finished copy', () => {
	const place = [{ page: 1, rect: [190, 290, 330, 350] as UserRect }]

	for (const mode of ['editable', 'flatten'] as const) {
		test(`each kind of item, ${mode}`, async () => {
			for (const make of Object.values(kinds)) {
				const { annotations = [], comments } = make(200, 300)
				const { items } = await planCopy(companion(annotations), options({ comments }), deps)
				const { bytes } = await exportAnnotations(base, items, { mode, font: liberationSans })
				expect(await addedUnder(base, bytes, place, [])).toEqual(['Page 1: something of yours is still in a marked place'])
				expect(await addedUnder(base, bytes, [{ page: 1, rect: [190, 200, 330, 250] }, { page: 2, rect: [0, 0, 600, 700] }], [])).toEqual([])
			}
		}, 60_000)
	}

	test('words alone', async () => {
		const text: ExportItem = { kind: 'text', id: 't', page: 1, rect: [200, 300, 280, 316], text: 'one two three four five six seven eight nine ten', fontSize: 12, color: '#000000' }
		for (const mode of ['editable', 'flatten'] as const) {
			const { bytes } = await exportAnnotations(base, [text], { mode, font: liberationSans })
			expect(await addedUnder(base, bytes, [{ page: 1, rect: [200, 270, 280, 280] }], [])).toEqual(['Page 1: something of yours is still in a marked place'])
			expect(await addedUnder(base, bytes, [{ page: 1, rect: [200, 200, 280, 210] }], [])).toEqual([])
		}
	})

	test('a picture of words the font lacks, in a box they need more room than', async () => {
		// (As tall as it may be: thirty letters without a space.)
		const text: ExportItem = { kind: 'text', id: 't', page: 1, rect: [200, 300, 260, 316], text: '漢字'.repeat(15), fontSize: 12, color: '#000000' }
		for (const mode of ['editable', 'flatten'] as const) {
			const { bytes } = await exportAnnotations(base, [text], { mode, font: liberationSans, pictureText: async () => tallPng })
			// Above it, in its own box, in what it grew by, at its foot, and below it.
			const places: [UserRect, boolean][] = [[[200, 320, 260, 330], false], [[200, 302, 260, 312], true], [[200, 230, 260, 240], true], [[200, 212, 260, 222], true], [[200, 60, 260, 70], false]]
			for (const [rect, isIn] of places) {
				const place = [{ page: 1, rect }]
				expect({ rect, under: (await itemsUnder([text], place, { font: liberationSans, mode })).size > 0 }).toEqual({ rect, under: isIn })
				expect({ rect, found: (await addedUnder(base, bytes, place, [])).length > 0 }).toEqual({ rect, found: isIn })
			}
		}
	})

	test('a shape’s label that goes past its shape above and below', async () => {
		const rect: UserRect = [200, 300, 280, 315]
		const label = (text: string): ExportItem => ({ kind: 'text', id: 't', page: 1, rect, text, fontSize: 12, color: '#000000', align: 'center', label: true })
		for (const mode of ['editable', 'flatten'] as const) {
			// (Seven lines of words, and a picture as tall as it may be.)
			for (const item of [label('one two three four five six seven eight nine ten eleven twelve thirteen'), label('漢字'.repeat(15))]) {
				const { bytes } = await exportAnnotations(base, [item], { mode, font: liberationSans, pictureText: async () => tallPng })
				const places: [UserRect, boolean][] = [[[200, 380, 280, 390], false], [[200, 328, 280, 334], true], [[200, 302, 280, 312], true], [[200, 281, 280, 287], true], [[200, 225, 280, 235], false]]
				for (const [place, isIn] of places) {
					const at = [{ page: 1, rect: place }]
					expect({ mode, place, under: (await itemsUnder([item], at, { font: liberationSans, mode })).size > 0 }).toEqual({ mode, place, under: isIn })
					expect({ mode, place, found: (await addedUnder(base, bytes, at, [])).length > 0 }).toEqual({ mode, place, found: isIn })
				}
			}
		}
	})

	test('text aligned to the right, without a font of its own', async () => {
		// (Letters that Helvetica sets closer together than they're drawn.)
		const text: ExportItem = { kind: 'text', id: 't', page: 1, rect: [100, 300, 300, 390], text: 'AVAVA', fontSize: 50, color: '#000000', align: 'right' }
		const at = [{ page: 1, rect: [301, 300, 320, 390] as UserRect }]
		for (const mode of ['editable', 'flatten'] as const) {
			const { bytes } = await exportAnnotations(base, [text], { mode })
			expect((await addedUnder(base, bytes, at, [])).length).toBe(1)
			expect((await itemsUnder([text], at, { mode })).size).toBe(1)
		}
	})

	test('text sized to itself and a comment’s words, without a font of its own', async () => {
		const sized: ExportItem = { kind: 'text', id: 't', page: 1, rect: [100, 300, 240, 375], text: 'Total to pay\nYo. Yo. Ty.', fontSize: 24, color: '#000000', align: 'right', unwrapped: true }
		const said: ExportItem = { kind: 'comment', id: 'c', page: 1, at: { x: 100, y: 400 }, text: 'Yo. To. Ty. Wa. P. A. Av. Ty. Tr. Yo. To. Ty. Wa. P. A. Av.', time: '2026-01-05T10:00:00Z' }
		for (const [item, right] of [[sized, 240], [said, 302]] as const) {
			const { bytes } = await exportAnnotations(base, [item], { mode: 'flatten' })
			const found: number[] = []
			for (let past = 0; past < 25; past++) {
				const at = [{ page: 1, rect: [right + past, 300, right + past + 40, 420] as UserRect }]
				if (!(await addedUnder(base, bytes, at, [])).length) continue
				found.push(past)
				expect({ id: item.id, past, under: (await itemsUnder([item], at, { mode: 'flatten' })).size }).toEqual({ id: item.id, past, under: 1 })
			}
			// (It does go past its box, or this says nothing.)
			expect(found.length).toBeGreaterThan(2)
		}
	})

	test('a text only a picture can show, in a box narrower than a letter', async () => {
		const text: ExportItem = { kind: 'text', id: 't', page: 1, rect: [300, 300, 303, 320], text: ' 漢字', fontSize: 12, color: '#000000' }
		// (As the plugin draws it: as tall as its lines are, the space one of them.)
		const { bytes } = await exportAnnotations(base, [text], { mode: 'flatten', font: liberationSans, pictureText: async () => tallPng })
		const places = Array.from({ length: 20 }, (_, i): UserRect => [290, 240 + i * 3, 320, 243 + i * 3])
		const found = await Promise.all(places.map(async (rect) => (await addedUnder(base, bytes, [{ page: 1, rect }], [])).length > 0))
		expect(found).toContain(true)
		for (const [i, rect] of places.entries()) if (found[i]) expect([rect, (await itemsUnder([text], [{ page: 1, rect }], { mode: 'flatten', font: liberationSans })).size]).toEqual([rect, 1])
	})

	test('large type sized to itself, a little over its box', async () => {
		const text: ExportItem = { kind: 'text', id: 't', page: 1, rect: [100, 300, 300, 372], text: 'ÅÅ', fontSize: 60, color: '#000000', unwrapped: true }
		const { bytes } = await exportAnnotations(base, [text], { mode: 'flatten', font: liberationSans })
		const at = [{ page: 1, rect: [100, 372.5, 300, 400] as UserRect }]
		expect((await addedUnder(base, bytes, at, [])).length).toBe(1)
		expect((await itemsUnder([text], at, { mode: 'flatten', font: liberationSans })).size).toBe(1)
	})

	test('room for a wider font: another line than the copy has, and emoji wider than they’re tall', async () => {
		// (Its words are one line in the copy's font, by a hair.)
		const text: ExportItem & { kind: 'text' } = { kind: 'text', id: 't', page: 1, rect: [200, 300, 262, 316], text: 'mmm mm', fontSize: 12, color: '#000000' }
		const { bytes } = await exportAnnotations(base, [text], { mode: 'flatten', font: liberationSans })
		const at = [{ page: 1, rect: [200, 285, 262, 293] as UserRect }]
		expect(await addedUnder(base, bytes, at, [])).toEqual([])
		expect((await itemsUnder([text], at, { font: liberationSans, mode: 'flatten' })).size).toBe(1)
		expect(tallestPicture({ ...text, text: '🙂'.repeat(12), fontSize: 10 }, 60)).toBeCloseTo(3 * 10 * 1.4, 5)
		expect(tallestPicture({ ...text, text: '漢'.repeat(12), fontSize: 10 }, 60)).toBeCloseTo(2 * 10 * 1.4, 5)
	})

	test('cleared areas', async () => {
		const cover: ExportItem = { kind: 'cover', id: 'v', page: 1, rect: [200, 300, 300, 340], color: '#ffffff' }
		const { bytes } = await exportAnnotations(base, [cover], { mode: 'editable' })
		expect(await addedUnder(base, bytes, place, [cover])).toEqual([])
		expect(await addedUnder(base, bytes, place, [])).toHaveLength(1)
	})

	test('a copy that fails it isn’t written', async () => {
		// (Moved onto the text box while the copy is being written: after the leaving out, before the look.)
		const rect: UserRect = [60, 100, 100, 120]
		const textPicture = async () => (rect.splice(0, 4, 190, 290, 330, 350), png(2))
		const copy = await buildCopy(base, companion([on('own', 'text', 200, 300, 120, 40, { text: '漢字', fontSize: 12, angle: 30 }), mark(rect)]), options(), { ...deps, textPicture })
		expect(copy.bytes).toBeUndefined()
		expect(copy.notes).toEqual(['The redacted copy failed its check, so no copy was written'])
		expect(copy.redactionReport?.finishProblems).toEqual(['Page 1: something of yours is still in a marked place'])
	}, 60_000)
})

/** Numbers that look random and are the same each run (mulberry32). */
function randomFrom(seed: number): () => number {
	let state = seed
	return () => {
		state = (state + 0x6d2b79f5) | 0
		let t = Math.imul(state ^ (state >>> 15), 1 | state)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
	}
}

test('many layouts', async () => {
	let [leftOut, stayed] = [0, 0]
	const longLabels = { editable: 0, flatten: 0 }
	for (let seed = 1; seed <= 400; seed++) {
		const next = randomFrom(seed)
		const between = (low: number, high: number) => low + (high - low) * next()
		const one = <T>(...of: T[]): T => of[Math.floor(next() * of.length)]
		const words = () => Array.from({ length: 1 + Math.floor(next() * 12) }, () => one('Å', 'gyp', 'AVAVA', 'Yo. Ty.', 'word', 'longer-than-that', 'two\nlines', '漢字', 'WIDE', 'example.org/a-long-address/of-one-word/without-spaces', 'x\nfirst-of-its-line', 'a\ttab\tb', '1\u202f234\u202f567', 'wide\u3000space', 'soft\u00adhy\u200bphen')).join(one(' ', ' ', '\n'))
		const annotations = Array.from({ length: 8 }, (_, i): Annotation => {
			const [x, y, w, h] = [between(-60, 560), between(-40, 740), one(between(3, 30), between(10, 200)), between(8, 80)]
			const look = { stroke: '#1e1e1e', strokeWidth: one(1, 4, 12), strokeStyle: one('solid', 'dashed'), edges: one('round', 'sharp'), ...(next() < 0.5 ? { fill: '#ccccff' } : {}), ...(next() < 0.5 ? { angle: between(-180, 180) } : {}) }
			const type = one('text', 'text', 'rectangle', 'ellipse', 'diamond', 'line', 'arrow', 'stroke', 'image', 'highlight', 'closed')
			const points = Array.from({ length: 4 }, () => [between(0, w), between(0, h), 0.5])
			if (type === 'highlight') return { id: `i${i}`, type, page: 1, map: 0, color: 'yellow', style: one('highlight', 'underline', 'strike', 'squiggly'), quads: [[x, y, x + w, y + 14], [x, y - 13, x + w / 2, y + 1]], quote: { exact: '', prefix: '', suffix: '' } } as Annotation
			if (type === 'stroke') return on(`i${i}`, type, x, y, w, h, { ...look, points, size: one(1, 6) })
			if (type === 'line' || type === 'arrow') return on(`i${i}`, type, x, y, w, h, { ...look, points: points.map(([px, py]) => [px, py]), startHead: one('none', 'arrow', 'dot') })
			if (type === 'closed') return on(`i${i}`, 'line', x, y, w, h, { ...look, closed: true, points: points.map(([px, py]) => [px, py]) })
			const arc = type === 'ellipse' && next() < 0.5 ? { arcFrom: between(0, 360), arcSweep: between(20, 300), arcOpen: next() < 0.5 } : {}
			return on(`i${i}`, type, x, y, w, h, { ...look, ...arc, src: 'a.png', ...(type === 'image' || next() < 0.3 ? {} : { text: words(), autoSize: next() < 0.5, fontSize: between(6, 24), align: one('left', 'center', 'right') }) })
		})
		const comments = [comment('c', between(0, 500), between(100, 780), words().replaceAll('漢字', '?'))]
		const marks = mark(...Array.from({ length: 4 }, (): UserRect => {
			const [x, y] = [between(0, 500), between(0, 740)]
			return [x, y, x + between(4, 110), y + between(3, 50)]
		}))
		const mode = one('editable', 'flatten')
		const font = one(liberationSans, liberationSans, undefined)
		const plan = await planCopy(companion([...annotations, marks]), options({ comments, mode }), deps)
		const under = await itemsUnder(plan.items, plan.places, { font, mode })
		const items = plan.items.filter(({ id }) => !under.has(id))
		leftOut += under.size
		stayed += items.length
		longLabels[mode] += items.filter((item) => item.kind === 'text' && item.label && item.text.length > 40).length
		const { bytes } = await exportAnnotations(base, items, { mode, outside: 'grow', font, pictureText: async () => tallPng })
		expect({ seed, mode, problems: await addedUnder(base, bytes, plan.places, []) }).toEqual({ seed, mode, problems: [] })
	}
	// (Both happen often, or this says nothing.)
	expect(leftOut).toBeGreaterThan(500)
	expect(stayed).toBeGreaterThan(1400)
	expect(Math.min(longLabels.editable, longLabels.flatten)).toBeGreaterThan(60)
}, 120_000)
