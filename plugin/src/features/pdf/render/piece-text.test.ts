import { describe, expect, test } from 'bun:test'
import type { PieceAnnotation } from '../core/pieces'
import type { Annotation, UserRect } from '../core/types'
import { pageText, placeRuns, matchRects, type PageEdges } from './page-text'
import { ShownText, shownRuns, type PlacedRun } from './piece-text'
import { isTextItem, type TextContent, type TextItem } from './pdfjs-types'

/** A level run at 10 pt whose characters are 10 pt wide each. */
const run = (str: string, x: number, y: number, extra: Partial<TextItem> = {}): TextItem => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, x, y], width: str.length * 10, height: 10, fontName: 'f', hasEOL: false, ...extra })
/** The same with its characters' edges read. */
const placed = (item: TextItem, edges: number[] | null = Array.from({ length: item.str.length + 1 }, (_, i) => i * 10)): PlacedRun<TextItem> => ({ run: item, edges })
const piece = (id: string, rect: UserRect, extra: Partial<PieceAnnotation> = {}): PieceAnnotation => ({ id, type: 'piece', page: 1, map: 0, x: rect[0], y: rect[1] - 100, w: rect[2] - rect[0], h: rect[3] - rect[1], from: { page: 1, map: 0, rect }, paper: '#ffffff', ...extra })
const words = (runs: readonly PlacedRun<TextItem>[]) => runs.map(({ run }) => run.str)
const still = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }

describe('a page’s runs as shown', () => {
	test('nothing moved: the same runs, the same objects', () => {
		const own = [placed(run('Hello', 100, 700))]
		expect(shownRuns(own, [], [])[0]).toBe(own[0])
	})

	test('a covered original: whole runs become empty, characters of others become blanks, and every run keeps its number', () => {
		const own = [placed(run('Name', 100, 700)), placed(run('Hello world', 100, 600)), placed(run('End', 100, 500))]
		const shown = shownRuns(own, [[90, 690, 200, 720], [100, 590, 150, 615]], [])
		expect(words(shown)).toEqual(['', '      world', 'End'])
		expect(shown[2]).toBe(own[2])
		// Its characters stay where they were: the blanks hold their places.
		expect(shown[1].edges).toEqual(own[1].edges)
	})

	test('a character counts by its middle: a rectangle a little into the next line takes none of it', () => {
		const own = [placed(run('above', 100, 700)), placed(run('below', 100, 688))]
		// (The lower line's letters reach from 688 to 698, their middle at 691.)
		expect(words(shownRuns(own, [[90, 693, 200, 712]], []))).toEqual(['', 'below'])
	})

	test('a piece has the characters of its source at their new place, sized and turned with it, after the page’s own', () => {
		const own = [placed(run('Hello world', 100, 600)), placed(run('End', 100, 500))]
		const source = { page: 1, rect: [157, 590, 215, 615] as UserRect, blanks: [] }
		const half = { a: 0.5, b: 0, c: 0, d: 0.5, e: 0, f: 0 }
		const shown = shownRuns(own, [source.rect], [{ matrix: half, source, runs: own }])
		expect(words(shown)).toEqual(['Hello      ', 'End', 'world'])
		const moved = shown[2]
		expect(moved.run).toMatchObject({ transform: [5, 0, 0, 5, 80, 300], width: 25, height: 5, hasEOL: false })
		expect(moved.edges).toEqual([0, 5, 10, 15, 20, 25])
		// The page's last run ends its line there, so the piece's words are apart from it.
		expect(shown[1].run.hasEOL).toBe(true)
		// A quarter turn: the run goes up the page.
		const turn = shownRuns([], [], [{ matrix: { a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 }, source, runs: own }])
		expect(turn[0].run.transform).toEqual([0, 10, -10, 0, -600, 160])
	})

	test('what is cleared in a piece has no words in it either', () => {
		const own = [placed(run('Hello world', 100, 600))]
		const source = { page: 1, rect: [90, 590, 300, 615] as UserRect, blanks: [{ rect: [130, 590, 170, 615] as UserRect, color: '#fff' }] }
		// (The run is cut where the cleared area is.)
		expect(words(shownRuns([], [], [{ matrix: still, source, runs: own }]))).toEqual(['Hel', 'orld'])
	})

	test('right-to-left: its characters are in reading order, its edges in drawing order', () => {
		// Drawn from the right: the first character in the string is the rightmost.
		const own = [placed(run('אבגד', 100, 600, { dir: 'rtl' }))]
		const source = { page: 1, rect: [120, 590, 145, 615] as UserRect, blanks: [] }
		const shown = shownRuns(own, [source.rect], [{ matrix: still, source, runs: own }])
		expect(words(shown)).toEqual(['  גד', 'אב'])
		expect(shown[1].run.transform[4]).toBe(120)
		expect(shown[1].run.width).toBe(20)
	})

	test('letters of two UTF-16 units, and letters with accents apart, stay whole', () => {
		const own = [placed(run('a😀e\u0301', 100, 600), [0, 10, 20, 30, 40, 50])]
		const source = { page: 1, rect: [112, 590, 135, 615] as UserRect, blanks: [] }
		// (The emoji's middle is at 120, the accented letter's at 140.)
		expect(words(shownRuns(own, [source.rect], [{ matrix: still, source, runs: own }]))).toEqual(['a  e\u0301', '😀'])
	})

	test('without edges, a run’s width is spread evenly', () => {
		const own = [placed(run('Hello world', 100, 600), null)]
		const shown = shownRuns(own, [[90, 590, 151, 615]], [])
		expect(words(shown)).toEqual(['      world'])
	})
})

/** The pages' own text, as `PageLayer` gives it, with what was asked for counted. */
function pages(contents: Record<number, TextContent>) {
	const read: number[] = []
	return {
		read,
		contents,
		own: {
			text: async (page: number) => (read.push(page), contents[page]),
			edges: async (page: number): Promise<PageEdges> => contents[page].items.filter(isTextItem).map((item) => Array.from({ length: item.str.length + 1 }, (_, i) => i * 10))
		}
	}
}
const content = (...items: TextItem[]): TextContent => ({ items, styles: { f: { ascent: 0.8, descent: -0.2 } } })

describe('ShownText', () => {
	test('a page nothing was moved on or from shows its own', async () => {
		const texts = new ShownText(pages({ 1: content(run('Hi', 0, 0)) }).own)
		expect(texts.differs(1)).toBe(false)
		expect(await texts.of(1)).toBeNull()
	})

	test('moved to another page: gone from the first, on the second, and both are told apart from the rest', async () => {
		const { own } = pages({ 1: content(run('Question', 100, 600), run('Rest', 100, 500)), 2: content(run('Two', 100, 700)), 3: content() })
		const texts = new ShownText(own)
		const a = piece('a', [90, 590, 200, 615], { page: 2, y: 90 })
		expect(texts.set([a], [a]).sort()).toEqual([1, 2])
		const [one, two] = [pageText((await texts.of(1))!.content), pageText((await texts.of(2))!.content)]
		expect(one.text).toBe('Rest')
		expect(two.text).toBe('Two\nQuestion')
		// Its numbers: the page's own runs keep theirs.
		expect(one.runs.map(({ item }) => item.str)).toEqual(['', 'Rest'])
		// A mark on the moved words lies on them where they are now.
		const shown = placeRuns(two, (await texts.of(2))!.edges)
		expect(matchRects(shown, 4, 12)).toEqual([[100, 98, 180, 108]])
		expect(texts.shownOn(1).sort()).toEqual([1, 2])
		expect(texts.shownOn(2)).toEqual([2])
	})

	test('the original shown too: the words are in both places', async () => {
		const { own } = pages({ 1: content(run('Question', 100, 600)) })
		const texts = new ShownText(own)
		const a = piece('a', [90, 590, 200, 615], { original: true })
		texts.set([a], [a])
		expect(pageText((await texts.of(1))!.content).text).toBe('Question\nQuestion')
	})

	test('only pages whose text changes are named: a recoloured or reordered note changes nothing', () => {
		const texts = new ShownText(pages({}).own)
		const a = piece('a', [90, 590, 200, 615])
		const highlight = { id: 'h', type: 'highlight', page: 1, map: 0, quads: [], color: 'red' } as unknown as Annotation
		expect(texts.set([a], [a])).toEqual([1])
		expect(texts.set([{ ...a }], [highlight, a])).toEqual([])
		expect(texts.set([{ ...a, y: 0 }], [a])).toEqual([1])
		// A cleared area within it changes its words.
		expect(texts.set([{ ...a, y: 0 }], [a, { id: 'c', type: 'cover', page: 1, map: 0, rect: [90, 590, 120, 615], paper: '#fff' } as unknown as Annotation])).toEqual([1])
		// Taken away, or hidden.
		expect(texts.set([], [])).toEqual([1])
		expect(texts.differs(1)).toBe(false)
	})

	test('text a page gets later (recognised words) reaches the pieces made from it', async () => {
		const source = pages({ 1: content(), 2: content(run('Two', 100, 700)) })
		const texts = new ShownText(source.own)
		const a = piece('a', [90, 590, 200, 615], { page: 2 })
		texts.set([a], [a])
		expect(pageText((await texts.of(2))!.content).text).toBe('Two')
		const kept = await texts.of(2)
		// (Nothing new: the same text, not made again.)
		expect(await texts.of(2)).toBe(kept)
		source.contents[1] = content(run('Question', 100, 600))
		expect(pageText((await texts.of(2))!.content).text).toBe('Two\nQuestion')
	})

	test('where the characters sit can’t be read: reported, and spread evenly', async () => {
		const { own } = pages({ 1: content(run('Question', 100, 600)) })
		const said: unknown[] = []
		const error = console.error
		console.error = (...args: unknown[]) => said.push(args)
		try {
			const texts = new ShownText({ ...own, edges: async () => Promise.reject(new Error('broken font')) })
			const a = piece('a', [90, 590, 141, 615])
			texts.set([a], [a])
			expect(pageText((await texts.of(1))!.content).text).toBe('    tion\nQues\n')
		} finally {
			console.error = error
		}
		expect(said).toHaveLength(1)
	})
})
