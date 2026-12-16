import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { displayMatrix, toDisplay } from '../core/coords'
import type { HighlightAnnotation, PageGeometry, UserPoint } from '../core/types'
import { pageText, placeRuns, type PageText } from '../render/page-text'
import type { TextItem } from '../render/pdfjs-types'
import type { Stretch } from './mark-ends'
import { MarkHandles } from './mark-handles'
import { selectionPart } from './text-selection'

/*
	The handles on a text mark's ends, driven as the view drives them (press, move, let go on a handle), in a
	page without the editor: what they read of the PDF and what they hand the view. The arithmetic of ends is
	`mark-ends.test.ts`'s; this grades the wiring between them.
*/

/*
	→ GOTCHA: runes aren't compiled in a plain test (`watch.svelte.ts` reads `$effect` as a global), so `watch` gets a
	  stand-in that runs once, as an effect does when made: the handles draw on their own reads after that.
*/
beforeAll(() => {
	Object.assign(globalThis, { $effect: Object.assign((fn: () => void) => fn(), { root: (fn: () => void) => (fn(), () => {}) }) })
})
afterAll(() => {
	delete (globalThis as { $effect?: unknown }).$effect
})

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const matrix = displayMatrix(letter)
/** The page's place in the world: at the origin, zoom 1, so a world point is a client point. */
const slot = { x: 0, y: 0, w: 612, h: 792 }

/** "Hello world" at (100, 500), 10 pt, 60 points wide; placed on its glyphs, its "Hello" is narrow and "world" wide. */
const item: TextItem = { str: 'Hello world', dir: 'ltr', transform: [10, 0, 0, 10, 100, 500], width: 60, height: 10, fontName: 'f', hasEOL: false }
const unplaced = pageText({ items: [item], styles: {} })
const placed = placeRuns(unplaced, [[0, 3, 6, 9, 12, 15, 18, 26, 34, 42, 50, 60]])

/** The client point of a page point. */
const client = (point: UserPoint) => {
	const shown = toDisplay(matrix, point)
	return { clientX: slot.x + shown.x, clientY: slot.y + shown.y }
}

/** A view showing one page, its "Hello" marked, around the handles: what they were handed is recorded. */
function view() {
	const el = doc.createElement('div')
	el.createDiv({ cls: 'oxidian-drawing-background' })
	doc.body.appendChild(el)
	const part = selectionPart(1, placed, { run: 0, offset: 0 }, { run: 0, offset: 5 })!
	const mark: HighlightAnnotation = { id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: part.quads, quote: part.quote, selection: part.selection }
	const resized: { id: string; text: PageText; stretch: Stretch }[] = []
	const pdf = {
		arrangement: { slots: [{ page: slot }], matrices: [matrix] },
		texts: { placed: async () => placed, text: async () => unplaced },
		layer: { setStandIn: () => {} }
	}
	const handles = new MarkHandles({
		el,
		selected: () => mark,
		opened: () => pdf as never,
		camera: () => ({ x: 0, y: 0, zoom: 1 }) as never,
		pagesPlaced: () => 0,
		worldAt: (clientX, clientY) => ({ x: clientX, y: clientY }),
		dragging: () => {},
		pan: () => {},
		resize: (id, text, stretch) => void resized.push({ id, text, stretch })
	})
	const disposers: (() => void)[] = []
	handles.listen({ register: (fn: () => void) => void disposers.push(fn) } as never)
	return { el, handles, resized, close: () => (disposers.forEach((fn) => fn()), el.remove()) }
}

/** A pointer event of the first mouse, at a client point. */
const pointer = (type: string, at: { clientX: number; clientY: number }) => new (doc.defaultView!.PointerEvent)(type, { pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, cancelable: true, ...at })

describe('handles on a text mark’s ends, as the view drives them', () => {
	test('dragging the end over "world" resizes the mark on the text placed on its glyphs, as a selection reads it', async () => {
		const { el, resized, close } = view()
		const end = el.querySelector<HTMLElement>('.oxidian-pdf-handle.is-end')!
		// The first press reads the page's text, and the handles draw once it's read.
		end.dispatchEvent(pointer('pointerdown', client({ x: 130, y: 505 })))
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(el.querySelector('.oxidian-pdf-handles')!.classList.contains('is-shown')).toBe(true)
		// "Hello" ends at 15 points along on its glyphs (115 on the page); evenly spread it would end at 127.
		expect(Number.parseFloat(end.style.left)).toBeCloseTo(115, 3)

		// Pressed at the end's edge, moved to the far half of "d" (glyph 50 to 60 points along), let go.
		end.dispatchEvent(pointer('pointerdown', client({ x: 115, y: 505 })))
		end.dispatchEvent(pointer('pointermove', client({ x: 158, y: 505 })))
		end.dispatchEvent(pointer('pointerup', client({ x: 158, y: 505 })))
		expect(resized).toHaveLength(1)
		expect(resized[0].id).toBe('h1')
		// The text it hands over is the placed one, the one a fresh selection of the same words is made on.
		expect(resized[0].text).toBe(placed)
		expect(placed.text.slice(resized[0].stretch.start, resized[0].stretch.end)).toBe('Hello world')
		close()
	})
})
