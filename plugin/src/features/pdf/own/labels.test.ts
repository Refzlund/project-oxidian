import { describe, expect, test } from 'bun:test'
import { labelOf, pageForLabel, pageLabelsOf } from './labels'

describe('pageLabelsOf', () => {
	test('a book’s front matter keeps its own numbering', () => {
		expect(pageLabelsOf(['i', 'ii', '1', '2'], 4)).toEqual(['i', 'ii', '1', '2'])
	})

	test('labels that only repeat the page numbers, none, or the wrong count are no labels', () => {
		expect(pageLabelsOf(['1', '2', '3'], 3)).toBeNull()
		expect(pageLabelsOf(['', '2', ''], 3)).toBeNull()
		expect(pageLabelsOf(null, 3)).toBeNull()
		expect(pageLabelsOf(['i', 'ii'], 3)).toBeNull()
	})

	test('labels are trimmed; a page without one keeps an empty one', () => {
		expect(pageLabelsOf([' A-1 ', 7, 'A-3'], 3)).toEqual(['A-1', '', 'A-3'])
	})
})

describe('labelOf', () => {
	test('a page reads as its label, or its number without one', () => {
		const labels = ['i', '', '1']
		expect([1, 2, 3].map((page) => labelOf(labels, page))).toEqual(['i', '2', '1'])
		expect(labelOf(null, 4)).toBe('4')
	})
})

describe('pageForLabel', () => {
	const labels = ['i', 'ii', 'iii', '1', '2', 'A-1']

	test('a label goes to its page, in any case', () => {
		expect([pageForLabel(labels, 'ii', 6), pageForLabel(labels, ' A-1 ', 6), pageForLabel(labels, 'III', 6)]).toEqual([2, 6, 3])
	})

	test('a label wins over the page number it spells: "2" is the page labelled 2', () => {
		expect(pageForLabel(labels, '2', 6)).toBe(5)
	})

	test('otherwise a page number; nothing for what names no page', () => {
		expect(pageForLabel(labels, '6', 6)).toBe(6)
		expect([pageForLabel(labels, '7', 6), pageForLabel(labels, 'iv', 6), pageForLabel(labels, '', 6)]).toEqual([null, null, null])
		expect(pageForLabel(null, '3', 6)).toBe(3)
	})
})

describe("a PDF's page labels are its text", () => {
	test('one plain line each: line breaks and control characters are spaces, direction controls go', () => {
		expect(pageLabelsOf(['i', 'iv\r<img src="https://example.invalid/l.png">', '\u202Eii'], 3)).toEqual(['i', 'iv <img src="https://example.invalid/l.png">', 'ii'])
	})
})
