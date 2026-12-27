import { describe, expect, test } from 'bun:test'
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib'
import type { Annotation, UserRect } from '../core/types'
import type { PageText } from '../render/page-text'
import { pageTextsOf } from '../write/pdfjs-in-tests'
import { countsByPage, marksFor, matchLimit, pagesShowing, previewLine, searchPages, unmarkedWords } from './redact-search'

const texts = ['Jane Doe wrote to\nJANE DOE.', 'Nothing here', 'Account 1234-5678, jane doe']

describe('searching', () => {
	test('words are found as Find finds them: without case, across a line break', () => {
		expect(searchPages(texts, { query: 'jane doe', mode: 'words', ignoreCase: false }).matches.map((m) => m.page)).toEqual([1, 1, 3])
		expect(searchPages(texts, { query: 'wrote to JANE', mode: 'words', ignoreCase: false }).matches).toHaveLength(1)
	})

	test('a pattern, with or without case', () => {
		expect(searchPages(texts, { query: '\\d{4}-\\d{4}', mode: 'pattern', ignoreCase: false }).matches).toEqual([{ page: 3, start: 8, end: 17 }])
		expect(searchPages(texts, { query: 'jane', mode: 'pattern', ignoreCase: false }).matches).toHaveLength(1)
		expect(searchPages(texts, { query: 'jane', mode: 'pattern', ignoreCase: true }).matches).toHaveLength(3)
	})

	test('a pattern that can’t be read says why, in words; a blank query finds nothing', () => {
		expect(searchPages(texts, { query: '(a)\\1', mode: 'pattern', ignoreCase: false })).toEqual({ matches: [], error: expect.stringContaining('aren\'t supported') })
		expect(searchPages(texts, { query: '  ', mode: 'pattern', ignoreCase: false })).toEqual({ matches: [] })
	})

	test('too many matches stop at the limit and say so; a costly pattern stops at its budget', () => {
		const many = searchPages(['a '.repeat(matchLimit + 10)], { query: 'a', mode: 'words', ignoreCase: false })
		expect([many.matches.length, many.stopped]).toEqual([matchLimit, 'limit'])
		expect(searchPages(['a'.repeat(3000)], { query: '(a|aa)*b', mode: 'pattern', ignoreCase: false }, 1000).stopped).toBe('budget')
	})
})

test('the preview counts matches by page', () => {
	const matches = [
		{ page: 3, start: 0, end: 1 },
		{ page: 1, start: 0, end: 1 },
		{ page: 3, start: 2, end: 3 }
	]
	expect(countsByPage(matches)).toEqual([
		{ page: 1, count: 1 },
		{ page: 3, count: 2 }
	])
	expect(previewLine(matches)).toBe('3 matches on 2 pages: page 1 (1), page 3 (2)')
	expect(previewLine([matches[0]])).toBe('1 match on 1 page: page 3 (1)')
	expect(previewLine([])).toBe('No matches')
})

test('marks cover their matches, and the same search twice adds nothing', async () => {
	const page: PageText = { text: 'Secret 1234\n', runs: [{ start: 0, end: 11, item: { str: 'Secret 1234', dir: 'ltr', width: 110, height: 10, transform: [10, 0, 0, 10, 100, 700], fontName: 'F1', hasEOL: true } }] }
	const match = { page: 1, start: 7, end: 11 }
	let n = 0
	const options = { map: 2, newId: () => `r${++n}` }
	const first = await marksFor([match], [page], null, [], options)
	expect(first).toMatchObject([{ id: 'r1', type: 'redaction', page: 1, map: 2, text: '1234' }])
	expect(await marksFor([match], [page], null, first as Annotation[], options)).toEqual([])
	// A match on a page whose text isn't here is skipped, not guessed.
	expect(await marksFor([{ page: 2, start: 0, end: 1 }], [page], null, [], options)).toEqual([])
	// (Its letters placed, a match is as wide as they are; on a text read anew since the search, it's where it was found.)
	const edges = [0, 9, 14, 19, 23, 28, 31, 34, 41, 48, 55, 110]
	const texts = (text: string) => ({ pages: async () => [page], placed: async () => ({ ...page, text, runs: [{ ...page.runs[0], edges }] }) })
	const across = async (text: string) => (await marksFor([match], [page], texts(text), [], { ...options, pad: 0 }))[0].rects.map(([l, , r]) => [l, r])
	expect(await across(page.text)).toEqual([[134, 210]])
	expect(await across('Other words\n')).toEqual([[100, 210]])
})

describe('the letters of what is marked', () => {
	/** Lines at 12 points, a page each, as the view reads them. */
	const read = async (...lines: string[]) => {
		const pdf = await PDFDocument.create()
		const font = await pdf.embedFont(StandardFonts.TimesRoman)
		for (const line of lines) pdf.addPage([612, 792]).drawText(line, { x: 72, y: 600, size: 12, font })
		/** Where some words of a line begin and end. */
		const across = (line: string, words: string) => [line.slice(0, line.indexOf(words)), line.slice(0, line.indexOf(words) + words.length)].map((text) => 72 + font.widthOfTextAtSize(text, 12))
		return { texts: await pageTextsOf(await pdf.save()), across }
	}
	const long = 'The following witnesses were heard on Monday morning: Jane Doe, Bill Hill, Jill Little.'
	const marked = (text: string) => ({ id: text, type: 'redaction', page: 9, map: 0, rects: [[0, 0, 1, 1]], text }) as unknown as Annotation

	test('are covered where they’re drawn, however wide the others of their line are', async () => {
		const { texts, across } = await read(long)
		const pages = await texts.pages()
		const [mark] = await marksFor(searchPages(pages.map((page) => page.text), { query: 'jane doe', mode: 'words', ignoreCase: true }).matches, pages, texts, [], { map: 0, newId: () => 'n' })
		const [from, to] = across(long, 'Jane Doe')
		expect(mark.rects).toHaveLength(1)
		// (A mark reaches a little past its words.)
		for (const [edge, letter] of [[mark.rects[0][0], from], [mark.rects[0][2], to]]) expect(Math.abs(edge - letter)).toBeLessThan(4)
		expect(mark.rects[0][0]).toBeLessThan(from)
		expect(mark.rects[0][2]).toBeGreaterThan(to)
	})

	test('a text read anew since it was searched: the match is where it was found', async () => {
		const { texts } = await read(long)
		const pages = await texts.pages()
		const other = { pages: () => texts.pages(), placed: async () => ({ text: 'Other words', runs: [] }) }
		expect(await marksFor([{ page: 1, start: 0, end: 3 }], pages, other, [], { map: 0, newId: () => 'n' })).toMatchObject([{ text: 'The' }])
	})

	test('marked words are found on every page, but where all their letters are under an area', async () => {
		const { texts, across } = await read(long, 'Dear Jane Doe,', 'Jane')
		const found = async (areas: Parameters<typeof unmarkedWords>[2], ...words: string[]) => (await unmarkedWords(texts, words.map(marked), areas)).map(({ page, text }) => [page, text])
		expect(await found([], 'Jane Doe')).toEqual([[1, 'Jane Doe'], [2, 'Jane Doe']])
		const [from, to] = across(long, 'Jane Doe')
		expect(await found([{ page: 1, rect: [from, 595, to, 612] }], 'Jane Doe')).toEqual([[2, 'Jane Doe']])
		expect(await found([{ page: 1, rect: [from, 595, to - 14, 612] }], 'Jane Doe')).toEqual([[1, 'Jane Doe'], [2, 'Jane Doe']])
		// (A part of what is found already isn't a place of its own.)
		expect(await found([], 'Jane Doe', 'Doe')).toEqual([[1, 'Jane Doe'], [2, 'Jane Doe']])
	})

	test('words too short to compare are marked by their place alone', async () => {
		const { texts } = await read(long)
		expect(await unmarkedWords(texts, [marked('M'), marked('an')], [])).toEqual([])
	})
})

test('a moved part shows words on the page it is on now, and the page it is from has them too', () => {
	const piece = () => ({ id: 'p', type: 'piece', page: 2, map: 0, x: 72, y: 400, w: 100, h: 24, from: { page: 1, map: 0, rect: [70, 592, 170, 616] } }) as never
	const words = { page: 1, rects: [[74, 597, 124, 611] as UserRect], text: 'Jane Doe' }
	expect(pagesShowing([words, { ...words, page: 4, rects: [] }], [])).toEqual([1, 4])
	expect(pagesShowing([words], [piece()])).toEqual([1, 2])
	expect(pagesShowing([{ ...words, rects: [[74, 297, 124, 311]] }], [piece()])).toEqual([1])
	expect(pagesShowing([{ ...words, page: 3 }], [piece()])).toEqual([3])
})
