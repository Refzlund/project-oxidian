import { expect, test } from 'bun:test'
import { findInTextBoxes } from '../core/find'
import type { Annotation } from '../core/types'
import { pageText, PageTexts } from '../render/page-text'
import { FindSearch, textBoxesOf, type FindHost } from './find-search'

test("find searches the companion's placed text boxes as they read, and nothing else", () => {
	const annotations = [
		{ id: 't1', type: 'text', page: 2, map: 0, x: 72, y: 600, w: 200, h: 24, text: 'A **bold** remark about [[Gravity|gravity]]' },
		{ id: 'lost', type: 'text', page: 1, map: 0, x: 0, y: 0, w: 10, h: 10, text: 'A bold remark', unplaced: 'page-deleted' },
		{ id: 'empty', type: 'text', page: 1, map: 0, x: 0, y: 0, w: 10, h: 10, text: '  ' },
		{ id: 'shape', type: 'rectangle', page: 1, map: 0, x: 0, y: 0, w: 10, h: 10, text: 'A bold remark' },
		{ id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [], quote: { exact: 'A bold remark', prefix: '', suffix: '' } }
	] as Annotation[]
	const boxes = textBoxesOf(annotations)
	expect(boxes).toEqual([{ id: 't1', page: 2, rect: [72, 600, 272, 624], text: 'A bold remark about gravity' }])
	// The Markdown marks don't stand between the words.
	expect(findInTextBoxes(boxes, 'bold remark about gravity').map((m) => m.id)).toEqual(['t1'])
})

test('a turned text box (on a /Rotate 90 page, or turned by the person) is marked over the box it covers', () => {
	// A level 200 × 24 box on a page with /Rotate 90 is stored with the editor's size and the page's turn.
	const onTurnedPage = { id: 't', type: 'text', page: 1, map: 0, x: 12, y: 188, w: 200, h: 24, angle: -90, text: 'Turned' } as unknown as Annotation
	const turnedBy45 = { id: 'u', type: 'text', page: 1, map: 0, x: 0, y: 0, w: 100, h: 0, angle: 45, text: 'Slanted' } as unknown as Annotation
	const [turned, slanted] = textBoxesOf([onTurnedPage, turnedBy45])
	expect(turned.rect.map((n) => Math.round(n * 1e6) / 1e6)).toEqual([100, 100, 124, 300])
	const half = 50 / Math.SQRT2
	expect(slanted.rect.map((n) => Math.round(n * 1e6) / 1e6)).toEqual([50 - half, -half, 50 + half, half].map((n) => Math.round(n * 1e6) / 1e6))
})

test('find, as the view runs it, lists a text box’s match after the pages’ and marks it on its page', async () => {
	// One page without the words; a text box on it with them.
	const box = { id: 't', type: 'text', page: 1, map: 0, x: 72, y: 600, w: 200, h: 24, text: 'Gravity is weak' } as unknown as Annotation
	const marked: unknown[] = []
	const revealed: unknown[] = []
	const opened = {
		source: { texts: () => null },
		doc: { numPages: 1 },
		texts: { text: async () => ({ items: [] }), prepared: async () => [''], placedIfKnown: (_page: number, text: unknown) => text },
		layer: { setMarks: (marks: unknown) => marked.push(marks), worldPoint: (page: number, x: number, y: number) => ({ x, y }) },
		arrangement: { slots: [{ page: { x: 0, y: 0, w: 612, h: 792 } }] },
		store: { companion: { annotations: [box] } }
	}
	const controls = { query: '', matches: 0, current: -1, searching: false, page: 1 }
	const host = { opened: () => opened, controls, nav: { reveal: (spot: unknown) => revealed.push(spot) } } as unknown as FindHost
	await new FindSearch(host).search('gravity')
	expect([controls.matches, controls.current, controls.searching]).toEqual([1, 0, false])
	expect(marked.at(-1)).toEqual([{ page: 1, rects: [[72, 600, 272, 624]], current: true }])
	expect(revealed).toEqual([{ x: 72, y: 624 }])
})

/** Find in a document of pages that say `words`, started from page `from`, and what it shows; `words` may change. */
function findIn(words: string[], from = 1) {
	const revealed: unknown[] = []
	const marked: { page: number; current: boolean }[][] = []
	const opened = {
		source: { texts: () => null },
		doc: { numPages: words.length },
		texts: { text: async (page: number) => ({ text: words[page - 1], runs: [] }), prepared: async (page: number) => [words[page - 1]], placedIfKnown: (_page: number, text: unknown) => text },
		layer: { setMarks: (marks: { page: number; current: boolean }[]) => marked.push(marks), worldPoint: () => ({ x: 0, y: 0 }) },
		arrangement: { slots: words.map(() => ({ page: { x: 0, y: 0, w: 612, h: 792 } })) },
		store: { companion: { annotations: [] } }
	}
	const controls = { query: '', matches: 0, current: -1, searching: false, page: from }
	const search = new FindSearch({ opened: () => opened, controls, nav: { reveal: (spot: unknown) => revealed.push(spot) } } as unknown as FindHost)
	/** The page of each match in order, and the current one's place among them. */
	const shown = () => ({ matches: controls.matches, current: controls.current, page: marked.at(-1)?.find((mark) => mark.current)?.page })
	return { search, controls, shown, revealed }
}

test('a part of a page moved while find is open: the pages’ matches follow, the current one stays, and the view doesn’t move', async () => {
	const words = ['gravity here', 'gravity, gravity', 'nothing']
	const { search, shown, revealed } = findIn(words, 2)
	await search.search('gravity')
	// (From page 2: its two, then page 1's.)
	search.step(1)
	expect(shown()).toEqual({ matches: 3, current: 1, page: 2 })
	const views = revealed.length

	// Page 2's first goes to page 3: the current one is page 2's only one now, and page 3's comes after it.
	words[1] = '        gravity'
	words[2] = 'nothing gravity'
	await search.textChanged(2)
	await search.textChanged(3)
	expect(shown()).toEqual({ matches: 3, current: 0, page: 2 })
	expect(revealed).toHaveLength(views)
	search.step(1)
	expect(shown()).toMatchObject({ current: 1, page: 3 })
	search.step(1)
	expect(shown()).toMatchObject({ current: 2, page: 1 })
})

test('the only match moved to another page is found there; with no search, or none left, there is nothing', async () => {
	const words = ['gravity', 'nothing']
	const { search, controls, shown } = findIn(words)
	await search.textChanged(1)
	expect(controls.matches).toBe(0)
	await search.search('gravity')
	words[0] = ''
	await search.textChanged(1)
	expect(shown()).toEqual({ matches: 0, current: -1, page: undefined })
	words[1] = 'nothing gravity'
	await search.textChanged(2)
	expect(shown()).toEqual({ matches: 1, current: 0, page: 2 })
})

/** Find over a PDF whose pages hold `pages`' words (changed as a test goes), in the view at `inView`. */
function overPages(pages: string[], inView = 1) {
	const page = (str: string) => ({ items: str ? [{ str, dir: 'ltr', transform: [12, 0, 0, 12, 72, 700], width: str.length * 6, height: 12, fontName: 'f', hasEOL: false }] : [], styles: {} })
	const texts = new PageTexts(pages.length, async (n) => pageText(page(pages[n - 1])))
	let marks: { page: number; current: boolean }[] = []
	const asked = { textless: [] as (readonly number[])[], revealed: 0 }
	const opened = {
		source: { texts: () => null },
		doc: { numPages: pages.length },
		texts,
		layer: { setMarks: (now: typeof marks) => (marks = now), worldPoint: (_page: number, x: number, y: number) => ({ x, y }) },
		arrangement: { slots: pages.map(() => ({ page: { x: 0, y: 0, w: 612, h: 792 } })) },
		store: { companion: { annotations: [{ id: 't', type: 'text', page: 1, map: 0, x: 0, y: 0, w: 9, h: 9, text: 'My gravity note' }] } }
	}
	const controls = { query: '', matches: 0, current: -1, searching: false, page: inView }
	const find = new FindSearch({ opened: () => opened, controls, nav: { reveal: () => asked.revealed++ }, foundTextless: (found: readonly number[]) => asked.textless.push(found) } as unknown as FindHost)
	/** A page's words recognised, as the view tells find. */
	const recognise = async (n: number, words: string) => {
		pages[n - 1] = words
		texts.forget(n)
		await find.textChanged(n)
	}
	return { find, controls, asked, recognise, shown: () => marks.map((mark) => `${mark.page}${mark.current ? '*' : ''}`) }
}

test('a search tells which pages had no text to search once it is over, from the one in view on; an empty search, or one that saw text everywhere, tells nothing', async () => {
	const { find, asked, recognise } = overPages(['', 'A typed cover: gravity', ''], 2)
	await find.search('')
	expect(asked.textless).toEqual([])
	await find.search('gravity')
	expect(asked.textless).toEqual([[3, 1]])
	await recognise(3, 'read')
	await find.search('gravity')
	expect(asked.textless).toEqual([[3, 1], [1]])
	await recognise(1, 'read')
	await find.search('gravity')
	expect(asked.textless).toHaveLength(2)
})

test('pages recognised while a search is on screen add their matches where it would have found them, the current one kept', async () => {
	const { find, controls, asked, recognise, shown } = overPages(['', '', '', ''], 3)
	await find.search('gravity')
	// Only the text box, which is listed after every page's.
	expect(shown()).toEqual(['1*'])
	await recognise(1, 'gravity here')
	await recognise(4, 'gravity and gravity')
	await recognise(3, 'nothing')
	// (From page 3 on, then round to page 1.)
	expect(shown()).toEqual(['4', '4', '1', '1*'])
	expect([controls.matches, controls.current, asked.revealed]).toEqual([4, 3, 1])
	await find.search('')
	await recognise(2, 'gravity')
	expect([shown(), controls.matches]).toEqual([[], 0])
})

test('the first match found by recognising a page is brought into view', async () => {
	const { find, controls, asked, recognise } = overPages(['', ''])
	await find.search('weather')
	expect(controls.current).toBe(-1)
	await recognise(2, 'The weather')
	expect([controls.current, controls.matches, asked.revealed]).toEqual([0, 1, 1])
})

test('whether a page has text is asked of the page itself, not of what was moved away from it or onto it', async () => {
	const own = ['All moved away', '']
	const shown = ['', 'All moved away']
	const texts = (words: string[]) => ({ text: async (page: number) => ({ text: words[page - 1], runs: [] }), prepared: async (page: number) => [words[page - 1]], placedIfKnown: (_page: number, text: unknown) => text })
	const found: (readonly number[])[] = []
	const opened = { doc: { numPages: 2 }, texts: texts(shown), source: { texts: () => texts(own) }, layer: { setMarks() {}, worldPoint: () => null }, arrangement: { slots: [] }, store: { companion: { annotations: [] } } }
	const controls = { query: '', matches: 0, current: -1, searching: false, page: 1 }
	await new FindSearch({ opened: () => opened, controls, nav: { reveal() {} }, foundTextless: (pages: readonly number[]) => found.push(pages) } as unknown as FindHost).search('moved')
	expect(controls.matches).toBe(1)
	expect(found).toEqual([[2]])
})
