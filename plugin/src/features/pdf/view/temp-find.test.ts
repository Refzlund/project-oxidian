import { expect, test } from 'bun:test'
import type { TextItem } from '../render/pdfjs-types'
import { findInPages, matchRects, pageText } from './temp-find'

/** A horizontal run at (x, y), 12 pt type, 6 pt per character. */
const run = (str: string, x: number, y: number, hasEOL = false): TextItem => ({ str, dir: 'ltr', transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, fontName: 'f', hasEOL })

test("a page's text is its runs joined, with a line break where a line ends; markers are skipped", () => {
	const page = pageText({ items: [run('The impor-', 72, 700, true), { type: 'beginMarkedContent' }, run('tance of', 72, 686), run(' being', 120, 686)], styles: {} })
	expect(page.text).toBe('The impor-\ntance of being')
	expect(page.runs.map((r) => [r.start, r.end])).toEqual([
		[0, 10],
		[11, 19],
		[19, 25]
	])
})

test('find ignores case and whitespace runs, and joins words hyphenated at line ends', () => {
	const pages = ['The impor-\ntance of\n  being', 'Importance, again: IMPORTANCE']
	expect(findInPages(pages, 'importance')).toEqual([
		{ page: 1, start: 4, end: 16 },
		{ page: 2, start: 0, end: 10 },
		{ page: 2, start: 19, end: 29 }
	])
	expect(findInPages(pages, 'of being')).toEqual([{ page: 1, start: 17, end: 27 }])
	expect(findInPages(pages, 'importance', { limit: 2 })).toHaveLength(2)
	expect(findInPages(pages, '   ')).toEqual([])
})

test("a match's rectangles cover the part of each run it touches", () => {
	const page = pageText({ items: [run('Hello world', 100, 500, true), run('again', 100, 480)], styles: {} })
	// "world": characters 6–11 of the first run.
	const [rect] = matchRects(page, 6, 11)
	expect(rect[0]).toBeCloseTo(136)
	expect(rect[2]).toBeCloseTo(166)
	expect(rect[1]).toBeCloseTo(497)
	expect(rect[3]).toBeCloseTo(512)
	// Across the line break: one rectangle per run.
	expect(matchRects(page, 6, 17)).toHaveLength(2)
	expect(matchRects(page, 30, 40)).toEqual([])
})
