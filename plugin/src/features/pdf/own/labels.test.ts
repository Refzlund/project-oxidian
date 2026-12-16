import { describe, expect, test } from 'bun:test'
import type { CompanionHeader } from '../core/types'
import { keptLabelsLimit, labelOf, pageForLabel, pageLabelsOf, storedPageLabels, withPageLabels } from './labels'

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

describe('the labels a companion note keeps for its PDF', () => {
	const header = (extra: Partial<CompanionHeader> = {}): CompanionHeader => ({ version: 1, pageMap: 0, remaps: [], sha256: 'abc', pages: 3, ...extra })

	test('read back for the PDF the note is placed against', () => {
		expect(storedPageLabels(header({ pageLabels: { sha256: 'abc', labels: ['i', 'ii', '1'] } }))).toEqual(['i', 'ii', '1'])
	})

	test('another version of the PDF\u2019s, the wrong count, a broken field, or plain numbers are no labels', () => {
		// A page tool or a new version of the PDF changed the header's PDF since they were read.
		expect(storedPageLabels(header({ pageLabels: { sha256: 'old', labels: ['i', 'ii', '1'] } }))).toBeNull()
		expect(storedPageLabels(header({ pageLabels: { sha256: 'abc', labels: ['i', 'ii'] } }))).toBeNull()
		expect(storedPageLabels(header({ pageLabels: 'i, ii, 1' as never }))).toBeNull()
		expect(storedPageLabels(header({ pageLabels: { sha256: 'abc', labels: ['1', '2', '3'] } }))).toBeNull()
		expect(storedPageLabels(header())).toBeNull()
		// A header that records no PDF can't say whose they are.
		expect(storedPageLabels(header({ sha256: undefined, pageLabels: { labels: ['i', 'ii', '1'] } }))).toBeNull()
	})

	test('labels too long to keep in a note are not kept (one long prefix a PDF gives every page)', () => {
		const long = ['x'.repeat(keptLabelsLimit / 2), 'y'.repeat(keptLabelsLimit / 2), '1']
		expect('pageLabels' in withPageLabels(header(), long)).toBe(false)
		expect('pageLabels' in withPageLabels(withPageLabels(header(), ['i', 'ii', '1']), long)).toBe(false)
		const most = ['x'.repeat(keptLabelsLimit - 13), 'ii', '1']
		expect(JSON.stringify(most).length).toBe(keptLabelsLimit)
		expect(withPageLabels(header(), most).pageLabels?.labels).toEqual(most)
		expect('pageLabels' in withPageLabels(header(), [`${most[0]}x`, 'ii', '1'])).toBe(false)
	})

	test('a note\u2019s labels are the PDF\u2019s text all the same (a note can be edited, or come from another device): one plain line each', () => {
		const hostile = ['{{$a = 1}}', 'iv\r\n<img src="https://example.invalid/l.png">', '\u202Eii']
		expect(storedPageLabels(header({ pageLabels: { sha256: 'abc', labels: hostile } }))).toEqual(['{{$a = 1}}', 'iv <img src="https://example.invalid/l.png">', 'ii'])
	})

	test('remembered with the PDF they were read from; the same labels change nothing; none clears them', () => {
		const before = header()
		const kept = withPageLabels(before, ['i', 'ii', '1'])
		expect(kept.pageLabels).toEqual({ sha256: 'abc', labels: ['i', 'ii', '1'] })
		expect(withPageLabels(kept, ['i', 'ii', '1'])).toBe(kept)
		expect(withPageLabels(before, null)).toBe(before)
		const cleared = withPageLabels(kept, null)
		expect('pageLabels' in cleared).toBe(false)
		// A new version of the PDF with the same labels: remembered again, for it.
		expect(withPageLabels({ ...kept, sha256: 'new' }, ['i', 'ii', '1']).pageLabels).toEqual({ sha256: 'new', labels: ['i', 'ii', '1'] })
	})
})
