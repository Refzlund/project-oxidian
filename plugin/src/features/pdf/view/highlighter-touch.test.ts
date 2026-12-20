import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { join } from 'node:path'
import { doc } from '../../../testing/obsidian-dom'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import type { Highlighter as HighlighterClass, HighlighterHost } from './highlighter'

/*
	A finger's pan keeps what's selected on the pages (design → Phones: the pages scroll under a mark's pop-up, as a
	phone's reader keeps a selection while scrolling); a mouse's press elsewhere lets it go, as before. The real
	`Highlighter` and its rune state, told of presses as its `listen` tells it (`pressed`, captured on the element
	around the editor).

	→ GOTCHA: `listen` itself can't run here: it mounts the pop-up's component, and bun gives tests Svelte's server
	  build, whose `mount` throws.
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

const view = doc.defaultView as unknown as typeof globalThis

/** A highlighter over an editor element, with a cleared area at (10, 10)–(50, 50) on page 1 (user space is world space). */
function setup(tool: string) {
	const el = doc.body.createDiv({ cls: 'oxidian-pdf-editor' })
	// (The pop-up points at the area through the editor's background: without one it closes at once.)
	el.createDiv({ cls: 'oxidian-drawing-background' })
	const canvas = el.createDiv({ cls: 'oxidian-drawing-canvas' })
	const store = { companion: { ...emptyCompanion(), annotations: [{ id: 'c1', type: 'cover', page: 1, map: 0, rect: [10, 10, 50, 50], paper: '#ffffff' } as Annotation] } as Companion }
	const host = {
		app: { loadLocalStorage: () => null, saveLocalStorage() {} },
		opened: () => ({ store, layer: { setSelected() {}, setStandIn() {} }, arrangement: { slots: [], matrices: [] } }),
		session: { activeTool: tool, camera: { x: 0, y: 0, zoom: 1 }, select() {} },
		el,
		context: {
			worldAt: (x: number, y: number) => ({ x, y }),
			pageAt: (world: { x: number; y: number }) => ({ page: 1, point: world }),
			worldBox: (_page: number, [left, bottom, right, top]: number[]) => ({ x: left, y: bottom, w: right - left, h: top - bottom }),
			pagesPlaced: 0
		},
		elements: () => [],
		hides: () => false,
		refused() {}
	} as unknown as HighlighterHost
	const highlighter = new Highlighter(host)
	/** A press on the canvas, away from the area, by a pointer of this type, as `listen` hands it on. */
	const press = (pointerType: string) => {
		const e = new view.PointerEvent('pointerdown', { pointerId: 3, pointerType, button: 0, bubbles: true, cancelable: true, clientX: 300, clientY: 300 })
		canvas.addEventListener('pointerdown', (event) => highlighter.pressed(event as PointerEvent), { once: true })
		canvas.dispatchEvent(e)
	}
	return { highlighter, press, close: () => el.remove() }
}

describe('a mark selected (its pop-up open), and a press elsewhere on the pages', () => {
	test('a finger’s, with the pointer tool or the hand (a pan), keeps it: the pop-up stays', () => {
		for (const tool of ['select', 'hand']) {
			const { highlighter, press, close } = setup(tool)
			highlighter.selectArea('c1')
			expect(highlighter.popup.area?.id).toBe('c1')
			press('touch')
			expect(highlighter.popup.area?.id).toBe('c1')
			close()
		}
	})

	test('a mouse’s lets it go, as before; so does a finger’s with a drawing tool (a stroke)', () => {
		const mouse = setup('select')
		mouse.highlighter.selectArea('c1')
		mouse.press('mouse')
		expect(mouse.highlighter.popup.area).toBeNull()
		mouse.close()

		const pen = setup('pen')
		pen.highlighter.selectArea('c1')
		pen.press('touch')
		expect(pen.highlighter.popup.area).toBeNull()
		pen.close()
	})
})
