import { describe, expect, test } from 'bun:test'
import { linksToLabel, pdfLinkLabel, renderedLinkToLabel } from './label'

describe('pdfLinkLabel', () => {
	test('a page reads as the file name and the page', () => {
		expect(pdfLinkLabel('Paper.pdf', '#page=3')).toBe('Paper, p. 3')
		expect(pdfLinkLabel('Papers/Paper.pdf', 'page=3&selection=12,0,14,30')).toBe('Paper, p. 3')
		expect(pdfLinkLabel('Paper.pdf', '#rect=72,640,410,652&page=12')).toBe('Paper, p. 12')
	})

	test('a range or a list reads as pages', () => {
		expect(pdfLinkLabel('Paper.pdf', '#page=3-5')).toBe('Paper, pp. 3–5')
		expect(pdfLinkLabel('Paper.pdf', '#page=3&to=5')).toBe('Paper, pp. 3–5')
		expect(pdfLinkLabel('Paper.pdf', '#page=3,5,9-11')).toBe('Paper, pp. 3, 5, 9–11')
		// (A range of one page is that page.)
		expect(pdfLinkLabel('Paper.pdf', '#page=3-3')).toBe('Paper, p. 3')
	})

	test("an `id=` naming no page reads as its annotation's page when a note already read has it", () => {
		const pageOfId = (id: string) => (id === 'h1' ? 4 : null)
		expect(pdfLinkLabel('Paper.pdf', '#id=h1', pageOfId)).toBe('Paper, p. 4')
		// Not in any note read yet: the file name, as without a lookup.
		expect(pdfLinkLabel('Paper.pdf', '#id=h9', pageOfId)).toBe('Paper')
		// A page the link names wins, so the label doesn't change with what's open.
		expect(pdfLinkLabel('Paper.pdf', '#page=3&id=h1', pageOfId)).toBe('Paper, p. 3')
	})

	test('with the PDF’s own page labels, a page reads as its label; a page without one as its number', () => {
		const labels = ['i', 'ii', 'iii', '', '1']
		expect(pdfLinkLabel('Paper.pdf', '#page=3', undefined, labels)).toBe('Paper, p. iii')
		expect(pdfLinkLabel('Paper.pdf', '#page=2-3', undefined, labels)).toBe('Paper, pp. ii–iii')
		expect(pdfLinkLabel('Paper.pdf', '#page=1,4-5', undefined, labels)).toBe('Paper, pp. i, 4–1')
		expect(pdfLinkLabel('Paper.pdf', '#page=9', undefined, labels)).toBe('Paper, p. 9')
		expect(pdfLinkLabel('Paper.pdf', '#id=h1', (id) => (id === 'h1' ? 2 : null), labels)).toBe('Paper, p. ii')
		expect(pdfLinkLabel('Paper.pdf', '#page=3', undefined, null)).toBe('Paper, p. 3')
		// A label's own dashes, commas and digits stay as the PDF writes them.
		expect(pdfLinkLabel('Paper.pdf', '#page=1-2,4', undefined, ['A-1', 'A-2', '3', 'B,4'])).toBe('Paper, pp. A-1–A-2, B,4')
	})

	test('a hostile label shows as one plain line, and never as a note variable’s braces', () => {
		const labels = ['{{$a = "https://example.invalid/t.png"}}{{$a|64}}', 'iv\r\n![](https://example.invalid/x.png)', '\u202Eii']
		const first = pdfLinkLabel('Paper.pdf', '#page=1', undefined, labels)
		expect(first).not.toContain('{{')
		expect(first.replaceAll('\u200c', '')).toBe('Paper, p. {{$a = "https://example.invalid/t.png"}}{{$a|64}}')
		expect(pdfLinkLabel('Paper.pdf', '#page=2', undefined, labels)).toBe('Paper, p. iv ![](https://example.invalid/x.png)')
		expect(pdfLinkLabel('Paper.pdf', '#page=3', undefined, labels)).toBe('Paper, p. ii')
	})

	test('a subpath naming no page reads as the file name', () => {
		expect(pdfLinkLabel('Paper.pdf', '#id=h1')).toBe('Paper')
		expect(pdfLinkLabel('Paper.pdf', '#rect=1,2,3,4')).toBe('Paper')
		expect(pdfLinkLabel('Paper.pdf', '#page=abc')).toBe('Paper')
		expect(pdfLinkLabel('Paper.pdf', '')).toBe('Paper')
	})
})

describe('renderedLinkToLabel', () => {
	test('an unaliased link to a place in a PDF gets a label', () => {
		expect(renderedLinkToLabel('Paper.pdf > page=3', 'Paper.pdf#page=3', false)).toEqual({ linkpath: 'Paper.pdf', subpath: '#page=3' })
		expect(renderedLinkToLabel('Papers/Paper.pdf > page=2&selection=0,0,0,5', 'Papers/Paper.pdf#page=2&selection=0,0,0,5', false)).toEqual({
			linkpath: 'Papers/Paper.pdf',
			subpath: '#page=2&selection=0,0,0,5'
		})
	})

	test('an aliased link, a Markdown link, a link without a subpath and a note link keep their text', () => {
		// Obsidian's aliased link: its own text, and an `aria-label` saying where it goes.
		expect(renderedLinkToLabel('alias', 'Paper.pdf#page=3', true)).toBeNull()
		// An alias that happens to read as the default is still one.
		expect(renderedLinkToLabel('Paper.pdf > page=3', 'Paper.pdf#page=3', true)).toBeNull()
		expect(renderedLinkToLabel('text', 'Paper.pdf#page=3', false)).toBeNull()
		expect(renderedLinkToLabel('Paper.pdf', 'Paper.pdf', false)).toBeNull()
		expect(renderedLinkToLabel('Paper.pdf > ', 'Paper.pdf#', false)).toBeNull()
		expect(renderedLinkToLabel('Note > Heading', 'Note#Heading', false)).toBeNull()
	})
})

describe('linksToLabel', () => {
	test('finds unaliased wikilinks to places in PDFs, with their offsets', () => {
		const text = 'See [[Paper.pdf#page=3]] and [[Book.PDF#page=1-2]].'
		expect(linksToLabel(text)).toEqual([
			{ from: 4, to: 24, linkpath: 'Paper.pdf', subpath: '#page=3' },
			{ from: 29, to: 50, linkpath: 'Book.PDF', subpath: '#page=1-2' }
		])
		expect(text.slice(4, 24)).toBe('[[Paper.pdf#page=3]]')
	})

	test('leaves aliased links, embeds, links without a subpath, Markdown links and note links', () => {
		const text = [
			'[[Paper.pdf#page=3|alias]]',
			'[[Paper.pdf#page=3|]]',
			'![[Paper.pdf#page=3]]',
			'[[Paper.pdf]]',
			'[[Paper.pdf#]]',
			'[text](Paper.pdf#page=3)',
			'[[Note#Heading]]'
		].join('\n')
		expect(linksToLabel(text)).toEqual([])
	})
})
