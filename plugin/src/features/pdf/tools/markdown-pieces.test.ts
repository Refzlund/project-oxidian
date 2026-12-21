import { describe, expect, test } from 'bun:test'
import { pdfToMarkdown, type PageText, type TextItem } from '../convert/markdown'
import type { PieceAnnotation } from '../core/pieces'
import type { Annotation, UserRect } from '../core/types'
import { pictureShown, withMovedParts } from './markdown-pieces'

/** A line of 12 pt text, 6 points a letter. */
const line = (str: string, x: number, y: number): TextItem => ({ str, transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, fontName: 'f', hasEOL: true })

const piece = (rect: UserRect, x: number, y: number, extra: Partial<PieceAnnotation> = {}): PieceAnnotation => ({ id: 'p1', type: 'piece', page: 1, map: 0, x, y, w: rect[2] - rect[0], h: rect[3] - rect[1], from: { page: 1, map: 0, rect }, paper: '#ffffff', ...extra })

const cover = (rect: UserRect): Annotation => ({ id: 'c1', type: 'cover', page: 1, map: 0, rect, paper: '#ffffff' }) as unknown as Annotation

const pages: PageText[] = [
	{
		items: [line('First line here.', 72, 700), line('Second line here.', 72, 600), line('Third line here.', 72, 500)],
		links: [{ rect: [72, 695, 108, 712], url: 'https://example.com' }],
		images: [{ name: 'Figure.png', x: 300, y: 720, width: 50, height: 40 }]
	},
	{ items: [line('Another page.', 72, 700)] }
]
const moved: UserRect = [70, 670, 360, 725]

/** The words of a page, top to bottom. */
const words = ({ items }: PageText) =>
	[...items]
		.filter((item) => item.str.trim())
		.sort((a, b) => b.transform[5] - a.transform[5])
		.map((item) => item.str)

describe('moved parts in PDF to Markdown', () => {
	test('nothing moved: the pages as they are', () => {
		expect(withMovedParts(pages, [])).toEqual(pages)
	})

	test('words, links and pictures are where the part is now, and read there', () => {
		const [first] = withMovedParts(pages, [piece(moved, 70, 520)])
		expect(words(first)).toEqual(['Second line here.', 'First line here.', 'Third line here.'])
		expect(first.links).toContainEqual({ rect: [72, 545, 108, 562], url: 'https://example.com' })
		expect(first.images).toEqual([{ name: 'Figure.png', x: 300, y: 570, width: 50, height: 40 }])
		const note = pdfToMarkdown([first])
		expect(note.indexOf('Second line')).toBeLessThan(note.indexOf('line here.', note.indexOf('Second line') + 20))
		expect(note.match(/First/g)).toHaveLength(1)
		expect(note.match(/Figure\.png/g)).toHaveLength(1)
	})

	test('onto another page; with the original showing too, in both places', () => {
		const [first, second] = withMovedParts(pages, [piece(moved, 70, 100, { page: 2 })])
		expect(words(first)).toEqual(['Second line here.', 'Third line here.'])
		expect(first.images).toEqual([])
		expect(words(second)).toEqual(['Another page.', 'First line here.'])
		const both = withMovedParts(pages, [piece(moved, 70, 100, { page: 2, original: true })])
		expect(words(both[0])).toContain('First line here.')
		expect(words(both[1])).toContain('First line here.')
	})

	test('what is cleared in the part isn’t in it, and a picture shown nowhere isn’t saved', () => {
		const annotations = [piece(moved, 70, 100, { page: 2 }), cover([290, 670, 360, 725])]
		const [, second] = withMovedParts(pages, annotations)
		expect(words(second)).toEqual(['Another page.', 'First line here.'])
		expect(second.images).toEqual([])
		expect(pictureShown(1, [300, 680, 350, 720], annotations)).toBe(false)
		expect(pictureShown(1, [300, 680, 350, 720], annotations.slice(0, 1))).toBe(true)
		// (A picture under a cleared area, with nothing moved, is in the note as before.)
		expect(pictureShown(1, [300, 680, 350, 720], annotations.slice(1))).toBe(true)
		expect(pictureShown(2, [300, 680, 350, 720], annotations)).toBe(true)
	})

	test('a page’s own picture (a scan, saved whole) stays on it', () => {
		const scan: PageText = { items: [], images: [{ name: 'Scan.jpg', y: 792 }] }
		expect(withMovedParts([scan], [piece([0, 0, 612, 792], 0, 0)])[0].images).toEqual([{ name: 'Scan.jpg', y: 792 }])
	})
})
