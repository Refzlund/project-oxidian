import { describe, expect, test } from 'bun:test'
import type { Annotation, Companion, PageGeometry } from '../core/types'
import { hasMarks, layerOf, pageMarks, placedAnnotations } from './layers'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const quote = { exact: 'x', prefix: '', suffix: '' }

const highlight: Annotation = { id: 'h1', type: 'highlight', page: 3, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote }
const underline: Annotation = { id: 'h2', type: 'highlight', page: 3, map: 0, color: 'red', style: 'underline', quads: [[72, 600, 200, 612]], quote }
const stroke = { id: 's1', type: 'stroke', page: 3, map: 0, x: 100, y: 500, w: 50, h: 20, points: [[0, 0, 0.5], [50, 20, 0.5]], size: 2 } as unknown as Annotation
const box = { id: 'r1', type: 'rectangle', page: 3, map: 0, x: 10, y: 10, w: 40, h: 30 } as unknown as Annotation
const text = { id: 't1', type: 'text', page: 3, map: 0, x: 300, y: 300, w: 100, h: 20, text: 'Note' } as unknown as Annotation
const cover: Annotation = { id: 'c1', type: 'cover', page: 3, map: 0, rect: [0, 0, 100, 50], paper: '#ffffff' }
const bookmark: Annotation = { id: 'b1', type: 'bookmark', page: 3, map: 0, name: 'Method', y: 692 }
const anchor: Annotation = { id: 'q1', type: 'quote', page: 3, map: 0, quads: [[1, 2, 3, 4]], quote }
const all = new Set(['highlights', 'ink', 'shapes', 'text', 'comments', 'bookmarks', 'covers'] as const)

describe('the embed layer of each annotation', () => {
	test('PDF kinds by name; quote anchors, redactions and form values in none', () => {
		expect([highlight, cover, bookmark].map(layerOf)).toEqual(['highlights', 'covers', 'bookmarks'])
		expect(layerOf(anchor)).toBeNull()
		expect(layerOf({ id: 'x', type: 'redaction', page: 1, map: 0, rects: [] })).toBeNull()
		expect(layerOf({ id: 'f', type: 'field', page: 1, map: 0, name: 'n', value: 'v' })).toBeNull()
	})

	test('drawing elements: strokes are ink, text boxes and snippets text, the rest shapes', () => {
		expect([stroke, text, box].map(layerOf)).toEqual(['ink', 'text', 'shapes'])
		expect(layerOf({ id: 'i', type: 'image', page: 1, map: 0, x: 0, y: 0, w: 1, h: 1 } as unknown as Annotation)).toBe('text')
		expect(layerOf({ id: 'a', type: 'arrow', page: 1, map: 0, x: 0, y: 0, w: 1, h: 1 } as unknown as Annotation)).toBe('shapes')
	})
})

describe("a page's marks as shown", () => {
	test('a part moved elsewhere is on the cleared areas’ layer: on its page as an element, its original covered on the page it’s from', () => {
		const part = { id: 'p1', type: 'piece', page: 4, map: 0, x: 72, y: 300, w: 100, h: 20, from: { page: 3, map: 0, rect: [72, 640, 172, 660] }, paper: '#f4ecd8' } as unknown as Annotation
		const cleared: Annotation = { id: 'c2', type: 'cover', page: 3, map: 0, rect: [0, 600, 100, 650], paper: '#ffffff' }
		expect(layerOf(part)).toBe('covers')
		const from = pageMarks([part], 3, letter, all)
		expect(from.covers).toEqual([{ id: 'p1', box: { x: 72, y: 132, w: 100, h: 20 }, paper: '#f4ecd8' }])
		expect({ elements: from.elements, pieces: from.pieces, shown: hasMarks(from) }).toEqual({ elements: [], pieces: undefined, shown: true })

		const on = pageMarks([part, cleared], 4, letter, all)
		expect(on.covers).toEqual([])
		expect(on.elements).toMatchObject([{ id: 'p1', x: 72, y: 472, w: 100, h: 20 }])
		// (What's cleared where it came from is cleared in it.)
		expect(on.pieces?.get('p1')).toEqual({ page: 3, rect: [72, 640, 172, 660], paper: '#f4ecd8', blanks: [{ rect: [72, 640, 100, 650], color: '#ffffff' }], redacted: [] })

		expect(pageMarks([{ ...part, original: true } as Annotation], 3, letter, all).covers).toEqual([])
		const without = new Set([...all].filter((layer) => layer !== 'covers'))
		for (const page of [3, 4]) expect(hasMarks(pageMarks([part], page, letter, without))).toBe(false)
	})

	test('a moved part made in today’s numbering from a page numbered before (pasted after pages were organised) follows its page', () => {
		const part = { id: 'p1', type: 'piece', page: 1, map: 1, x: 0, y: 0, w: 10, h: 10, from: { page: 1, map: 0, rect: [0, 0, 10, 10] }, paper: '#ffffff' } as unknown as Annotation
		const header = { version: 1, pageMap: 1, remaps: [{ id: 'r', from: 0, to: 1, pages: [2, 1], sha256: 'x' }] } as never
		expect(placedAnnotations({ header, annotations: [part] })).toEqual([{ ...part, from: { page: 2, map: 1, rect: [0, 0, 10, 10] } } as unknown as Annotation])
	})

	test('highlights land where the page shows their text, each line its own box', () => {
		const marks = pageMarks([highlight, underline], 3, letter, all)
		expect(marks.highlights).toEqual([
			{ id: 'h1', box: { x: 72, y: 140, w: 338, h: 12 }, color: 'yellow', style: 'highlight' },
			{ id: 'h2', box: { x: 72, y: 180, w: 128, h: 12 }, color: 'red', style: 'underline' }
		])
	})

	test('drawing elements are flipped into y-down as rigid shapes', () => {
		const [el] = pageMarks([stroke], 3, letter, all).elements
		// The box's centre (125, 510) user → (125, 282) shown; the points mirrored inside the box.
		expect(el).toMatchObject({ x: 100, y: 272, w: 50, h: 20, points: [[0, 20, 0.5], [50, 0, 0.5]] })
	})

	test('covers keep their paper; bookmarks become a height on the page', () => {
		const marks = pageMarks([cover, bookmark], 3, letter, all)
		expect(marks.covers).toEqual([{ id: 'c1', box: { x: 0, y: 742, w: 100, h: 50 }, paper: '#ffffff' }])
		expect(marks.bookmarks).toEqual([{ id: 'b1', name: 'Method', edge: 'right', at: 100 }])
	})

	test('on a page turned a quarter, a bookmark’s height runs up the screen: flagged at the top edge', () => {
		const turned: PageGeometry = { ...letter, rotate: 90 }
		// User (x, y) → display (y, x): height 692 is 692 across.
		expect(pageMarks([bookmark], 3, turned, all).bookmarks).toEqual([{ id: 'b1', name: 'Method', edge: 'top', at: 692 }])
		expect(pageMarks([bookmark], 3, { ...letter, rotate: 270 }, all).bookmarks).toEqual([{ id: 'b1', name: 'Method', edge: 'top', at: 100 }])
		expect(pageMarks([bookmark], 3, { ...letter, rotate: 180 }, all).bookmarks).toEqual([{ id: 'b1', name: 'Method', edge: 'right', at: 692 }])
	})

	test('only the shown layers, only this page', () => {
		const marks = pageMarks([highlight, stroke, box, text, cover, bookmark, anchor, { ...highlight, id: 'h9', page: 4 }], 3, letter, new Set(['ink', 'bookmarks'] as const))
		expect(marks.highlights).toEqual([])
		expect(marks.covers).toEqual([])
		expect(marks.elements.map((e) => e.id)).toEqual(['s1'])
		expect(marks.bookmarks.map((b) => b.id)).toEqual(['b1'])
		expect(hasMarks(pageMarks([highlight], 3, letter, new Set()))).toBe(false)
	})
})

describe('annotations from an older page numbering', () => {
	const companion = (annotations: Annotation[]): Pick<Companion, 'header' | 'annotations'> => ({
		header: { version: 1, pageMap: 1, remaps: [{ id: 'r', from: 0, to: 1, pages: [2, null, 1], sha256: 'x' }] },
		annotations
	})

	test('are brought forward; one whose page was deleted is drawn nowhere', () => {
		const placed = placedAnnotations(companion([{ ...highlight, page: 1, map: 0 }, { ...highlight, id: 'gone', page: 2, map: 0 }, { ...highlight, id: 'now', page: 1, map: 1 }]))
		expect(placed.map((a) => [a.id, a.page, a.map])).toEqual([
			['h1', 2, 1],
			['now', 1, 1]
		])
	})
})
