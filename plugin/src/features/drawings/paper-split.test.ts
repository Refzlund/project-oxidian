import { describe, expect, test } from 'bun:test'
import type { HighlightPaper } from '../../shared/highlight-colors'
import type { Rect } from './geometry'
import type { DrawingElement } from './model'
import { areasIn, followsPaper, inkReach, opaqueInk, paperParts, splitOf, themeOf, type PaperArea, type PaperPart } from './paper-split'

/*
	Ink split at the paper's edge (`PDFs (design).md` → Following the theme): an element crossing a page's
	edge is drawn once per paper it lies on, each part clipped to it, so the part beside the page follows the
	app's theme and the part on it the paper's.
*/

/** Two pages side by side: a light one from x 0 to 600, a dark one from 700 to 1300, both 0 to 800 down. */
const pages: PaperArea[] = [
	{ x: 0, y: 0, w: 600, h: 800, paper: 'light' },
	{ x: 700, y: 0, w: 600, h: 800, paper: 'dark' }
]

/** A pen stroke whose points span the box `x`, `y`, `w`, `h`, `size` thick. */
const stroke = (x: number, y: number, w: number, h: number, more: Partial<DrawingElement> = {}): DrawingElement =>
	({ id: 's', type: 'stroke', x, y, w, h, points: [], size: 4, ...more }) as DrawingElement

/** The rectangles of a clip path (`M x,y h w v h h -w Z` subpaths). */
function rectsOf(clip: string): Rect[] {
	return [...clip.matchAll(/M(-?[\d.e+-]+),(-?[\d.e+-]+)h(-?[\d.e+-]+)v(-?[\d.e+-]+)h-?[\d.e+-]+Z/g)].map((m) => ({ x: +m[1], y: +m[2], w: +m[3], h: +m[4] }))
}

/** Whether a point is inside a clip path filled `evenodd` (inside an odd number of its rectangles). */
function inClip(clip: string, x: number, y: number): boolean {
	return rectsOf(clip).filter((r) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h).length % 2 === 1
}

/** The papers of the parts, in drawing order (null beside). */
const papersOf = (parts: PaperPart[]) => parts.map((p) => p.paper)

describe('what follows the paper', () => {
	test('pen and highlighter strokes in a named colour, or without one', () => {
		expect(followsPaper(stroke(0, 0, 10, 10))).toBe(true)
		expect(followsPaper(stroke(0, 0, 10, 10, { stroke: 'red/50' }))).toBe(true)
		expect(followsPaper(stroke(0, 0, 10, 10, { stroke: '#123456', highlighter: true }))).toBe(true)
	})

	test('a custom colour is the same everywhere, unless its fill is named', () => {
		expect(followsPaper(stroke(0, 0, 10, 10, { stroke: '#123456' }))).toBe(false)
		expect(followsPaper(stroke(0, 0, 10, 10, { stroke: '#123456', fill: 'none' }))).toBe(false)
		expect(followsPaper(stroke(0, 0, 10, 10, { stroke: '#123456', fill: 'blue' }))).toBe(true)
		expect(followsPaper({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 9, h: 9, stroke: '#123456', fill: '#654321' })).toBe(false)
		expect(followsPaper({ id: 'r', type: 'ellipse', x: 0, y: 0, w: 9, h: 9, stroke: 'green' })).toBe(true)
	})

	test("a line's open ends are filled with the background, so a line with ends follows it", () => {
		const line = { id: 'l', type: 'arrow', x: 0, y: 0, w: 9, h: 9, points: [[0, 0], [9, 9]], stroke: '#123456' } as DrawingElement
		expect(followsPaper(line)).toBe(false)
		expect(followsPaper({ ...line, endHead: 'triangle-open' } as DrawingElement)).toBe(true)
		expect(followsPaper({ ...line, endHead: 'none' } as DrawingElement)).toBe(false)
	})

	test("a closed line's fill is a shape's: named, it follows the paper; custom or open, it doesn't", () => {
		const polygon = { id: 'p', type: 'line', x: 0, y: 0, w: 9, h: 9, points: [[0, 0], [9, 0], [9, 9]], stroke: '#123456', closed: true } as DrawingElement
		expect(followsPaper(polygon)).toBe(false)
		expect(followsPaper({ ...polygon, fill: 'blue' } as DrawingElement)).toBe(true)
		expect(followsPaper({ ...polygon, fill: '#654321' } as DrawingElement)).toBe(false)
		// (An open line's fill isn't drawn.)
		expect(followsPaper({ ...polygon, closed: undefined, fill: 'blue' } as DrawingElement)).toBe(false)
	})

	test('text, labels, pictures and the rest are drawn once, in the paper under their centre', () => {
		expect(followsPaper({ id: 't', type: 'text', x: 0, y: 0, w: 9, h: 9, text: 'hi' })).toBe(false)
		expect(followsPaper({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 9, h: 9, text: 'label' })).toBe(false)
		expect(followsPaper({ id: 'i', type: 'image', x: 0, y: 0, w: 9, h: 9 })).toBe(false)
	})
})

describe("an element's reach", () => {
	test("is a stroke's box grown by its thickness", () => {
		expect(inkReach(stroke(10, 20, 100, 50, { size: 6 }))).toEqual({ x: 4, y: 14, w: 112, h: 62 })
	})

	test('is a turned shape\'s turned box, grown by its widest line end', () => {
		const reach = inkReach({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 100, h: 10, angle: 90, strokeWidth: 2 })
		// Turned a quarter about its centre (50, 5): 10 wide and 100 tall, grown by 15 (`headSize(2)`).
		expect(reach.x).toBeCloseTo(30)
		expect(reach.y).toBeCloseTo(-60)
		expect(reach.w).toBeCloseTo(40)
		expect(reach.h).toBeCloseTo(130)
	})
})

describe('the parts a box of ink splits into', () => {
	test('a box on one page is one part: drawn once, as before', () => {
		expect(papersOf(paperParts({ x: 100, y: 100, w: 50, h: 50 }, pages))).toEqual(['light'])
	})

	test('a box beside every page has no parts: drawn once, in the app\'s theme', () => {
		expect(paperParts({ x: -500, y: 100, w: 50, h: 50 }, pages)).toEqual([])
		expect(paperParts({ x: 610, y: 100, w: 50, h: 50 }, pages)).toEqual([])
	})

	test('a box across a page\'s edge is the part beside it and the part on it', () => {
		const parts = paperParts({ x: -50, y: 100, w: 100, h: 20 }, pages)
		expect(papersOf(parts)).toEqual([null, 'light'])
		expect(parts[1].clip).toBe('M0,0h600v800h-600Z')
		// Beside: the box with the page cut out.
		expect(parts[0].clip).toBe('M-50,100h100v20h-100ZM0,0h600v800h-600Z')
	})

	test('a box over two pages and the gap between them is three parts', () => {
		const parts = paperParts({ x: 550, y: 100, w: 200, h: 20 }, pages)
		expect(papersOf(parts)).toEqual([null, 'light', 'dark'])
	})

	test('a box over two pages of one paper with no gap is one part', () => {
		const touching: PaperArea[] = [
			{ x: 0, y: 0, w: 600, h: 800, paper: 'light' },
			{ x: 0, y: 800, w: 600, h: 800, paper: 'light' }
		]
		expect(papersOf(paperParts({ x: 100, y: 750, w: 50, h: 100 }, touching))).toEqual(['light'])
	})

	test('pages that only touch the box are not under it', () => {
		expect(paperParts({ x: 600, y: 100, w: 100, h: 20 }, pages)).toEqual([])
	})

	test('sepia is a paper of its own, and a light one', () => {
		const sepia: PaperArea[] = [{ x: 0, y: 0, w: 600, h: 800, paper: 'sepia' }]
		expect(papersOf(paperParts({ x: -50, y: 100, w: 100, h: 20 }, sepia))).toEqual([null, 'sepia'])
		expect(themeOf('sepia')).toBe('light')
		expect(themeOf('dark')).toBe('dark')
		expect(themeOf(null)).toBe(null)
	})
})

describe('the clips', () => {
	test('split the box between its parts, changing exactly at the paper\'s edge', () => {
		const reach = { x: 550, y: -30, w: 200, h: 60 }
		const parts = paperParts(reach, pages)
		const under = (x: number, y: number) => parts.filter((p) => inClip(p.clip, x, y)).map((p) => p.paper)
		// Every point of the box (off the edges themselves) is in exactly one part.
		for (let x = reach.x + 0.5; x < reach.x + reach.w; x += 3)
			for (let y = reach.y + 0.5; y < reach.y + reach.h; y += 3) expect(under(x, y)).toHaveLength(1)
		// Either side of the light page's right edge, and of its top.
		expect(under(599.9, 10)).toEqual(['light'])
		expect(under(600.1, 10)).toEqual([null])
		expect(under(580, 0.1)).toEqual(['light'])
		expect(under(580, -0.1)).toEqual([null])
		// Over the dark page, and the gap.
		expect(under(700.1, 10)).toEqual(['dark'])
		expect(under(650, 10)).toEqual([null])
	})
})

describe('the areas a box overlaps', () => {
	test('are found as testing every area finds them, in a long PDF of unequal pages given in any order', () => {
		const areas: PaperArea[] = []
		let y = 0
		for (let i = 0; i < 1000; i++) {
			const h = 300 + ((i * 37) % 500)
			areas.push({ x: i % 3 === 0 ? 0 : 50, y, w: 600, h, paper: (['light', 'sepia', 'dark'] as HighlightPaper[])[i % 3] })
			y += h + 20
		}
		const shuffled = [...areas].reverse()
		const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
		for (let i = 0; i < 300; i++) {
			const box = { x: -100 + ((i * 53) % 800), y: -500 + ((i * 7919) % (y + 1000)), w: 10 + ((i * 13) % 400), h: 10 + ((i * 29) % 2000) }
			const found = areasIn(shuffled, box)
			const all = shuffled.filter((a) => overlaps(a, box))
			expect(new Set(found)).toEqual(new Set(all))
		}
	})
})

describe('how an element is drawn', () => {
	test('once without paper, or on one paper', () => {
		expect(splitOf(stroke(-50, 100, 100, 20), undefined)).toBeNull()
		expect(splitOf(stroke(-50, 100, 100, 20), [])).toBeNull()
		expect(splitOf(stroke(100, 100, 100, 20), pages)).toBeNull()
		expect(splitOf(stroke(-300, 100, 100, 20), pages)).toBeNull()
	})

	test('once in a custom colour, across an edge too', () => {
		expect(splitOf(stroke(-50, 100, 100, 20, { stroke: '#ff0000' }), pages)).toBeNull()
	})

	test('once per part across an edge', () => {
		expect(papersOf(splitOf(stroke(-50, 100, 100, 20), pages)!)).toEqual([null, 'light'])
	})

	test("a stroke whose points stay on the page but whose ink reaches past its edge is split", () => {
		// Its points end 1 short of the edge; 4 thick, its ink reaches 3 past it.
		expect(papersOf(splitOf(stroke(100, 100, 499, 20, { size: 4 }), pages)!)).toEqual([null, 'light'])
	})
})

describe('no seam where the parts meet', () => {
	/** Which parts are drawn whole (no clip), in drawing order. */
	const wholeOf = (parts: PaperPart[] | null) => parts?.map((p) => !!p.whole)

	test('an opaque element’s first part is drawn whole, under the others, which keep their clips', () => {
		const parts = splitOf(stroke(-50, 100, 100, 20), pages)
		expect(papersOf(parts!)).toEqual([null, 'light'])
		expect(wholeOf(parts)).toEqual([true, false])
		// Across both pages and the gap between them: only the first is whole.
		expect(wholeOf(splitOf(stroke(550, 100, 200, 20), pages))).toEqual([true, false, false])
	})

	test('a see-through one keeps every part clipped: drawn twice, it would show', () => {
		for (const more of [{ highlighter: true, stroke: 'yellow' }, { stroke: 'red/50' }, { opacity: 0.5 }, { brush: 'pencil' }, { fill: 'blue' }, { fill: '#00ff00/50' }] as Partial<DrawingElement>[]) {
			expect(wholeOf(splitOf(stroke(-50, 100, 100, 20, more), pages))).toEqual([false, false])
		}
	})

	test('what counts as opaque ink', () => {
		expect(opaqueInk(stroke(0, 0, 1, 1))).toBe(true)
		expect(opaqueInk(stroke(0, 0, 1, 1, { stroke: 'red', fill: '#00ff00', brush: 'rough' } as Partial<DrawingElement>))).toBe(true)
		expect(opaqueInk(stroke(0, 0, 1, 1, { fill: 'none' }))).toBe(true)
		expect(opaqueInk(stroke(0, 0, 1, 1, { brush: 'pencil' } as Partial<DrawingElement>))).toBe(false)
		expect(opaqueInk(stroke(0, 0, 1, 1, { fadeBy: 'pressure', pressure: true } as Partial<DrawingElement>))).toBe(false)
		expect(opaqueInk({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 1, h: 1, stroke: 'blue' } as DrawingElement)).toBe(true)
		expect(opaqueInk({ id: 'r', type: 'rectangle', x: 0, y: 0, w: 1, h: 1, stroke: 'blue', fill: 'blue' } as DrawingElement)).toBe(false)
	})
})
