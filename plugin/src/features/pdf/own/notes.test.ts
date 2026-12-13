import { describe, expect, test } from 'bun:test'
import { ownNotesOf, type PdfAnnotationData } from './notes'

const note = (extra: Partial<PdfAnnotationData>): PdfAnnotationData => ({ id: '10R', subtype: 'Text', rect: [500, 700, 520, 720], contentsObj: { str: 'Check this' }, ...extra })

describe('ownNotesOf', () => {
	test('a comment with its words, author and colour, at its place', () => {
		const [found] = ownNotesOf(3, [note({ titleObj: { str: 'Ann ' }, color: new Uint8ClampedArray([255, 204, 0]) })])
		expect(found).toEqual({ id: 'pdf:10R', page: 3, rect: [500, 700, 520, 720], text: 'Check this', order: 0, annotation: '10R', author: 'Ann', color: '#ffcc00' })
	})

	test('highlights and shapes with a note count; links, fields, pop-ups and wordless ones don’t', () => {
		const annotations = [
			note({ id: '1R', subtype: 'Highlight' }),
			note({ id: '2R', subtype: 'Link' }),
			note({ id: '3R', subtype: 'Widget' }),
			note({ id: '4R', subtype: 'Popup' }),
			note({ id: '5R', contentsObj: { str: '  ' } }),
			note({ id: '6R', contentsObj: undefined }),
			note({ id: '7R', rect: undefined })
		]
		expect(ownNotesOf(1, annotations).map((n) => n.annotation)).toEqual(['1R'])
	})

	test('replies take their comment’s place, in the order written', () => {
		const annotations = [note({ id: '1R' }), note({ id: '2R', rect: [0, 0, 1, 1], inReplyTo: '1R', contentsObj: { str: 'Agreed' } }), note({ id: '3R', rect: [0, 0, 1, 1], inReplyTo: '1R', contentsObj: { str: 'Done' } })]
		expect(ownNotesOf(1, annotations).map((n) => [n.text, n.order, n.rect])).toEqual([
			['Check this', 0, [500, 700, 520, 720]],
			['Agreed', 1, [500, 700, 520, 720]],
			['Done', 2, [500, 700, 520, 720]]
		])
	})

	test('a reply to something not on the page stays where it is', () => {
		expect(ownNotesOf(1, [note({ id: '2R', inReplyTo: '99R' })])[0]).toMatchObject({ order: 0, rect: [500, 700, 520, 720] })
	})
})
