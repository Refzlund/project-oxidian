import { describe, expect, test } from 'bun:test'
import { hits } from './geometry'
import type { DrawingElement } from './model'
import { isPdfPart, linkLabel, pdfPartFromPaste, pdfPartTarget } from './pdf-element'
import { holdsText } from './text-color'

describe("a PDF part's source line", () => {
	test('is the link’s alias when it has one', () => {
		expect(linkLabel('[[Paper.pdf#page=3&selection=12,0,14,30|Smith 2020, p. 3]]')).toBe('Smith 2020, p. 3')
		expect(linkLabel('![[Paper.pdf#page=3|  Figure 2  ]]')).toBe('Figure 2')
	})

	test("is the file's name and page without one", () => {
		expect(linkLabel('[[Papers/Paper.pdf#page=3&rect=72,640,410,652]]')).toBe('Paper, p. 3')
		expect(linkLabel('[[Paper.pdf#rect=72,640,410,652&page=12]]')).toBe('Paper, p. 12')
		expect(linkLabel('[[Paper.pdf]]')).toBe('Paper')
		// (An empty alias is no alias, nor is an embed's size.)
		expect(linkLabel('[[Paper.pdf#page=2|]]')).toBe('Paper, p. 2')
		expect(linkLabel('[[Paper.pdf#page=2|300]]')).toBe('Paper, p. 2')
		expect(linkLabel('[[Paper.pdf#page=2|300x200]]')).toBe('Paper, p. 2')
	})

	test('a Markdown link (a vault without wikilinks) reads as a wikilink does', () => {
		// As *Copy quote* writes it there (`view/link-format.ts`), the alias escaped by `escapeQuoted`.
		expect(linkLabel('[Halliday, Physics, p. 3](Physics.pdf#page=3&selection=12,0,14,30&id=q7k2m9xa)')).toBe('Halliday, Physics, p. 3')
		expect(linkLabel(' [Smith \\[ed.\\] 2020, p. 3](Paper.pdf#page=3) ')).toBe('Smith [ed.] 2020, p. 3')
		expect(linkLabel('![](Papers/My%20Paper.pdf#page=4&rect=1,2,3,4)')).toBe('My Paper, p. 4')
		expect(linkLabel('[Fig](<My Paper.pdf#page=2>)')).toBe('Fig')
	})

	test("text that isn't one link to a PDF is shown as it's written", () => {
		expect(linkLabel(' Smith, p. 3 ')).toBe('Smith, p. 3')
		expect(linkLabel('')).toBe('')
	})
})

describe('PDF parts on the canvas', () => {
	const region: DrawingElement = { id: 'p', type: 'pdf', x: 0, y: 0, w: 300, h: 100, link: '[[Paper.pdf#page=3&rect=1,2,3,4]]' }
	const quote: DrawingElement = { id: 'q', type: 'quote', x: 0, y: 200, w: 300, h: 80, text: 'A passage.', link: '[[Paper.pdf#page=3|Smith]]' }

	test('are picked anywhere on them, as pictures are, not only by an outline they never draw', () => {
		expect(hits(region, { x: 150, y: 50 })).toBe(true)
		expect(hits(quote, { x: 150, y: 240 })).toBe(true)
		expect(hits(region, { x: 400, y: 50 })).toBe(false)
	})

	test("aren't texts to edit or format: their words are the passage's", () => {
		expect(isPdfPart(region) && isPdfPart(quote)).toBe(true)
		expect(isPdfPart({ id: 't', type: 'text', x: 0, y: 0, w: 10, h: 10, text: 'Mine' })).toBe(false)
		expect(holdsText(region) || holdsText(quote)).toBe(false)
	})
})

describe('pasting a PDF part into a drawing', () => {
	test('a region embed becomes a `pdf` element at its actual size', () => {
		expect(pdfPartFromPaste('![[Paper.pdf#page=3&rect=72,300,410,460]]')).toEqual({ type: 'pdf', link: '[[Paper.pdf#page=3&rect=72,300,410,460]]', w: 451, h: 213 })
		// No wider than a pasted page; the shape kept.
		const wide = pdfPartFromPaste('  ![[Paper.pdf#page=1&rect=0,0,600,100|Fig]]\n')
		expect(wide).toEqual({ type: 'pdf', link: '[[Paper.pdf#page=1&rect=0,0,600,100|Fig]]', w: 480, h: 80 })
	})

	test('a page embed, a letter page in shape; a Markdown embed too', () => {
		expect(pdfPartFromPaste('![[Paper.pdf#page=3]]')).toEqual({ type: 'pdf', link: '[[Paper.pdf#page=3]]', w: 480, h: 621 })
		expect(pdfPartFromPaste('![Fig](Paper.pdf#page=2&rect=0,0,72,72)')).toMatchObject({ type: 'pdf', link: '[Fig](Paper.pdf#page=2&rect=0,0,72,72)', w: 96, h: 96 })
	})

	test('a quote callout with its source becomes a `quote` element, the link kept with its alias', () => {
		const part = pdfPartFromPaste('> [!quote]\n> Energy is conserved\n> in every closed system.\n> — [[Physics.pdf#page=3&selection=12,0,14,30&id=q7|Halliday, *Physics*, p. 3]]\n')
		expect(part).toMatchObject({ type: 'quote', text: 'Energy is conserved\nin every closed system.', link: '[[Physics.pdf#page=3&selection=12,0,14,30&id=q7|Halliday, *Physics*, p. 3]]', w: 320 })
	})

	test('anything else pastes as it did', () => {
		expect(pdfPartFromPaste('[[Paper.pdf#page=3]]')).toBeNull()
		expect(pdfPartFromPaste('![[Budget#Spending]]')).toBeNull()
		expect(pdfPartFromPaste('![[Photo.png]]')).toBeNull()
		expect(pdfPartFromPaste('> [!note]\n> Words\n> — [[Paper.pdf#page=3]]')).toBeNull()
		expect(pdfPartFromPaste('> [!quote]\n> Words\n> — [[Some note]]')).toBeNull()
		expect(pdfPartFromPaste('Before\n> [!quote]\n> Words\n> — [[Paper.pdf#page=3]]')).toBeNull()
		expect(pdfPartFromPaste('> [!quote]\n> Words\n> — [[Paper.pdf#page=3]]\n\nAfter')).toBeNull()
	})
})

describe('where a PDF part opens', () => {
	test('its link’s path and subpath', () => {
		expect(pdfPartTarget('[[Papers/Paper.pdf#page=3&rect=1,2,3,4|Fig. 2]]')).toBe('Papers/Paper.pdf#page=3&rect=1,2,3,4')
		expect(pdfPartTarget('[Fig](Paper%20One.pdf#page=2)')).toBe('Paper One.pdf#page=2')
		expect(pdfPartTarget('[[Note]]')).toBeNull()
	})
})
