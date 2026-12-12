import { describe, expect, test } from 'bun:test'
import { moveBy } from './edit'
import { hits } from './geometry'
import type { DrawingElement } from './model'
import { isPdfPart, linkLabel } from './pdf-element'
import { holdsText } from './text-color'

describe("a PDF part's source line", () => {
	test('is the link’s alias when it has one', () => {
		expect(linkLabel('[[Paper.pdf#page=3&selection=12,0,14,30|Smith 2020, p. 3]]')).toBe('Smith 2020, p. 3')
		expect(linkLabel('![[Paper.pdf#page=3|  Figure 2  ]]')).toBe('Figure 2')
	})

	test("is the file's name and page without one", () => {
		expect(linkLabel('[[Papers/Paper.pdf#page=3&rect=72,640,410,652]]')).toBe('Paper, page 3')
		expect(linkLabel('[[Paper.pdf#rect=72,640,410,652&page=12]]')).toBe('Paper, page 12')
		expect(linkLabel('[[Paper.pdf]]')).toBe('Paper')
		// (An empty alias is no alias.)
		expect(linkLabel('[[Paper.pdf#page=2|]]')).toBe('Paper, page 2')
	})

	test("a link that isn't a wikilink is shown as it's written", () => {
		expect(linkLabel(' [Smith](Paper.pdf#page=3) ')).toBe('[Smith](Paper.pdf#page=3)')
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

	test('move as any box does, keeping their source', () => {
		const [moved] = moveBy([quote], new Set(['q']), 40, 10)
		expect(moved).toEqual({ ...quote, x: 40, y: 210 })
	})
})
