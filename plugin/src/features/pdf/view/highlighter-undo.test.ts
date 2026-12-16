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
	const doc = { getSelection: () => ({ removeAllRanges() {} }) }
	const host = {
		app: { loadLocalStorage: () => null, saveLocalStorage() {} },
		opened: () => ({ store, layer: { setSelected() {} } }),
		session: { activeTool: 'pdf-select-text', camera: { x: 0, y: 0, zoom: 1 }, recordStep: (step: HostStep) => history.pushStep(step) },
		el: { ownerDocument: doc },
		context: {},
		elements: () => [],
		hides: () => false,
		refused() {}
	} as unknown as HighlighterHost
	const highlighter = new Highlighter(host)
	/** Opens the pop-up on text, or on a highlight clicked, as the page's listeners do. */
	const open = (selection: PdfTextSelection) => highlighter.popup.show(selection, { items: [], colours: ['yellow', 'red'], annotations: store.companion.annotations })
	const marks = () => store.companion.annotations as HighlightAnnotation[]
	return { highlighter, history, open, marks }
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
		expect(highlighter.popup.style).toBe('underline')
		highlighter.popup.actions.pickStyle('underline')
		expect(marks()).toEqual([])
		expect(history.undo('ink')).toBe('ink')
		expect(marks()).toMatchObject([{ style: 'underline' }])
		// (The underline's own step is still there behind it.)
		history.undo('ink')
		expect(marks()).toEqual([])
	})

	test('on a highlight clicked, its lit style deletes it', () => {
		const { highlighter, open, marks } = setUp()
		open(contrast)
		highlighter.popup.actions.pickStyle('strike')
		open({ ...contrast, highlight: marks()[0] })
		highlighter.popup.actions.pickStyle('strike')
		expect(marks()).toEqual([])
	})

	test('a style that isn’t lit still changes the mark: Underline on highlighted text restyles it', () => {
		const { highlighter, open, marks } = setUp()
		open(contrast)
		highlighter.popup.actions.pickColour('yellow')
		open(contrast)
		expect(highlighter.popup.style).toBe('highlight')
		highlighter.popup.actions.pickStyle('underline')
		expect(marks()).toMatchObject([{ style: 'underline', color: 'yellow' }])
		expect(marks()).toHaveLength(1)
	})

	test('a word inside an underlined sentence: the sentence’s underline goes whole (a mark is never cut)', () => {
		const { highlighter, open, marks } = setUp()
		const sentence: PdfTextSelection = { ...contrast, parts: [{ ...contrast.parts[0], selection: [3, 5, 6, 2] }] }
		open(sentence)
		highlighter.popup.actions.pickStyle('underline')
		open(sentence)
		highlighter.popup.actions.pickColour('red')
		open(contrast)
		expect([highlighter.popup.colour, highlighter.popup.style]).toEqual(['red', 'underline'])
		highlighter.popup.actions.pickStyle('underline')
		expect(marks()).toEqual([])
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
