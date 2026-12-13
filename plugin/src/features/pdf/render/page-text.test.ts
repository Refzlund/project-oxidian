import { expect, test } from 'bun:test'
import { findInPages } from '../core/find'
import type { TextItem } from './pdfjs-types'
import { matchRects, pageText, PageTexts, selectionRange } from './page-text'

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

test("in a right-to-left run the first characters are at its right end, so a match's part is not mirrored", () => {
	// "שלום עולם" drawn from x = 100 to 154 (9 characters, 6 pt each); its first word, "שלום", reads first, at the right.
	const rtl: TextItem = { ...run('שלום עולם', 100, 500), dir: 'rtl' }
	const page = pageText({ items: [rtl], styles: {} })
	const [first] = matchRects(page, 0, 4)
	expect(first[0]).toBeCloseTo(130)
	expect(first[2]).toBeCloseTo(154)
	const [last] = matchRects(page, 5, 9)
	expect(last[0]).toBeCloseTo(100)
	expect(last[2]).toBeCloseTo(124)
})

test("selection= counts text runs (not markers), each offset inside its own run", () => {
	const page = pageText({ items: [run('Hello world', 100, 500, true), { type: 'beginMarkedContent' }, run('again', 100, 480)], styles: {} })
	// From "world" (span 0, offset 6) to "aga" (span 1, offset 3).
	const range = selectionRange(page, [0, 6, 1, 3])!
	expect(page.text.slice(range.start, range.end)).toBe('world\naga')
	// An offset past its run stops at the run's end; a span past the page names nothing.
	expect(selectionRange(page, [0, 6, 0, 99])).toEqual({ start: 6, end: 11 })
	expect(selectionRange(page, [0, 0, 5, 1])).toBeNull()
})

test("find over the shared page text finds what is on screen, words broken at line ends included", async () => {
	const texts = new PageTexts(2, async (page) => pageText({ items: page === 1 ? [run('The impor-', 72, 700, true), run('tance of', 72, 686)] : [run('Importance', 72, 700)], styles: {} }))
	const first = await texts.prepared(1)
	expect(findInPages(first, 'importance')).toEqual([{ page: 1, start: 4, end: 16 }])
	// Kept across keystrokes: the same prepared pages come back.
	expect(await texts.prepared(1)).toBe(first)
	const all = await texts.all()
	expect(findInPages(all, 'importance').map((m) => m.page)).toEqual([1, 2])
})

test('a page is read once, and read again after it failed', async () => {
	let reads = 0
	let fail = true
	const texts = new PageTexts(1, async () => {
		reads++
		if (fail) throw new Error('worker gone')
		return pageText({ items: [run('ok', 0, 0)], styles: {} })
	})
	await expect(texts.text(1)).rejects.toThrow('worker gone')
	fail = false
	expect((await texts.text(1)).text).toBe('ok')
	expect((await texts.text(1)).text).toBe('ok')
	expect(reads).toBe(2)
})
