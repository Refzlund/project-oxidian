import { describe, expect, test } from 'bun:test'
import type { Annotation } from '../core/types'
import type { PageText } from '../render/page-text'
import { countsByPage, marksFor, matchLimit, previewLine, searchPages } from './redact-search'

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
