import { expect, test } from 'bun:test'
import { findInPages } from '../core/find'
import type { TextContent, TextItem } from './pdfjs-types'
import { coverRects, coverStretches, matchRects, pageText, PageTexts, selectionRange } from './page-text'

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

test("a match's rectangles cover the part of each run it touches, from its font's descent to its ascent", () => {
	const page = pageText({ items: [run('Hello world', 100, 500, true), run('again', 100, 480)], styles: { f: { ascent: 0.75, descent: -0.25 } } })
	// "world": characters 6–11 of the first run, its width spread evenly while its edges aren't read.
	const [rect] = matchRects(page, 6, 11)
	expect(rect[0]).toBeCloseTo(136)
	expect(rect[2]).toBeCloseTo(166)
	expect(rect[1]).toBeCloseTo(497)
	expect(rect[3]).toBeCloseTo(509)
	// A font without believable numbers gets the usual box: a fifth of its size below, four fifths above.
	const [usual] = matchRects(pageText({ items: [run('Hello', 100, 500)], styles: {} }), 0, 5)
	expect([usual[1], usual[3]]).toEqual([497.6, 509.6])
	// Across the line break: one rectangle per run.
	expect(matchRects(page, 6, 17)).toHaveLength(2)
	expect(matchRects(page, 30, 40)).toEqual([])
})

test("what a redaction hides reaches the whole type: a quarter below the baseline to the top, or the font's box beyond that", () => {
	// Helvetica's own box, 0.718 up and 0.207 down: an accented capital (Å, 0.93) reaches past it.
	const helvetica = pageText({ items: [run('Åse', 100, 500)], styles: { f: { ascent: 0.718, descent: -0.207 } } })
	const [mark] = matchRects(helvetica, 0, 3)
	const [cover] = coverRects(helvetica, 0, 3)
	expect(mark[3]).toBeLessThan(500 + 0.93 * 12)
	expect([cover[1], cover[3]]).toEqual([497, 512])
	expect([cover[0], cover[2]]).toEqual([mark[0], mark[2]])
	// A font reaching further keeps its own.
	const tall = pageText({ items: [run('Åse', 100, 500)], styles: { f: { ascent: 1.1, descent: -0.3 } } })
	const [far] = coverRects(tall, 0, 3)
	expect(far[1]).toBeCloseTo(500 - 0.3 * 12)
	expect(far[3]).toBeCloseTo(500 + 1.1 * 12)
})

test('words from top to bottom on a moved part are hidden where the PDF has them', () => {
	const own = { str: '東京都山田', dir: 'ttb', transform: [12, 0, 0, 12, 300, 700], width: 12, height: 60, fontName: 'v', hasEOL: false }
	const shown = { ...own, transform: [12, 0, 0, 12, 400, 700], movedFrom: { page: 1, run: own, edges: null, from: 0 } }
	const text = pageText({ items: [shown], styles: { v: { vertical: true } } } as unknown as TextContent)
	const [{ rects }] = coverStretches(1, text, 3, 5)
	expect(Math.min(...rects.map(([, bottom]) => bottom))).toBeLessThanOrEqual(640)
	expect(rects.every(([left, , right]) => left < 295 && right > 305 && right < 320)).toBe(true)
})

test("a run's edges place a match on its glyphs; edges of the wrong length are ignored", () => {
	const page = pageText({ items: [run('iMi', 100, 500)], styles: {} })
	// Drawn as a narrow, a wide and a narrow glyph: 3, 12 and 3 points.
	page.runs[0].edges = [0, 3, 15, 18]
	const [m] = matchRects(page, 1, 2)
	expect([m[0], m[2]]).toEqual([103, 115])
	page.runs[0].edges = [0, 3, 15]
	const [even] = matchRects(page, 1, 2)
	expect([even[0], even[2]]).toEqual([106, 112])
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
	// Its edges are in drawing order, left to right: the last word's glyphs are 0 to 20 points along.
	page.runs[0].edges = [0, 5, 10, 15, 20, 26, 34, 40, 47, 54]
	const [placed] = matchRects(page, 5, 9)
	expect([placed[0], placed[2]]).toEqual([100, 120])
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

test('a page whose words were recognised since is read again when asked, its old text gone from every form of it', async () => {
	let words = ''
	const texts = new PageTexts(2, async (page) => pageText({ items: page === 1 && !words ? [] : [run(page === 1 ? words : 'second', 72, 700)], styles: {}, ...(page === 1 && words ? { recognised: true } : {}) }), async () => [[0, 1, 2, 3, 4, 5]], () => null)
	expect([(await texts.text(1)).text, (await texts.placed(1)).text, (await texts.prepared(1)).texts[0], (await texts.all()).texts[0]]).toEqual(['', '', '', ''])
	const second = await texts.text(2)
	words = 'Hello'
	texts.forget(1)
	expect([(await texts.text(1)).text, (await texts.placed(1)).text, (await texts.prepared(1)).texts[0], (await texts.all()).texts[0]]).toEqual(['Hello', 'Hello', 'Hello', 'Hello'])
	// It's marked as recognised, its characters placed too; the other page is as it was.
	expect([(await texts.text(1)).recognised, (await texts.placed(1)).recognised, second.recognised]).toEqual([true, true, undefined])
	expect(await texts.text(2)).toBe(second)
})

test('a page forgotten while it is being read keeps nothing of the old reading', async () => {
	const waiting: ((text: string) => void)[] = []
	const texts = new PageTexts(1, async () => pageText({ items: [run(await new Promise<string>((resolve) => waiting.push(resolve)), 72, 700)], styles: {} }))
	const old = texts.prepared(1)
	texts.forget(1)
	const now = texts.prepared(1)
	waiting[1]('new')
	expect((await now).texts).toEqual(['new'])
	waiting[0]('old')
	await old
	expect((await texts.prepared(1)).texts).toEqual(['new'])
})
