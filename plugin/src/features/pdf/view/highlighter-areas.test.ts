import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { join } from 'node:path'
import { deleteWithHostMarks, History, type HostStep } from '../../drawings/edit'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion, UserRect } from '../core/types'
import type { Highlighter as HighlighterClass, HighlighterHost } from './highlighter'
import { layerOfMark } from './view-layers'

/*
	Cleared areas selected with Select (Arthur, 2026-12-16: a marquee "select[s] everything BUT the cleared
	area"; allow "the user to select the 'Cleared area' with the selection"). The real `Highlighter` and its
	rune state over a stand-in store; the editor's side is its `History`, fed through the same
	`deleteWithHostMarks` `Drawing.svelte`'s Delete calls: the elements' state first, then the areas' step,
	joined only when elements were deleted too.
*/

let runes: CompiledRunes
let Highlighter: typeof HighlighterClass

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['selection-popup', 'area-selection'])
	const popup = await runes.load<Record<string, unknown>>('selection-popup')
	const areas = await runes.load<Record<string, unknown>>('area-selection')
	mock.module(join(import.meta.dir, 'selection-popup.svelte.ts'), () => popup)
	mock.module(join(import.meta.dir, 'area-selection.svelte.ts'), () => areas)
	mock.module(join(import.meta.dir, 'SelectionPopup.svelte'), () => ({ default: () => {} }))
	;({ Highlighter } = await import('./highlighter'))
})
afterAll(() => runes.remove())

const cover = (id: string, rect: UserRect): Annotation => ({ id, type: 'cover', page: 1, map: 0, rect, paper: '#ffffff' }) as Annotation
const redaction = (id: string, rect: UserRect): Annotation => ({ id, type: 'redaction', page: 1, map: 0, rects: [rect] }) as Annotation
const ink = (id: string): Annotation => ({ id, type: 'rectangle', page: 1, map: 0, x: 0, y: 0, w: 10, h: 10 }) as unknown as Annotation

/** A highlighter over a stand-in PDF with two cleared areas, a redaction mark and ink; user space is world space. */
function setUp(options: { hideCovers?: boolean; zoom?: number } = {}) {
	const store = {
		companion: { ...emptyCompanion(), annotations: [cover('c1', [10, 10, 50, 50]), cover('c2', [100, 100, 150, 150]), redaction('r1', [10, 10, 50, 50]), ink('i1')] } as Companion,
		change(edit: (c: Companion) => Companion) {
			this.companion = edit(this.companion)
			return true
		}
	}
	const history = new History<string>()
	const recorded: HostStep[] = []
	const outlined: unknown[] = []
	/** What the editor was told to select (`DrawingSession.select`). */
	const editorSelected: string[][] = []
	const doc = { getSelection: () => ({ removeAllRanges() {} }) }
	const host = {
		app: { loadLocalStorage: () => null, saveLocalStorage() {} },
		opened: () => ({ store, layer: { setSelected: (ids: unknown) => outlined.push(ids) } }),
		session: {
			activeTool: 'select',
			camera: { x: 0, y: 0, zoom: options.zoom ?? 1 },
			select: (ids: string[]) => void editorSelected.push(ids),
			recordStep: (step: HostStep) => {
				recorded.push(step)
				history.pushStep(step)
			}
		},
		el: { ownerDocument: doc, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), querySelector: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0 }) }) },
		context: { worldBox: (_page: number, [left, bottom, right, top]: UserRect) => ({ x: left, y: bottom, w: right - left, h: top - bottom }) },
		elements: () => [],
		hides: (mark: Annotation) => !!options.hideCovers && layerOfMark(mark) === 'covers',
		refused() {}
	} as unknown as HighlighterHost
	const highlighter = new Highlighter(host)
	const ids = () => store.companion.annotations.map((a) => a.id)
	return { highlighter, history, recorded, store, ids, editorSelected }
}

describe('Select’s marquee takes cleared areas', () => {
	test('those it touches, never a redaction mark; Shift keeps those taken before', () => {
		const { highlighter } = setUp()
		highlighter.marqueed({ x: 0, y: 0, w: 60, h: 60 }, false)
		expect(highlighter.areas.ids).toEqual(['c1'])
		highlighter.marqueed({ x: 90, y: 90, w: 20, h: 20 }, true)
		expect(highlighter.areas.ids).toEqual(['c1', 'c2'])
		highlighter.marqueed({ x: 90, y: 90, w: 20, h: 20 }, false)
		expect(highlighter.areas.ids).toEqual(['c2'])
		highlighter.marqueed({ x: 300, y: 300, w: 20, h: 20 }, false)
		expect(highlighter.areas.ids).toEqual([])
	})

	test('a marquee too small to be one (a click) leaves the click to select', () => {
		const { highlighter } = setUp({ zoom: 2 })
		highlighter.marqueed({ x: 10, y: 10, w: 1.5, h: 1.5 }, false)
		expect(highlighter.areas.ids).toEqual([])
		highlighter.marqueed({ x: 10, y: 10, w: 2.5, h: 1 }, false)
		expect(highlighter.areas.ids).toEqual(['c1'])
	})

	test('hidden cleared areas (*Show cleared areas* off) are not taken, nor selected from their marker', () => {
		const { highlighter } = setUp({ hideCovers: true })
		highlighter.marqueed({ x: 0, y: 0, w: 200, h: 200 }, false)
		expect(highlighter.areas.ids).toEqual([])
		highlighter.selectArea('c1')
		expect(highlighter.areas.ids).toEqual([])
		expect(highlighter.popup.area).toBeNull()
	})
})

/** The highlighter's marks as the PDF view hands them to the editor (`DrawingHost.marks`). */
const marksOf = (highlighter: HighlighterClass) => ({ selected: () => highlighter.areas.ids.length > 0, deleteSelected: () => highlighter.deleteAreas() })

describe('Escape with cleared areas selected', () => {
	const escape = { key: 'Escape', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } as KeyboardEvent

	test('lets them go, and the editor’s selection, and stops there: it never also leaves an embed edited in place', () => {
		const { highlighter, editorSelected } = setUp()
		highlighter.marqueed({ x: 0, y: 0, w: 200, h: 200 }, false)
		// Taken: the editor (which would take an Escape with nothing of its own selected as *Done*) never hears it.
		expect(highlighter.key(escape, true)).toBe(true)
		expect(highlighter.areas.ids).toEqual([])
		expect(editorSelected).toEqual([[]])
		// The next Escape is the editor's.
		expect(highlighter.key(escape, true)).toBe(false)
	})
})

describe('deleting what Select took', () => {
	test('with the elements selected: ONE undo brings both back, one redo deletes both again', () => {
		const { highlighter, history, recorded, ids } = setUp()
		highlighter.marqueed({ x: 0, y: 0, w: 200, h: 200 }, false)
		// The editor deletes its elements (a state step), then the areas, their step joined to it.
		const deleteInk = () => {
			history.push('ink before')
			return true
		}
		expect(deleteWithHostMarks(history, deleteInk, marksOf(highlighter))).toBe(true)
		// (The step is handed back, never recorded on its own as well: that would be a second undo.)
		expect(recorded).toEqual([])
		expect(ids()).toEqual(['r1', 'i1'])
		expect(highlighter.areas.ids).toEqual([])

		expect(history.undo('ink after')).toBe('ink before')
		expect(ids()).toEqual(['c1', 'c2', 'r1', 'i1'])
		expect(history.redo('ink before')).toBe('ink after')
		expect(ids()).toEqual(['r1', 'i1'])
	})

	test('the areas alone: ONE undo brings them back, and not an unrelated edit made before', () => {
		const { highlighter, history, ids } = setUp()
		// An earlier, unrelated edit of the user's.
		history.push('before the earlier edit')
		highlighter.marqueed({ x: 0, y: 0, w: 200, h: 200 }, false)
		// Nothing of the editor's is selected: it deletes nothing, and records nothing.
		expect(deleteWithHostMarks(history, () => false, marksOf(highlighter))).toBe(true)
		expect(ids()).toEqual(['r1', 'i1'])

		// One Ctrl+Z: the areas come back, the elements stay as they are (the same state handed back).
		expect(history.undo('after the earlier edit')).toBe('after the earlier edit')
		expect(ids()).toEqual(['c1', 'c2', 'r1', 'i1'])
		// The earlier edit is the next undo's, on its own.
		expect(history.undo('after the earlier edit')).toBe('before the earlier edit')
		expect(ids()).toEqual(['c1', 'c2', 'r1', 'i1'])
	})

	test('read-only (no marks handed over) or none selected: nothing of the host’s is deleted', () => {
		const { highlighter, history, ids } = setUp()
		highlighter.marqueed({ x: 0, y: 0, w: 200, h: 200 }, false)
		expect(deleteWithHostMarks(history, () => false, undefined)).toBe(false)
		expect(ids()).toEqual(['c1', 'c2', 'r1', 'i1'])
		highlighter.close()
		expect(deleteWithHostMarks(history, () => false, marksOf(highlighter))).toBe(false)
		expect(history.canUndo).toBe(false)
	})

	test('none selected: nothing deleted, no step', () => {
		const { highlighter, ids } = setUp()
		expect(highlighter.deleteAreas()).toBeNull()
		expect(ids()).toEqual(['c1', 'c2', 'r1', 'i1'])
	})

	test('one selected from its gutter marker opens its pop-up; its Delete is one undo step of its own', () => {
		const { highlighter, history, ids } = setUp()
		highlighter.selectArea('c2')
		expect(highlighter.areas.ids).toEqual(['c2'])
		expect(highlighter.popup.area?.id).toBe('c2')
		highlighter.popup.actions.remove()
		expect(ids()).toEqual(['c1', 'r1', 'i1'])
		expect(history.undo('ink')).toBe('ink')
		expect(ids()).toEqual(['c1', 'c2', 'r1', 'i1'])
	})

	test('selecting text or a marquee elsewhere lets the areas go; a marquee closes an area’s pop-up', () => {
		const { highlighter } = setUp()
		highlighter.selectArea('c1')
		highlighter.marqueed({ x: 90, y: 90, w: 20, h: 20 }, true)
		expect(highlighter.popup.area).toBeNull()
		expect(highlighter.areas.ids).toEqual(['c1', 'c2'])
		highlighter.close()
		expect(highlighter.areas.ids).toEqual([])
	})
})
