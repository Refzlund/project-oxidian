import { describe, expect, test } from 'bun:test'
import { parseTarget } from '../core/link'
import type { Annotation, PageGeometry } from '../core/types'
import { canvasPlan, centredScroll, embedKindOf, embedPlan, layersFromSetting, layersSetting, locateEmbed, passageBoxes, percentOf, regionBox, replaceEmbedSubpath, shownLayers, toggledLayers, withLayers, type EmbedPlan } from './plan'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

describe('what an embed shows', () => {
	test('a rect is a region of its page (page 1 when the link names none)', () => {
		expect(embedPlan(parseTarget('#page=3&rect=72,300,410,460'), 10)).toEqual({ kind: 'region', page: 3, rect: [72, 300, 410, 460] })
		expect(embedPlan(parseTarget('#rect=1,2,3,4'), 10)).toEqual({ kind: 'region', page: 1, rect: [1, 2, 3, 4] })
	})

	test('one page is one page; ranges and lists scroll; no page is the whole PDF', () => {
		expect(embedPlan(parseTarget('#page=3'), 10)).toEqual({ kind: 'pages', pages: [3], whole: false, scroll: false })
		expect(embedPlan(parseTarget('#page=3-5'), 10)).toEqual({ kind: 'pages', pages: [3, 4, 5], whole: false, scroll: true })
		expect(embedPlan(parseTarget('#page=3,5,9-11'), 10)).toEqual({ kind: 'pages', pages: [3, 5, 9, 10], whole: false, scroll: true })
		expect(embedPlan(parseTarget(''), 3)).toEqual({ kind: 'pages', pages: [1, 2, 3], whole: true, scroll: true })
		expect(embedPlan(parseTarget('#height=400'), 2)).toEqual({ kind: 'pages', pages: [1, 2], whole: true, scroll: true })
	})

	test('pages past the end are dropped, and a region on a missing page shows nothing', () => {
		expect(embedPlan(parseTarget('#page=12'), 10)).toEqual({ kind: 'pages', pages: [], whole: false, scroll: false })
		expect(embedPlan(parseTarget('#page=12&rect=1,2,3,4'), 10)).toEqual({ kind: 'pages', pages: [], whole: false, scroll: false })
	})
})

describe('a link to a passage shows its page, the passage marked', () => {
	const highlight = (page: number, extra: Partial<Annotation> = {}) =>
		({ id: 'h1', type: 'highlight', page, map: 0, color: 'yellow', quads: [[72, 640, 410, 652]], quote: { exact: 'x', prefix: '', suffix: '' }, ...extra }) as Annotation
	const selection: [number, number, number, number] = [12, 0, 14, 30]

	test('id= first: the page its annotation is on now, even when the link names another', () => {
		const target = parseTarget('#page=3&selection=12,0,14,30&id=h1')
		expect(embedPlan(target, 10, [highlight(4)])).toEqual({ kind: 'pages', pages: [4], whole: false, scroll: false, passage: { page: 4, annotation: highlight(4) } })
		// An id alone (no page) still shows its page.
		expect(embedPlan(parseTarget('#id=h1'), 10, [highlight(7)])).toMatchObject({ pages: [7], passage: { page: 7 } })
	})

	test('then selection= on the link’s page, when the id is gone, unplaced or past the end', () => {
		const target = parseTarget('#page=3&selection=12,0,14,30&id=h1')
		const onPage3: EmbedPlan = { kind: 'pages', pages: [3], whole: false, scroll: false, passage: { page: 3, selection } }
		expect(embedPlan(target, 10, [])).toEqual(onPage3)
		expect(embedPlan(target, 10, [highlight(4, { unplaced: 'not-found' })])).toEqual(onPage3)
		expect(embedPlan(target, 10, [highlight(40)])).toEqual(onPage3)
		expect(embedPlan(parseTarget('#page=3&selection=12,0,14,30'), 10)).toEqual(onPage3)
	})

	test('a region, a page alone, or a selection on a page past the end: as before, nothing marked', () => {
		expect(embedPlan(parseTarget('#page=3&rect=1,2,3,4&id=h1'), 10, [highlight(4)])).toEqual({ kind: 'region', page: 3, rect: [1, 2, 3, 4] })
		expect(embedPlan(parseTarget('#page=3'), 10, [highlight(3)])).toEqual({ kind: 'pages', pages: [3], whole: false, scroll: false })
		expect(embedPlan(parseTarget('#page=12&selection=12,0,14,30'), 10)).toEqual({ kind: 'pages', pages: [], whole: false, scroll: false })
	})

	test("the passage's boxes on its page as shown: an annotation's lines, or the selection's rectangles", () => {
		expect(passageBoxes({ page: 1, annotation: highlight(1) }, letter, null)).toEqual([{ x: 72, y: 140, w: 338, h: 12 }])
		expect(passageBoxes({ page: 1, selection }, letter, [[100, 700, 200, 712]])).toEqual([{ x: 100, y: 80, w: 100, h: 12 }])
		expect(passageBoxes({ page: 1, selection }, letter, null)).toEqual([])
	})

	test('marks are placed as shares of the part shown, and the view centres them', () => {
		expect(percentOf({ x: 72, y: 140, w: 306, h: 12 }, { x: 0, y: 0, w: 612, h: 792 })).toEqual({ left: (72 / 612) * 100, top: (140 / 792) * 100, width: 50, height: (12 / 792) * 100 })
		// A 300 px tall view at 100 showing a mark at 700 (20 tall): scrolled by 700 − 100 − 140 = 460 more.
		expect(centredScroll(40, { top: 100, height: 300 }, { top: 700, height: 20 })).toBe(500)
		// Never above the top.
		expect(centredScroll(0, { top: 100, height: 300 }, { top: 120, height: 20 })).toBe(0)
	})
})

describe("a region's place on its page as shown", () => {
	test('an upright page: y flips about the top', () => {
		expect(regionBox(letter, [72, 300, 410, 460])).toEqual({ x: 72, y: 332, w: 338, h: 160 })
	})

	test('a crop box moves the origin to its own corner', () => {
		const cropped: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [50, 100, 562, 692], rotate: 0 }
		expect(regionBox(cropped, [72, 300, 410, 460])).toEqual({ x: 22, y: 232, w: 338, h: 160 })
	})

	test('/Rotate 90 turns the region with the page (top edge on the right)', () => {
		const turned: PageGeometry = { ...letter, rotate: 90 }
		// Shown 792 wide, 612 high. User (x, y) → display (y, x): the largest y is furthest right.
		expect(regionBox(turned, [72, 300, 410, 460])).toEqual({ x: 300, y: 72, w: 160, h: 338 })
	})

	test('/Rotate 180 and 270', () => {
		expect(regionBox({ ...letter, rotate: 180 }, [72, 300, 410, 460])).toEqual({ x: 202, y: 300, w: 338, h: 160 })
		// 270: user (x, y) → display (792 − y, 612 − x).
		expect(regionBox({ ...letter, rotate: 270 }, [72, 300, 410, 460])).toEqual({ x: 332, y: 202, w: 160, h: 338 })
	})

	test('is clipped to the page, and a rect off the page is nothing', () => {
		expect(regionBox(letter, [-100, 700, 100, 900])).toEqual({ x: 0, y: 0, w: 100, h: 92 })
		expect(regionBox(letter, [700, 0, 800, 100])).toBeNull()
	})
})

describe('the canvas that draws a part sharp', () => {
	test('draws at the asked density, shifted so the part starts at the corner', () => {
		const plan = canvasPlan({ x: 72, y: 332, w: 338, h: 160 }, 2)
		expect(plan).toEqual({ scale: 2, width: 676, height: 320, transform: [1, 0, 0, 1, -144, -664] })
	})

	test('is made smaller to stay under the pixel budget', () => {
		const plan = canvasPlan({ x: 0, y: 0, w: 612, h: 792 }, 10, 1_000_000)
		expect(plan.width * plan.height).toBeLessThanOrEqual(1_001_500)
		expect(plan.scale).toBeCloseTo(Math.sqrt(1_000_000 / (612 * 792)), 9)
	})
})

describe('which layers an embed shows', () => {
	test('each kind of embed has its own default: a region, a page, a range or list of pages, the whole PDF', () => {
		expect(embedKindOf(parseTarget('#page=3&rect=72,300,410,460'))).toBe('region')
		expect(embedKindOf(parseTarget('#rect=72,300,410,460'))).toBe('region')
		expect(embedKindOf(parseTarget('#page=3'))).toBe('page')
		expect(embedKindOf(parseTarget('#page=3&selection=1,2,3,4'))).toBe('page')
		// A passage shows the one page it's on, whatever else the link names.
		expect(embedKindOf(parseTarget('#id=h1'))).toBe('page')
		expect(embedKindOf(parseTarget('#page=3-5&id=h1'))).toBe('page')
		expect(embedKindOf(parseTarget('#page=3-5'))).toBe('range')
		expect(embedKindOf(parseTarget('#page=3,5,9-11'))).toBe('range')
		expect(embedKindOf(parseTarget(''))).toBe('whole')
		expect(embedKindOf(parseTarget('#height=400'))).toBe('whole')
	})

	test('the link says, else the setting; none is none', () => {
		expect([...shownLayers(parseTarget('#page=3&annotations=ink,highlights'), 'highlights')].sort()).toEqual(['highlights', 'ink'])
		expect([...shownLayers(parseTarget('#page=3&annotations=none'), 'highlights')]).toEqual([])
		expect([...shownLayers(parseTarget('#page=3'), 'bookmarks, ink')]).toEqual(['ink', 'bookmarks'])
		expect(layersFromSetting('none')).toEqual([])
		expect(layersFromSetting('')).toHaveLength(7)
		expect(layersFromSetting('nonsense')).toHaveLength(7)
	})

	test('written back as the setting reads them: the canonical order, or none', () => {
		expect(layersSetting(['ink', 'highlights'])).toBe('highlights,ink')
		expect(layersSetting([])).toBe('none')
		for (const setting of ['highlights,ink', 'none', 'bookmarks,covers']) expect(layersSetting(layersFromSetting(setting))).toBe(setting)
	})

	test('toggling keeps the canonical order', () => {
		expect(toggledLayers(new Set(['ink', 'highlights']), 'covers')).toEqual(['highlights', 'ink', 'covers'])
		expect(toggledLayers(new Set(['ink', 'highlights']), 'ink')).toEqual(['highlights'])
	})

	test('written into the link only when it differs from the setting, other parameters untouched', () => {
		const all = 'highlights,ink,shapes,text,comments,bookmarks,covers'
		expect(withLayers('#page=1&selection=76,15,76,16&color=yellow', ['highlights'], all)).toBe('#page=1&selection=76,15,76,16&color=yellow&annotations=highlights')
		expect(withLayers('#page=3&annotations=ink&rect=1,2,3,4', [], all)).toBe('#page=3&annotations=none&rect=1,2,3,4')
		expect(withLayers('#page=3&annotations=ink&rect=1,2,3,4', ['highlights', 'ink', 'shapes', 'text', 'comments', 'bookmarks', 'covers'], all)).toBe('#page=3&rect=1,2,3,4')
		expect(withLayers('#annotations=ink', ['ink', 'highlights', 'shapes', 'text', 'comments', 'bookmarks', 'covers'], all)).toBe('')
		expect(withLayers('', ['ink'], all)).toBe('#annotations=ink')
	})
})

describe('finding an embed in its note to rewrite it', () => {
	const note = 'Intro ![[Paper.pdf#page=3]] and\n\n![[Paper.pdf#page=3|400]]\n| a | ![[Paper.pdf#page=3\\|200]] |\n![[Other.pdf#page=3]]'

	test('by the position Live Preview gives', () => {
		const second = note.indexOf('![[Paper.pdf#page=3|400]]')
		expect(locateEmbed(note, 'Paper.pdf#page=3', { pos: second + 5 })?.from).toBe(second)
	})

	test("by Reading view's section line and the embed's order in it", () => {
		const third = note.indexOf('![[Paper.pdf#page=3\\|')
		expect(locateEmbed(note, 'Paper.pdf#page=3', { line: 2, ordinal: 1 })?.from).toBe(third)
		expect(locateEmbed(note, 'Paper.pdf#page=3', { line: 2, ordinal: 0 })?.from).toBe(note.indexOf('![[Paper.pdf#page=3|400]]'))
	})

	test('alone in its note, without a hint; never a guess between several', () => {
		expect(locateEmbed(note, 'Other.pdf#page=3')?.subpath).toBe('#page=3')
		expect(locateEmbed(note, 'Paper.pdf#page=3')).toBeNull()
		expect(locateEmbed(note, 'Missing.pdf')).toBeNull()
	})

	test('the subpath is replaced and the size, alias and table pipe are kept', () => {
		const at = locateEmbed(note, 'Paper.pdf#page=3', { line: 2, ordinal: 1 })!
		const next = replaceEmbedSubpath(note, at, '#page=3&annotations=ink')
		expect(next).toContain('| a | ![[Paper.pdf#page=3&annotations=ink\\|200]] |')
		expect(next.replace('&annotations=ink', '')).toBe(note)
	})

	test('a link without a subpath gets one before its alias', () => {
		const text = 'x ![[Paper.pdf|300]] y ![[Paper.pdf\\|300]] z ![[Paper.pdf]]'
		const first = locateEmbed(text, 'Paper.pdf', { pos: 3 })!
		expect(replaceEmbedSubpath(text, first, '#annotations=none')).toBe('x ![[Paper.pdf#annotations=none|300]] y ![[Paper.pdf\\|300]] z ![[Paper.pdf]]')
		const second = locateEmbed(text, 'Paper.pdf', { pos: text.indexOf('\\|') })!
		expect(replaceEmbedSubpath(text, second, '#annotations=none')).toContain('![[Paper.pdf#annotations=none\\|300]]')
		const third = locateEmbed(text, 'Paper.pdf', { pos: text.length - 2 })!
		expect(replaceEmbedSubpath(text, third, '#annotations=none').endsWith('![[Paper.pdf#annotations=none]]')).toBe(true)
	})

	test('a Markdown embed', () => {
		const text = 'see ![shot](Paper.pdf#page=2)'
		const at = locateEmbed(text, 'Paper.pdf#page=2')!
		expect(replaceEmbedSubpath(text, at, '#page=2&annotations=ink')).toBe('see ![shot](Paper.pdf#page=2&annotations=ink)')
	})

	test('a Markdown embed without a subpath gets one at the end of its path, never inside it', () => {
		const add = (text: string, src: string) => replaceEmbedSubpath(text, locateEmbed(text, src)!, '#annotations=ink')
		expect(add('![](Paper%20(1).pdf)', 'Paper (1).pdf')).toBe('![](Paper%20(1).pdf#annotations=ink)')
		expect(add('![](Paper.pdf "Fig")', 'Paper.pdf')).toBe('![](Paper.pdf#annotations=ink "Fig")')
		expect(add('![](<My Paper.pdf>)', 'My Paper.pdf')).toBe('![](<My Paper.pdf#annotations=ink>)')
		expect(add('![](<My Paper.pdf#page=2>)', 'My Paper.pdf#page=2').includes('<My Paper.pdf#annotations=ink>')).toBe(true)
	})

	test('never a link inside code, which Reading view draws as text', () => {
		const text = 'Use `![[P.pdf#page=3]]` like this: ![[P.pdf#page=3]]'
		const at = locateEmbed(text, 'P.pdf#page=3', { line: 0, ordinal: 0 })!
		expect(at.from).toBe(text.lastIndexOf('![['))
		expect(locateEmbed('```\n![[P.pdf]]\n```\n![[P.pdf]]', 'P.pdf')?.from).toBe(19)
	})

	test('two identical embeds written back to back: the position is the second’s start', () => {
		const text = '![[P.pdf]]![[P.pdf]]'
		expect(locateEmbed(text, 'P.pdf', { pos: 10 })?.from).toBe(10)
		expect(locateEmbed(text, 'P.pdf', { pos: 9 })?.from).toBe(0)
	})
})
