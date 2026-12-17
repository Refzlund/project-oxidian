import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { join } from 'node:path'
import { History, type HostStep } from '../../drawings/edit'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion, HighlightAnnotation } from '../core/types'
import { pageText } from '../render/page-text'
import type { TextItem } from '../render/pdfjs-types'
import type { Highlighter as HighlighterClass, HighlighterHost } from './highlighter'
import type { PdfTextSelection } from './text-selection'

/*
	Ctrl+Z after marking text, at the pop-up's buttons (Arthur, 2026-12-16: "Allow CTRL+Z when ex. underlining
	some text"). The real `Highlighter` and pop-up state, over a stand-in store and the editor's own `History`
	fed by `recordStep`: a highlighter that changes the note without recording a step fails here, whatever
	`mark-history.ts`'s own tests say. The pop-up's component and the page listeners are never mounted
	(`listen` isn't called), so the pop-up's state is driven as the component would.
*/

let runes: CompiledRunes
let Highlighter: typeof HighlighterClass

beforeAll(async () => {
	// The pop-up's rune module compiled for bun, standing in for its source; its component isn't mounted here.
	runes = await compileRunes(import.meta.dir, ['selection-popup', 'area-selection'])
	const popup = await runes.load<Record<string, unknown>>('selection-popup')
	const areas = await runes.load<Record<string, unknown>>('area-selection')
	mock.module(join(import.meta.dir, 'selection-popup.svelte.ts'), () => popup)
	mock.module(join(import.meta.dir, 'area-selection.svelte.ts'), () => areas)
	mock.module(join(import.meta.dir, 'SelectionPopup.svelte'), () => ({ default: () => {} }))
	;({ Highlighter } = await import('./highlighter'))
})
afterAll(() => runes.remove())

/** A text run on one line: 12 pt type, 6 pt a character. */
const run = (str: string): TextItem => ({ str, dir: 'ltr', transform: [12, 0, 0, 12, 72, 600], width: str.length * 6, height: 12, fontName: 'f', hasEOL: false })

const quote = { exact: 'Contrast', prefix: '', suffix: '' }
const contrast: PdfTextSelection = { parts: [{ page: 2, selection: [4, 0, 4, 8], quads: [[72.5, 600.25, 130.75, 612.125]], quote }], text: 'Contrast' }

/** A highlighter over a stand-in PDF whose note takes every change, and the editor's undo history. */
function setUp() {
	const store = {
		companion: emptyCompanion() as Companion,
		change(edit: (c: Companion) => Companion) {
			this.companion = edit(this.companion)
			return true
		}
	}
	const history = new History<string>()
	let cleared = 0
	// (The document's selection, as far as it's read: on this view's pages, elsewhere (the companion note open in
	// the next pane), or none.)
	const onPages = { on: 'the pages' }
	let selected: object | null = onPages
	const doc = {
		getSelection: () => ({
			rangeCount: selected ? 1 : 0,
			getRangeAt: () => ({ commonAncestorContainer: selected }),
			removeAllRanges: () => {
				cleared++
				selected = null
			}
		})
	}
	const box = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 })
	const pages = { getBoundingClientRect: box, contains: (node: unknown) => node === onPages }
	const host = {
		app: { loadLocalStorage: () => null, saveLocalStorage() {} },
		opened: () => ({ store, layer: { setSelected() {} } }),
		session: { activeTool: 'pdf-select-text', camera: { x: 0, y: 0, zoom: 1 }, recordStep: (step: HostStep) => history.pushStep(step) },
		// (A box to point at: the pop-up stays open on the marks it made only while it has somewhere to point.)
		el: { ownerDocument: doc, querySelector: () => pages, getBoundingClientRect: box },
		context: { worldBox: (_page: number, [l, b, r, t]: number[]) => ({ x: l, y: 792 - t, w: r - l, h: t - b }) },
		elements: () => [],
		hides: () => false,
		refused() {}
	} as unknown as HighlighterHost
	const highlighter = new Highlighter(host)
	/** Opens the pop-up on text, or on a highlight clicked, as the page's listeners do. */
	const open = (selection: PdfTextSelection) => highlighter.popup.show(selection, { items: [], colours: ['yellow', 'red'], annotations: store.companion.annotations })
	const marks = () => store.companion.annotations as HighlightAnnotation[]
	/** Puts the document's selection on the pages, or elsewhere. */
	const select = (where: 'pages' | 'elsewhere') => (selected = where === 'pages' ? onPages : { on: 'the note beside' })
	return { highlighter, history, open, marks, cleared: () => cleared, select }
}

describe('Ctrl+Z after the selection pop-up', () => {
	test('Underline on selected text, then Ctrl+Z and Ctrl+Shift+Z', () => {
		const { highlighter, history, open, marks } = setUp()
		open(contrast)
		highlighter.popup.actions.pickStyle('underline')
		expect(marks()).toMatchObject([{ style: 'underline' }])
		expect(history.undo('ink')).toBe('ink')
		expect(marks()).toEqual([])
		history.redo('ink')
		expect(marks()).toMatchObject([{ style: 'underline' }])
	})

	test('a colour on selected text, a recolour of the highlight, and its deletion are each one step', () => {
		const { highlighter, history, open, marks } = setUp()
		open(contrast)
		highlighter.popup.actions.pickColour('yellow')
		const made = marks()[0]
		open({ ...contrast, highlight: made })
		highlighter.popup.actions.pickColour('red')
		expect(marks()).toMatchObject([{ color: 'red' }])
		open({ ...contrast, highlight: marks()[0] })
		highlighter.popup.actions.remove()
		expect(marks()).toEqual([])
		history.undo('ink')
		expect(marks()).toMatchObject([{ color: 'red' }])
		history.undo('ink')
		expect(marks()).toMatchObject([{ color: 'yellow' }])
		history.undo('ink')
		expect(marks()).toEqual([])
		expect(history.canUndo).toBe(false)
	})
})

describe('a lit style button takes the style off (a toggle), as one undo step', () => {
	test('Underline lit on underlined text: clicking it removes the underline, never stacks a second; Ctrl+Z brings it back', () => {
		const { highlighter, history, open, marks } = setUp()
		open(contrast)
		highlighter.popup.actions.pickStyle('underline')
		open(contrast)
		expect(highlighter.popup.styles).toEqual({ underline: 'yellow' })
		highlighter.popup.actions.pickStyle('underline')
		expect(marks()).toEqual([])
		expect(history.undo('ink')).toBe('ink')
		expect(marks()).toMatchObject([{ style: 'underline' }])
		// (The underline's own step is still there behind it.)
		history.undo('ink')
		expect(marks()).toEqual([])
	})

	test('on a highlight clicked, its lit style deletes it, and with nothing left the pop-up stays on the bare words', () => {
		const { highlighter, open, marks } = setUp()
		open(contrast)
		highlighter.popup.actions.pickStyle('strike')
		open({ ...contrast, highlight: marks()[0] })
		highlighter.popup.actions.pickStyle('strike')
		expect(marks()).toEqual([])
		expect(highlighter.popup.selection).not.toBeNull()
		expect([highlighter.popup.focus, highlighter.popup.styles]).toEqual([[], {}])
		// The gone mark is forgotten: no handles on it, and copied links make a new anchor rather than its id.
		expect(highlighter.popup.selection?.highlight).toBeUndefined()
	})

	test('Highlight, Highlight again, Highlight a third time: marked, taken off with the pop-up still open, marked again (Arthur, 2026-12-16: "keep the menu open until user clicks away")', () => {
		const { highlighter, open, marks } = setUp()
		open(contrast)
		highlighter.popup.actions.pickStyle('highlight')
		expect(marks().map((m) => m.style ?? 'highlight')).toEqual(['highlight'])
		highlighter.popup.actions.pickStyle('highlight')
		expect(marks()).toEqual([])
		expect(highlighter.popup.selection?.text).toBe(contrast.text)
		highlighter.popup.actions.pickStyle('highlight')
		expect(marks().map((m) => m.style ?? 'highlight')).toEqual(['highlight'])
		expect(highlighter.popup.styles).toEqual({ highlight: expect.any(String) })
	})

	test('on the bare words, Escape closes the pop-up', () => {
		const { highlighter, open } = setUp()
		open(contrast)
		highlighter.popup.actions.pickStyle('highlight')
		highlighter.popup.actions.pickStyle('highlight')
		highlighter.key({ key: 'Escape', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } as KeyboardEvent, true)
		expect(highlighter.popup.selection).toBeNull()
	})

	test('a word inside an underlined sentence: the sentence’s underline goes whole (a mark is never cut)', () => {
		const { highlighter, open, marks } = setUp()
		const sentence: PdfTextSelection = { ...contrast, parts: [{ ...contrast.parts[0], selection: [3, 5, 6, 2] }] }
		open(sentence)
		highlighter.popup.actions.pickColour('red')
		highlighter.popup.actions.pickStyle('underline')
		highlighter.popup.actions.pickStyle('highlight')
		expect(marks()).toMatchObject([{ style: 'underline', color: 'red' }])
		open(contrast)
		expect([highlighter.popup.colour, highlighter.popup.styles]).toEqual(['red', { underline: 'red' }])
		highlighter.popup.actions.pickStyle('underline')
		expect(marks()).toEqual([])
	})
})

describe('several marks on the same words, from the one pop-up (Arthur, 2026-12-16: "a yellow highlight, a red underline, etc.")', () => {
	test('yellow, Underline, red, Strikethrough: a yellow highlight, a red underline and a red strikethrough, the pop-up open throughout', () => {
		const { highlighter, history, open, marks, cleared } = setUp()
		const { popup } = highlighter
		open(contrast)
		popup.actions.pickColour('yellow')
		// The pop-up stays, now on the highlight made; the text is let go, so the highlight shows.
		expect(cleared()).toBe(1)
		expect(popup.focus.map((m) => m.id)).toEqual([marks()[0].id])
		expect([popup.colour, popup.styles]).toEqual(['yellow', { highlight: 'yellow' }])
		popup.actions.pickStyle('underline')
		expect(marks()).toMatchObject([{ color: 'yellow' }, { style: 'underline', color: 'yellow' }])
		popup.actions.pickColour('red')
		popup.actions.pickStyle('strike')
		expect(marks()).toMatchObject([{ color: 'yellow' }, { style: 'underline', color: 'red' }, { style: 'strike', color: 'red' }])
		// Each its own mark, on the same characters.
		expect(new Set(marks().map((m) => m.id)).size).toBe(3)
		expect(marks().every((m) => JSON.stringify(m.selection) === '[4,0,4,8]')).toBe(true)
		expect(popup.styles).toEqual({ highlight: 'yellow', underline: 'red', strike: 'red' })
		expect(popup.selection?.highlight?.style).toBe('strike')
		// Four actions, four undo steps, last first.
		history.undo('ink')
		expect(marks()).toHaveLength(2)
		history.undo('ink')
		expect(marks()).toMatchObject([{ color: 'yellow' }, { style: 'underline', color: 'yellow' }])
		history.undo('ink')
		expect(marks()).toHaveLength(1)
		history.undo('ink')
		expect(marks()).toEqual([])
		expect(history.canUndo).toBe(false)
	})

	test('a colour colours the mark the pop-up is on, never another on the same words', () => {
		const { highlighter, open, marks } = setUp()
		const { popup } = highlighter
		open(contrast)
		popup.actions.pickColour('yellow')
		popup.actions.pickStyle('underline')
		// Clicked again: the topmost (the underline) is what it's on.
		open({ ...contrast, highlight: marks()[1] })
		popup.actions.pickColour('red')
		expect(marks()).toMatchObject([{ color: 'yellow' }, { style: 'underline', color: 'red' }])
		// On the highlight clicked, a colour recolours the highlight.
		open({ ...contrast, highlight: marks()[0] })
		popup.actions.pickColour('blue')
		expect(marks()).toMatchObject([{ color: 'blue' }, { style: 'underline', color: 'red' }])
	})

	test('over selected text, a colour highlights it: a highlight exactly there is recoloured, an underline there gets a highlight beside it', () => {
		const { highlighter, open, marks } = setUp()
		open(contrast)
		highlighter.popup.actions.pickStyle('underline')
		open(contrast)
		highlighter.popup.actions.pickColour('yellow')
		expect(marks()).toMatchObject([{ style: 'underline' }, { color: 'yellow' }])
		expect(marks()[1].style).toBeUndefined()
		open(contrast)
		highlighter.popup.actions.pickColour('green')
		expect(marks()).toHaveLength(2)
		expect(marks()[1]).toMatchObject({ color: 'green' })
	})

	test('a style button marks in the colour ringed; with none ringed, in the colour picked last', () => {
		const { highlighter, open, marks } = setUp()
		const { popup } = highlighter
		open(contrast)
		popup.actions.pickColour('red')
		// (Picked last on this device: red. A highlight in green on other words.)
		open({ ...contrast, parts: [{ ...contrast.parts[0], selection: [5, 0, 5, 4] }] })
		popup.actions.pickStyle('squiggly')
		expect(marks()[1]).toMatchObject({ style: 'squiggly', color: 'red' })
		popup.actions.pickColour('green')
		// On the red highlight clicked, ringed red whatever was picked last: Underline is red.
		open({ ...contrast, highlight: marks()[0] })
		expect(popup.colour).toBe('red')
		popup.actions.pickStyle('underline')
		expect(marks()[2]).toMatchObject({ style: 'underline', color: 'red' })
	})

	test('a lit style taken off the mark the pop-up is on: it moves to the other marks on the words; Delete does the same', () => {
		const { highlighter, history, open, marks } = setUp()
		const { popup } = highlighter
		open(contrast)
		popup.actions.pickColour('yellow')
		popup.actions.pickStyle('underline')
		popup.actions.pickStyle('strike')
		popup.actions.pickStyle('underline')
		expect(marks().map((m) => m.style ?? 'highlight')).toEqual(['highlight', 'strike'])
		// The underline it was on is gone: it is on the strikethrough now (the topmost left).
		expect(popup.selection?.highlight?.style).toBe('strike')
		expect(popup.styles).toEqual({ highlight: 'yellow', strike: 'yellow' })
		popup.actions.remove()
		expect(marks().map((m) => m.style ?? 'highlight')).toEqual(['highlight'])
		expect(popup.selection?.highlight?.id).toBe(marks()[0].id)
		popup.actions.remove()
		expect(marks()).toEqual([])
		// (Nothing left on the words: the pop-up stays on them, nothing lit, until a press elsewhere.)
		expect([popup.selection?.text, popup.focus, popup.styles]).toEqual([contrast.text, [], {}])
		// Each one step.
		history.undo('ink')
		history.undo('ink')
		history.undo('ink')
		expect(marks().map((m) => m.style ?? 'highlight')).toEqual(['highlight', 'underline', 'strike'])
	})

	test("the pop-up following its marks to the others on the words never clears a selection elsewhere (the note open beside it)", () => {
		const { highlighter, open, marks, cleared, select } = setUp()
		const { popup } = highlighter
		open(contrast)
		popup.actions.pickColour('yellow')
		popup.actions.pickStyle('underline')
		expect(cleared()).toBe(1)
		// The person selects text in the companion note beside it; the underline the pop-up is on goes.
		select('elsewhere')
		popup.actions.remove()
		expect(popup.selection?.highlight?.id).toBe(marks()[0].id)
		expect(cleared()).toBe(1)
		// Text selected on the pages again is let go as marks are made on it.
		select('pages')
		popup.actions.pickStyle('strike')
		expect(cleared()).toBe(2)
	})

	test('a selection over two pages: a mark on each, and the pop-up stays on both', () => {
		const { highlighter, history, open, marks } = setUp()
		const { popup } = highlighter
		const twoPages: PdfTextSelection = { parts: [contrast.parts[0], { page: 3, selection: [0, 0, 0, 5], quads: [[72, 700, 100, 712]], quote: { exact: 'Every', prefix: '', suffix: '' } }], text: 'Contrast\nEvery' }
		open(twoPages)
		popup.actions.pickColour('yellow')
		expect(popup.focus).toHaveLength(2)
		expect(popup.selection?.text).toBe('Contrast\nEvery')
		popup.actions.pickStyle('underline')
		expect(marks()).toMatchObject([{ page: 2 }, { page: 3 }, { page: 2, style: 'underline' }, { page: 3, style: 'underline' }])
		popup.actions.pickColour('red')
		expect(marks().slice(2)).toMatchObject([{ color: 'red' }, { color: 'red' }])
		expect(popup.styles).toEqual({ highlight: 'yellow', underline: 'red' })
		// One step each, both pages at once.
		history.undo('ink')
		expect(marks().slice(2)).toMatchObject([{ color: 'yellow' }, { color: 'yellow' }])
	})
})

describe('a highlight’s ends dragged (its handles)', () => {
	/** The page `contrast` is on: "Contrast of colours", its run 4 (runs 0–3 are empty). */
	const page = pageText({ items: [...Array.from({ length: 4 }, () => run('')), run('Contrast of colours')], styles: {} })

	test('a resize is one undo step: Ctrl+Z puts the mark back as it was, id, colour and style kept throughout', () => {
		const { highlighter, history, open, marks } = setUp()
		open(contrast)
		highlighter.popup.actions.pickColour('yellow')
		const made = marks()[0]
		// "Contrast of": the end dragged two words on, as the handles hand it over.
		highlighter.resizeMark(made.id, page, { start: 0, end: 11 })
		expect(marks()).toMatchObject([{ id: made.id, color: 'yellow', quote: { exact: 'Contrast of' }, selection: [4, 0, 4, 11] }])
		expect(marks()).toHaveLength(1)
		expect(history.undo('ink')).toBe('ink')
		expect(marks()).toEqual([made])
		history.redo('ink')
		expect(marks()).toMatchObject([{ id: made.id, quote: { exact: 'Contrast of' } }])
	})
})

describe('a cleared area or redaction mark moved (its handles)', () => {
	/** A highlighter over a note holding one cleared area and one redaction mark; the paper around is sampled as `paper`. */
	function withAreas(paper: () => Promise<string>) {
		const cover = Object.freeze({ id: 'c1', type: 'cover', page: 1, map: 0, rect: Object.freeze([10, 10, 50, 50]), paper: '#ffffff' })
		const mark = Object.freeze({ id: 'r1', type: 'redaction', page: 1, map: 0, rects: Object.freeze([Object.freeze([60, 60, 90, 90])]), color: '#000000' })
		const store = {
			companion: { ...emptyCompanion(), annotations: [cover, mark] } as unknown as Companion,
			change(edit: (c: Companion) => Companion) {
				this.companion = edit(this.companion)
				return true
			}
		}
		const history = new History<string>()
		// (One PDF open throughout: the same object each time it's asked for, as the view's.)
		const opened = { store, layer: { setSelected() {}, setStandIn() {}, paperAround: paper } }
		const host = {
			app: { loadLocalStorage: () => null, saveLocalStorage() {} },
			opened: () => opened,
			session: { activeTool: 'select', camera: { x: 0, y: 0, zoom: 1 }, recordStep: (step: HostStep) => history.pushStep(step) },
			el: { ownerDocument: { getSelection: () => ({ removeAllRanges() {} }) } },
			context: {},
			elements: () => [],
			hides: () => false,
			refused() {}
		} as unknown as HighlighterHost
		// (Copies to compare with: the fixtures themselves are frozen, so a change made in place throws.)
		return { highlighter: new Highlighter(host), history, store, cover: structuredClone(cover) as unknown as Annotation, mark: structuredClone(mark) as unknown as Annotation }
	}

	test('a cleared area moved takes the paper sampled at its new place, and ONE undo puts both back', async () => {
		const { highlighter, history, store, cover, mark } = withAreas(async () => '#f4ecd8')
		await highlighter.moveArea('c1', [20, 20, 60, 60])
		expect(store.companion.annotations).toEqual([{ ...cover, rect: [20, 20, 60, 60], paper: '#f4ecd8' }, mark])
		expect(history.undo('ink')).toBe('ink')
		expect(store.companion.annotations).toEqual([cover, mark])
		// (One step, not two: nothing older is left to undo.)
		expect(history.undo('ink')).toBeNull()
		history.redo('ink')
		expect(store.companion.annotations).toEqual([{ ...cover, rect: [20, 20, 60, 60], paper: '#f4ecd8' }, mark])
	})

	test('it moves at once; a paper that comes after the move was undone changes nothing', async () => {
		let sampled: (paper: string) => void = () => {}
		const { highlighter, history, store, cover, mark } = withAreas(() => new Promise((resolve) => (sampled = resolve)))
		const moving = highlighter.moveArea('c1', [20, 20, 60, 60])
		expect(store.companion.annotations[0]).toEqual({ ...cover, rect: [20, 20, 60, 60] })
		history.undo('ink')
		sampled('#f4ecd8')
		await moving
		expect(store.companion.annotations).toEqual([cover, mark])
	})

	test('a redaction mark moves its one rectangle; nothing is sampled for it', async () => {
		const { highlighter, history, store, cover, mark } = withAreas(() => Promise.reject(new Error('not asked')))
		await highlighter.moveArea('r1', [0, 0, 5, 5])
		expect(store.companion.annotations).toEqual([cover, { ...mark, rects: [[0, 0, 5, 5]] }])
		expect(history.undo('ink')).toBe('ink')
		expect(store.companion.annotations).toEqual([cover, mark])
	})
})

describe('a press ending on the pages', () => {
	test('opens the pop-up even when keeping the selection to its words throws (read from the source: `listen` mounts the pop-up, which these tests cannot)', async () => {
		const source = (await Bun.file(join(import.meta.dir, 'highlighter.ts')).text()).replace(/\r\n/g, '\n')
		const start = source.indexOf("owner.registerDomEvent(el, 'pointerup'")
		const handler = source.slice(start, source.indexOf('}, 0)', start))
		expect(handler).toMatch(/try \{\n\t+this\.#settleWords\(\)\n\t+\} catch \(error\) \{\n\t+console\.error\([^\n]+\n\t+\}\n\t+void this\.#readNative\(\)\n\t*$/)
	})
})
